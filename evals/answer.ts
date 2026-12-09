import { createTalentMatchAgent } from "../agent";
import { checkAnswer, type AgentRun, type CheckResult } from "./checks";
import type { Retrieved } from "./judge";
import type { EvalCase, EvalResume } from "./types";

export interface AnswerRun {
  caseId: string;
  family: EvalCase["family"];
  query: string;
  repeat: number;
  answer: string;
  searches: AgentRun["searches"];
  /** The resume text the agent was shown, kept so answers can be judged later. */
  retrieved?: Retrieved[];
  checks: CheckResult[];
  error?: string;
}

/** Flattens a model message's content (a string, or a list of text blocks) to text. */
function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map((block) => (typeof block === "string" ? block : (block as { text?: string }).text ?? "")).join("");
  }
  return "";
}

/** Asks the real agent one question and records its final answer and every search it made. */
export async function askAgent(
  agent: ReturnType<typeof createTalentMatchAgent>,
  query: string,
): Promise<AgentRun & { retrieved: Retrieved[] }> {
  const result = await agent.invoke({ messages: [{ role: "user", content: query }] });
  const searches: AgentRun["searches"] = [];
  const retrieved: Retrieved[] = [];
  for (const message of result.messages) {
    // The tool's reply is the JSON list of candidates and chunks the model read.
    const reply = message as { name?: string; content?: unknown };
    if (reply.name === "search_resumes" && typeof reply.content === "string") {
      try {
        const found = JSON.parse(reply.content) as { resumeId: string; fileName: string; chunks: { text: string }[] }[];
        for (const c of found) retrieved.push({ resumeId: c.resumeId, fileName: c.fileName, chunks: c.chunks.map((k) => k.text) });
      } catch {
        // "No indexed resumes were found." is plain text: nothing was retrieved.
      }
    }
    const calls = (message as { tool_calls?: { name: string; args: { query?: string; resumeIds?: string[] } }[] }).tool_calls ?? [];
    for (const call of calls) {
      if (call.name === "search_resumes") {
        searches.push({ query: String(call.args.query ?? ""), resumeIds: call.args.resumeIds });
      }
    }
  }
  return { answer: textOf(result.messages.at(-1)?.content), searches, retrieved };
}

/** Runs every case `repeat` times, a few at a time. A crashed run is recorded as an error, not a failure. */
export async function runAnswers(
  testCases: EvalCase[],
  resumes: EvalResume[],
  repeat: number,
  concurrency = 4,
): Promise<AnswerRun[]> {
  const agent = createTalentMatchAgent();
  const jobs = testCases.flatMap((testCase) => Array.from({ length: repeat }, (_, i) => ({ testCase, repeat: i + 1 })));
  const runs: AnswerRun[] = new Array(jobs.length);
  let next = 0;
  let done = 0;

  async function worker() {
    while (next < jobs.length) {
      const index = next++;
      const { testCase, repeat: n } = jobs[index];
      const base = { caseId: testCase.caseId, family: testCase.family, query: testCase.query, repeat: n };
      try {
        const run = await askAgent(agent, testCase.query);
        runs[index] = { ...base, ...run, checks: checkAnswer(testCase, resumes, run) };
      } catch (error) {
        runs[index] = { ...base, answer: "", searches: [], checks: [], error: String(error) };
      }
      console.log(`  ${++done}/${jobs.length} ${testCase.caseId} #${n}`);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, jobs.length) }, worker));
  return runs;
}
