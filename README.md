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

## Chunking

Resumes are chunked by section, and by job or project within a section. A chat
model marks where each starts (heading and date rules if it fails), and the
chunk text is cut from the original, never rewritten. Sizes are in tokens; see
`CHUNK_*` in `.env.example`. The code is in `indexer/chunking/`, and `npm test`
runs its tests.

After changing chunking, run `npm run reindex` to re-process the stored resumes
from S3 (`npm run reindex -- --dry-run` shows the chunks without saving).

## Search

Resume search is hybrid: OpenAI embeddings (cosine) and Qdrant's built-in BM25
each rank the chunks, and Reciprocal Rank Fusion merges the two rankings.
A local cross-encoder (`mixedbread-ai/mxbai-rerank-xsmall-v1`, about 105 MB,
downloaded on first use into `.models/`) then ranks the best fused chunks. The
final order blends its ranking with the fused one, because on its own it can
bury exact term matches. Set `RERANKER_MODEL=none` to turn it off. Results are grouped by resume. Starting the indexer upgrades an older,
dense-only collection from its stored text, without re-embedding.

## Observability

Set `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY` and `LANGFUSE_BASE_URL` in
`.env` to send traces to Langfuse, then restart the agent server and indexer.
Without the keys, tracing is off.

- `talent-match-chat`: model calls, tool calls and Qdrant searches for one chat
  turn, grouped into sessions by conversation.
- `index-resume`: timings and errors for each step of indexing a resume.

Chat traces contain the retrieved resume text, so use a Langfuse instance that
is allowed to hold candidates' personal data.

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
