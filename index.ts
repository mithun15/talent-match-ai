import "dotenv/config";
import { createInterface } from "node:readline";
import { HumanMessage, type BaseMessage } from "@langchain/core/messages";
import { ChatOpenAI } from "@langchain/openai";
import { createAgent, tool } from "langchain";
import * as z from "zod";

const currentTime = tool(() => new Date().toISOString(), {
  name: "get_current_time",
  description: "Get the current date and time in ISO 8601 format.",
  schema: z.object({}),
});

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
  if (!process.env.OPENAI_API_KEY) {
    throw new Error("Set OPENAI_API_KEY in your environment or .env file.");
  }

  const model = new ChatOpenAI({
    model: process.env.OPENAI_MODEL ?? "gpt-4o-mini",
    temperature: 0,
  });
  const agent = createAgent({
    model,
    tools: [currentTime],
    systemPrompt: "You are a helpful assistant. Be concise and accurate.",
  });
  const readline = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  let messages: BaseMessage[] = [];

  console.log("LangChain assistant. Ask a question or type /exit to quit.");
  process.stdout.write("You: ");

  try {
    for await (const line of readline) {
      const input = line.trim();
      if (input === "/exit") break;
      if (!input) {
        process.stdout.write("You: ");
        continue;
      }

      messages.push(new HumanMessage(input));
      const result = await agent.invoke({ messages });
      messages = result.messages;

      console.log(`Agent: ${getMessageText(messages.at(-1))}`);
      process.stdout.write("You: ");
    }
  } finally {
    readline.close();
  }

  console.log("\nGoodbye!");
}

main().catch((error: unknown) => {
  console.error("Agent failed:", error);
  process.exitCode = 1;
});
