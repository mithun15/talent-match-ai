import "dotenv/config";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline/promises";
import { HumanMessage, type BaseMessage } from "@langchain/core/messages";
import { createTalentMatchAgent } from "./agent";
import { shutdownTracing, startChatTrace } from "./observability";

function getMessageText(message: BaseMessage | undefined): string {
  if (!message) return "";
  if (typeof message.content === "string") return message.content;

  return message.content
    .map((part) => {
      if (typeof part === "string") return part;
      return "text" in part && typeof part.text === "string" ? part.text : "";
    })
    .join("");
}

async function main(): Promise<void> {
  const agent = createTalentMatchAgent();
  const terminal = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  let inputClosed = false;
  terminal.once("close", () => {
    inputClosed = true;
  });
  let messages: BaseMessage[] = [];
  const sessionId = randomUUID();

  console.log("LangChain assistant. Ask a question or type /exit to quit.");

  try {
    while (true) {
      let input: string;
      try {
        input = (await terminal.question("You: ")).trim();
      } catch (error) {
        if (inputClosed) break;
        throw error;
      }

      if (input === "/exit") break;
      if (!input) continue;

      messages.push(new HumanMessage(input));
      const chatTrace = startChatTrace(input, sessionId);
      try {
        const result = await chatTrace.run(() =>
          agent.invoke({ messages }, { callbacks: chatTrace.callbacks }),
        );
        messages = result.messages;
      } catch (error) {
        chatTrace.end("", error);
        throw error;
      }

      const answer = getMessageText(messages.at(-1));
      chatTrace.end(answer);
      console.log(`Agent: ${answer}`);
    }
  } finally {
    terminal.close();
    await shutdownTracing();
  }

  console.log("\nGoodbye!");
}

main().catch((error: unknown) => {
  console.error("Agent failed:", error);
  process.exitCode = 1;
});
