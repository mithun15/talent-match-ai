import "dotenv/config";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { EventType } from "@ag-ui/client";
import {
  AIMessage,
  HumanMessage,
  ToolMessage,
  type BaseMessage,
} from "@langchain/core/messages";
import {
  BuiltInAgent,
  CopilotRuntime,
  InMemoryAgentRunner,
} from "@copilotkit/runtime/v2";
import { createCopilotNodeListener } from "@copilotkit/runtime/v2/node";
import { createTalentMatchAgent } from "./agent";
import { warmUpReranker } from "./indexer/rerank";
import { shutdownTracing, startChatTrace } from "./observability";

const langChainAgent = createTalentMatchAgent();
warmUpReranker();

function getTextContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";

  return content
    .map((part: unknown) => {
      if (typeof part === "string") return part;
      if (
        typeof part === "object" &&
        part !== null &&
        "text" in part &&
        typeof part.text === "string"
      ) {
        return part.text;
      }
      return "";
    })
    .join("");
}

const copilotAgent = new BuiltInAgent({
  type: "custom",
  factory: async ({ input, abortSignal }) => {
    async function* responseEvents() {
      // Set while a text message is being streamed. A search closes it, so the
      // UI shows: search results card, then the answer.
      let messageId: string | undefined;
      const searchCalls = new Set<string>();
      const messages: BaseMessage[] = [];
      for (const message of input.messages) {
        const content = getTextContent(message.content);
        if (message.role === "user") {
          messages.push(new HumanMessage(content));
        } else if (message.role === "assistant" && content) {
          messages.push(new AIMessage(content));
        }
      }

      const chatTrace = startChatTrace(
        messages.at(-1)?.text ?? "",
        input.threadId,
      );
      let answer = "";
      let failure: unknown;

      try {
        const stream = await chatTrace.run(() =>
          langChainAgent.stream(
            { messages },
            {
              // "messages" streams text; "updates" has complete tool calls.
              streamMode: ["messages", "updates"],
              signal: abortSignal,
              callbacks: chatTrace.callbacks,
            },
          ),
        );

        for await (const [mode, data] of stream) {
          if (mode === "messages") {
            const [chunk] = data;
            if (chunk.getType() !== "ai") continue;

            const delta = getTextContent(chunk.content);
            if (!delta) continue;

            if (!messageId) {
              messageId = randomUUID();
              yield {
                type: EventType.TEXT_MESSAGE_START,
                messageId,
                role: "assistant" as const,
              };
            }
            answer += delta;
            yield { type: EventType.TEXT_MESSAGE_CONTENT, messageId, delta };
            continue;
          }

          // Forward resume searches so the UI can show the retrieved chunks.
          const updated = Object.values(data).flatMap(
            (update) => (update as { messages?: BaseMessage[] }).messages ?? [],
          );
          for (const message of updated) {
            if (AIMessage.isInstance(message)) {
              for (const call of message.tool_calls ?? []) {
                if (call.name !== "search_resumes" || !call.id) continue;
                searchCalls.add(call.id);

                if (messageId) {
                  yield { type: EventType.TEXT_MESSAGE_END, messageId };
                  messageId = undefined;
                }
                yield {
                  type: EventType.TOOL_CALL_START,
                  toolCallId: call.id,
                  toolCallName: call.name,
                };
                yield {
                  type: EventType.TOOL_CALL_ARGS,
                  toolCallId: call.id,
                  delta: JSON.stringify(call.args),
                };
                yield { type: EventType.TOOL_CALL_END, toolCallId: call.id };
              }
            } else if (
              ToolMessage.isInstance(message) &&
              searchCalls.has(message.tool_call_id)
            ) {
              yield {
                type: EventType.TOOL_CALL_RESULT,
                messageId: randomUUID(),
                toolCallId: message.tool_call_id,
                content: getTextContent(message.content),
                role: "tool" as const,
              };
            }
          }
        }
      } catch (error) {
        failure = error;
        throw error;
      } finally {
        chatTrace.end(answer, failure);
      }

      if (messageId) yield { type: EventType.TEXT_MESSAGE_END, messageId };
    }

    return responseEvents();
  },
});

const runtime = new CopilotRuntime({
  agents: { default: copilotAgent },
  runner: new InMemoryAgentRunner(),
});

// CORS_ORIGIN is a comma-separated list of allowed origins. Unset allows any
// origin, which is fine for local development but not for production.
const corsOrigins = (process.env.CORS_ORIGIN ?? "")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

const copilotListener = createCopilotNodeListener({
  runtime,
  basePath: "/api/copilotkit",
  cors: corsOrigins.length ? { origin: corsOrigins } : true,
});

const port = Number(process.env.PORT ?? 8200);
const server = createServer((req, res) => {
  // Liveness probe for the load balancer / container orchestrator.
  if (req.url === "/healthz") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end('{"status":"ok"}');
    return;
  }
  copilotListener(req, res);
});

server.listen(port, () => {
  console.log(`CopilotKit runtime listening at http://localhost:${port}/api/copilotkit`);
});

// On SIGTERM (a deploy or scale-in) stop taking new connections, let running
// chat streams finish, flush traces, then exit. If a stream is still open after
// the grace period, exit anyway so the platform doesn't have to kill us.
const shutdownGraceMs = Number(process.env.SHUTDOWN_GRACE_MS ?? 25_000);
let shuttingDown = false;

function shutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`${signal} received, shutting down`);

  setTimeout(() => {
    console.warn("Grace period over, closing remaining connections");
    server.closeAllConnections();
  }, shutdownGraceMs).unref();

  server.close(() => {
    void shutdownTracing().finally(() => process.exit(0));
  });
  server.closeIdleConnections();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
