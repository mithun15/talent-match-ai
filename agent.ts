import { ChatOpenAI } from "@langchain/openai";
import { createAgent, tool } from "langchain";
import * as z from "zod";

const currentTime = tool(() => new Date().toISOString(), {
  name: "get_current_time",
  description: "Get the current date and time in ISO 8601 format.",
  schema: z.object({}),
});

export function createTalentMatchAgent() {
  if (!process.env.OPENAI_API_KEY) {
    throw new Error("Set OPENAI_API_KEY in your environment or .env file.");
  }

  const model = new ChatOpenAI({
    model: process.env.OPENAI_MODEL ?? "gpt-4o-mini",
    temperature: 0,
  });

  return createAgent({
    model,
    tools: [currentTime],
    systemPrompt: "You are a helpful assistant. Be concise and accurate.",
  });
}
