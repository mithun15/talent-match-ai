# Talent Match AI

A minimal terminal chat agent built with LangChain.js and OpenAI. It keeps
conversation history and includes a `get_current_time` tool as an example of
how to give an agent capabilities.

## Setup

1. Install Node.js 20 or later.
2. Install dependencies with `npm install`.
3. Copy `.env.example` to `.env` and set `OPENAI_API_KEY`.
4. Start the agent with `npm start` (builds the TypeScript source before running).

Set `OPENAI_MODEL` in `.env` to use a different OpenAI chat model. Type
`/exit` to end the conversation.

Run `npm run dev` to start the agent in TypeScript watch mode, or
`npm run typecheck` to check types without generating build output.
