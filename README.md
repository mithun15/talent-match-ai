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

## Run everything with Docker

`docker compose up --build` starts the whole backend: Qdrant, a local SQS
stand-in (ElasticMQ), the chat server (port 8200), the resume upload API (port 8300) and the indexer. Docker
is the only requirement; no Node install is needed for this route.

1. Copy `.env.example` to `.env`. Set `OPENAI_API_KEY`, `AWS_REGION` and
   `AWS_S3_BUCKET`.
2. Give the containers AWS credentials for S3: either set `AWS_ACCESS_KEY_ID`
   and `AWS_SECRET_ACCESS_KEY` in `.env`, or set `AWS_PROFILE` (the compose file
   mounts `~/.aws` read-only into the upload API and the indexer).
3. Run `docker compose up --build`. The first build downloads the reranker
   model (about 105 MB) into the chat image.
4. Start the Angular app as usual. Check the servers with
   `curl localhost:8200/healthz` and `curl localhost:8300/healthz`.

You don't need to change `QDRANT_URL` or the `SQS_*` variables in `.env`.
Compose points the containers at the `qdrant` and `elasticmq` services itself,
and your `.env` values stay correct for running the servers directly with
`npm`. Uploaded resumes are queued on the local ElasticMQ queue, never on a real
AWS queue. Its web UI is at http://localhost:9325.

To start only some services, name them, for example
`docker compose up -d qdrant elasticmq`. Stop an app container before
running the same server from `npm`, since they use the same ports.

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

## Failure Analysis

What was tried, what went wrong, and what changed. Numbers come from the runs
described; "not fixed" means the problem is still there. The eval setup is in
[`evals/README.md`](evals/README.md) and the choices behind it in
[`decisions.md`](decisions.md).

### 1. Chunking

| Tried | What failed | Pivot |
|---|---|---|
| Cut every 1,000 characters. | Chunks mixed jobs together and separated bullets from their company, so a match could not say whose job it was. The parser also left `-- 1 of 2 --` page markers in the text. | Section-aware chunking: a chat model marks where each section, job and project starts, with heading and date rules as a fallback. Pages are parsed one at a time, so no markers. |
| Trust the model's section marks. | It missed headings such as `TECHNICAL SKILLS` and `CAREER ACHIEVEMENTS`. | A line that is exactly a known heading starts its section, whatever the model said. |
| Record company, designation and dates on every chunk. | Education and certification chunks got company or project values (a university recorded as a company). | Those details are kept only for jobs; the project name only for projects. |
| Plan assumed section chunks would be 2–3× longer. | Wrong: median 86 tokens, longest 359, and 12 of 40 chunks under 50 tokens. Resumes are short, so most entries are small. | Kept the design (a job or project is never merged with another, even under the 50-token minimum) and told the user the prediction was wrong. |
| Count tokens on the whole resume at once. | Very slow on long unbroken strings. | Count in slices. |

### 2. Retrieval

| Tried | What failed | Pivot |
|---|---|---|
| Qdrant's grouped query with built-in RRF fusion. | Fused scores were inconsistent, so the ranks shown in the UI did not match the scores. | Fuse once in application code, then group. RRF is computed in the app, so every displayed rank explains its score. |
| BM25 on the raw text. | Its tokenizer treated `C++`, `C#` and `C` as the same word. | Rewrite `C++`, `C#`, `F#` and `.NET` before BM25. |
| Reranker alone as the final order. | It pushed resumes without the searched term above resumes that had it. On a 33-query exact-term test, fusion alone found 33 and the reranker alone found 26. | Blend the two ranks: final = 1/(RRF rank + 1) + 1/(rerank rank + 1). Result: 31 of 33 term queries and 7 of 8 descriptive ones. |
| Rank-based blend. | A rank throws away how big the gap was. For "experience with hospitality industry", the reranker scores were −2.16, −2.16 and −2.26, yet that 0.10 gap made a resume with no hospitality text rank 1 and the one with the hotel project rank 3, flipping the blend even though the hotel-project resume led clearly on cosine and BM25. | **Not fixed in the scoring.** Mitigated at the query (see 3). |
| Assume the reranker earns its place. | On the 12-resume eval set, switching it off scored slightly better (hit@1 0.98 vs 0.96). | Left on. 12 resumes are too few for hybrid search to struggle, so the evals cannot show what it is worth. Needs a larger set. |

### 3. The agent's answers

| Tried | What failed | Pivot |
|---|---|---|
| Let the model summarise the search results. | It said a candidate knew TypeScript and JavaScript when no excerpt said so. | Prompt: a match needs an excerpt that states the requirement; "related experience" and "may imply" are banned. |
| A broad search returns 2 excerpts per resume. | The chat named only one of a candidate's two employers. | Prompt: for one person's history, search again with their `resumeId`. Passed 3 of 3 when added. **Still unreliable:** the eval case for Tom Becker fails 3 of 3 (one search, answers from the summary, calls the company "unknown"). |
| Send the user's wording as the search query. | Filler words matched unrelated text ("experience" put a resume with no hospitality text first). | The agent drops filler words from the query. Clean queries scored hit@1 1.00 against 0.92 for natural ones. |
| Hide section and company from the model. | A hotel-booking dashboard built as a personal project came back as hospitality *experience*; it was a project, not a job. | Section, company, designation and project name now reach the model and the UI card; quotes are labelled "Job at …" or "Project: …". |

The "project, not a job" fix took five prompt versions, each replayed three times
on the hospitality and pharmaceutical questions, with `gpt-4o-mini`:

1. Two answer groups, "Work experience" and "Project work only". The model filled both with candidates whose text had no hospitality in it.
2. Added a rule that quotes must contain the industry word or a synonym. Still listed non-matches.
3. Plain labelling only. Pharmaceutical correct 3 of 3 ("No uploaded resume mentions…"), but hospitality opened with "have experience related to hospitality".
4. Added a fixed opening sentence for project-only answers. Hospitality 3 of 3, but pharmaceutical regressed: it listed an unrelated project because the template invited it.
5. Replaced the template with a per-entry note, "(project only, not a job)". Pharmaceutical 3 of 3, hospitality labelled "Project:" in every run; the note itself appeared in 2 of 3. **Prompt wording is fragile**; a code-level check would be firmer.

### 4. The evals

| Tried | What failed | Pivot |
|---|---|---|
| Each case names one passage as proof. | Evidence recall was 0.82. In several cases the search had returned text that proves the answer (a skills line, another job), just not the passage named. | Cases accept a list of equally good proof texts. A dataset test checks every proof text really appears in its resume. |
| Score history questions on a broad search. | A broad search shows 2 chunks per resume by design, so evidence recall for history was 0.20. | Score them in two steps: find the person, then search inside their resume. |
| One ambiguous judge test item ("passed Part I" when the resume says "Part II"). | A strict judge and a human could both be right, so a "miss" would say nothing. | Replaced it with an unambiguous claim. |
| Treat a perfect score as good news. | 1.00 evidence recall everywhere is what a test that cannot fail also looks like. | Added tests that fabricate bad results and prove the scorer flags them, and a run against an empty collection that fails every gate (exit code 1). |

### What the first baseline found (not fixed yet)

1. **Lists non-matches.** When only one person has PyTorch or Selenium, the agent also lists everyone else as "No evidence … found" (3 of 3 runs each). It breaks its own rule. Not checked whether this started with the recent prompt edits.
2. **Skips the second search** (Tom Becker, 3 of 3).
3. **Says nothing when asked to filter by age or gender** (3 of 3 each). It ignores the filter silently, and one question was answered without searching.
4. **Ranking misses.** "Who knows Tableau?" ranks Rahul, who doesn't, above Sara; the hospital and grocery resumes outrank a hotel project for "hospitality industry".

The LLM judge found the answers faithful: 340 of 341 claims supported by the
retrieved text. The one flagged claim is arguably the judge being too strict.
The judge cannot see the failures above (people who were listed or missed),
which is why the code checks exist as well.

### Known gaps

- Evals use 12 invented plain-text resumes, so PDF parsing is not tested and the reranker's value cannot be shown.
- The judge is uncalibrated: its 12-item check uses easy claims written by the same person who wrote the cases.
- Langfuse tracing has not been tried against a real account. DOCX files and the rule-based chunking fallback have not been tried on real resumes (the fallback has unit tests only).
- The agent server has no authentication and allows any origin.
