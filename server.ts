import "dotenv/config";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { EventType } from "@ag-ui/client";
import {
  AIMessage,
  HumanMessage,
  type BaseMessage,
} from "@langchain/core/messages";
import {
  BuiltInAgent,
  CopilotRuntime,
  InMemoryAgentRunner,
} from "@copilotkit/runtime/v2";
import { createCopilotNodeListener } from "@copilotkit/runtime/v2/node";
import { createTalentMatchAgent } from "./agent";

const langChainAgent = createTalentMatchAgent();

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
      const messageId = randomUUID();
      yield {
        type: EventType.TEXT_MESSAGE_START,
        messageId,
        role: "assistant" as const,
      };

      const messages: BaseMessage[] = [];
      for (const message of input.messages) {
        const content = getTextContent(message.content);
        if (message.role === "user") {
          messages.push(new HumanMessage(content));
        } else if (message.role === "assistant") {
          messages.push(new AIMessage(content));
        }
      }

      const stream = await langChainAgent.stream(
        { messages },
        { streamMode: "messages", signal: abortSignal },
      );

      for await (const [chunk] of stream) {
        if (chunk.getType() !== "ai") continue;

        const delta = getTextContent(chunk.content);
        if (delta) {
          yield {
            type: EventType.TEXT_MESSAGE_CONTENT,
            messageId,
            delta,
          };
        }
      }

      yield { type: EventType.TEXT_MESSAGE_END, messageId };
    }

    return responseEvents();
  },
});

const runtime = new CopilotRuntime({
  agents: { default: copilotAgent },
  runner: new InMemoryAgentRunner(),
});

const port = Number(process.env.PORT ?? 8200);
const server = createServer(
  createCopilotNodeListener({
    runtime,
    basePath: "/api/copilotkit",
    cors: true,
  }),
);

server.listen(port, () => {
  console.log(`CopilotKit runtime listening at http://localhost:${port}/api/copilotkit`);
});
