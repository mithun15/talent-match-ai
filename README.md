# Talent Match AI

A minimal LangChain.js agent served to an Angular chat UI through CopilotKit.
It keeps conversation history and includes a `get_current_time` tool as an
example of how to give an agent capabilities.

## Setup

1. Install Node.js 20 or later.
2. Install dependencies with `npm install`.
3. Copy `.env.example` to `.env` and set `OPENAI_API_KEY`.
4. Start the CopilotKit runtime with `npm run dev`.
5. In a separate terminal, start the Angular app from `../talent-match-ui` with
   `npm start`.

Set `OPENAI_MODEL` in `.env` to use a different OpenAI chat model. Type
`/exit` to end the terminal chat.

The Angular app is configured to proxy `/api/copilotkit` to this runtime on
port 8200. Run `npm run chat` to use the agent in the terminal instead. For a
production build, run `npm start`; `npm run typecheck` checks the TypeScript
without generating build output.

## Resume upload backend

The resume API runs separately from the CopilotKit runtime:

```bash
cd nest-backend
npm install
npm run start:dev
```

The API listens on port `8300` by default. Upload a PDF or DOCX resume with:

```bash
curl -F "resume=@/path/to/resume.pdf" http://localhost:8300/api/resumes/upload
```
