import "dotenv/config";
import { createInterface } from "node:readline/promises";
import { HumanMessage, type BaseMessage } from "@langchain/core/messages";
import { createTalentMatchAgent } from "./agent";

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
      const result = await agent.invoke({ messages });
      messages = result.messages;

      console.log(`Agent: ${getMessageText(messages.at(-1))}`);
    }
  } finally {
    terminal.close();
  }

  console.log("\nGoodbye!");
}

main().catch((error: unknown) => {
  console.error("Agent failed:", error);
  process.exitCode = 1;
});
