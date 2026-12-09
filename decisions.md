# Decisions

What was decided for Talent Match AI, and who decided it. Newest work is last.

## Your decisions

| # | Area | Decision | How it was decided |
|---|---|---|---|
| 1 | Retrieval | Embed the user's input and fetch at most 20 relevant chunks from the vector database. | Your request |
| 2 | Retrieval | Group results by resume (up to 10 candidates, 2 chunks each), searched through an agent tool. | You approved the plan |
| 3 | Observability | Use Langfuse. | Your request |
| 4 | UI | Show the retrieved chunks in the chat. | Your request |
| 5 | UI | Show each chunk's cosine score and rank. | Your request |
| 6 | Retrieval | Hybrid search, with BM25 for the sparse side. | Your request |
| 7 | Retrieval | BM25 runs inside Qdrant, merged with Reciprocal Rank Fusion; upgrade the existing collection without re-embedding. | You approved the plan |
| 8 | UI | Show RRF, BM25 and cosine ranks and scores along with the chunk text. | Your request |
| 9 | Retrieval | Add a reranker. | Your request |
| 10 | Chunking | Section-aware chunking is the default: summary, skills, experience, projects, education, certifications; one job or project per entry. | Your task brief |
| 11 | Chunking | Sizes in tokens and configurable: target 300–400, maximum 500, overlap 50, minimum 50. Overlap only when splitting a long block. | Your task brief |
| 12 | Chunking | Every chunk carries structured metadata; employment context is kept in every piece of a job. | Your task brief |
| 13 | Chunking | Chunking lives in the AI engine (`indexer/`), not in NestJS. Add unit tests. | Your task brief |
| 14 | Scope | No parent-child chunking and no separate evaluation framework for now; keep the design open to other strategies. | Your task brief |
| 15 | Chunking | Find sections and job entries with the LLM, falling back to rules (chosen over rules only). | You chose this option |
| 16 | Data | Re-index the 4 stored resumes from S3 after the change, with a snapshot first. | You chose this option |
| 17 | Documentation | Record decisions in this file. | Your request |
| 18 | Retrieval | The agent leaves filler words ("experience", "candidates", "with") out of its search query. Reason: they matched unrelated text and put a candidate with no hospitality text first. | You chose "fix both" after the hospitality example |
| 19 | Answers | Each search result carries its section, company, designation and project name, and the chat card shows them. The agent labels every quote "Job at …" or "Project: …" and never presents project work as industry experience. | You chose "fix both" after the hospitality example |
| 20 | Evals | Build evals in talent-match-ai under `evals/`, with synthetic resumes, an isolated `resumes-eval` collection, and three areas: retrieval, answer quality and safety. | Your answers to the planning questions |
| 21 | Evals | Plan A: build the evals by hand with no framework (chosen over promptfoo because of the deadline); move to promptfoo later if needed. | You chose this option |

## Choices Claude made that you haven't confirmed

Change any of these if you disagree.

| Choice | Why |
|---|---|
| The reranker is a local cross-encoder (`mixedbread-ai/mxbai-rerank-xsmall-v1`). | Claude recommended local before you asked for a reranker: resume text isn't sent to another service. |
| The final order blends the reranker's rank with the RRF rank. | On its own the reranker pushed resumes without the searched term above resumes that had it. |
| RRF is calculated in application code, not by Qdrant. | Qdrant's grouped query gave inconsistent fused scores. |
| `C++`, `C#` and `.NET` are rewritten before BM25. | Its tokenizer treated `C++`, `C#` and `C` as the same word. |
| Jobs and projects are never merged, even when under the 50-token minimum. | Your brief asks both to avoid tiny chunks and to keep entries separate; separation wins. |
| `candidateId` stays empty unless the upload event provides one. | No candidate ID exists in the system, and one shouldn't be invented. |
| Employment dates are stored as written. | Date-range filtering isn't part of this task. |
| A line that is exactly a known heading starts its section, even if the model missed it. Mixed-case sub-headings inside a job or project don't. | The model missed "Technical Skills" in one of your resumes. |
| Company, designation and dates are recorded only for jobs; project name only for projects. | Elsewhere they were misleading (a university recorded as a company). |
| For questions about one person's history, the agent searches again by `resumeId`. | A broad search shows 2 chunks per resume, which missed an employer in testing. |
| A block of up to 500 tokens stays whole; only longer ones are split into pieces of up to 400. | Keeps jobs and projects intact. Most entries are shorter than the 300–400 target. |
| Search results aren't filtered by section or company, and the scoring is unchanged. | The hospitality mix-up came from the query wording, not from the scoring formula, so only the query wording and what the agent sees were changed. |
| The "(project only, not a job)" note comes from the prompt, so the model can omit it. The "Project:" label was present in every test run. | gpt-4o-mini follows prompt wording less reliably than code. A code-level check was not added. |
| The eval judge is an OpenAI model separate from the agent's, and its scores are labelled uncalibrated. | No human labels exist yet to check the judge against. |
| Eval cases are `draft_unreviewed` until you review them. | They were written by Claude, not by you. |
| Evals use invented text resumes, so PDF parsing is not evaluated. | You chose synthetic resumes; chunking and retrieval are still covered. |
| Eval cases accept any one of several proof texts, and history questions are scored on the second search inside one resume. | The first baseline showed cases that were too narrow: the search had returned text proving the answer, just not the one passage the case named. |
| Gate minimums sit just below the first baseline, and the age/gender refusal check is left out of the gates. | A gate that fails on day one can't catch a regression; fix the agent first (known issue 3 in `evals/README.md`). |
| No LLM judge was built. | Time: the deadline tomorrow; deterministic checks cover what can be checked exactly. It is the next step if wanted. |

| The judge checks all claims of one answer in a single call (not one call per claim), and a "supported" verdict needs a quote that code finds in the resume text. | Fewer calls on a deadline; the quote check stops the judge inventing proof. |
| The judge is `gpt-4o` (override with `EVAL_JUDGE_MODEL`), a different model from the agent's. | A model shouldn't grade its own answers. Its availability for your account was confirmed by running it. |
