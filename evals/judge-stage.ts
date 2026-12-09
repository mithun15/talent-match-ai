import type { AnswerRun } from "./answer";
import { resumes, resumeText } from "./data";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { finalizeVerdicts, judgeAnswer, type JudgeModel, type JudgeResult, type Retrieved } from "./judge";
import { searchResumes } from "../indexer/vectorstore";

export interface JudgedRun {
  caseId: string;
  family: AnswerRun["family"];
  query: string;
  repeat: number;
  answer: string;
  /** captured = saved during the agent run; replayed = searches re-run (the search is repeatable). */
  contextSource: "captured" | "replayed";
  judge: JudgeResult;
}

/** Re-runs the agent's searches to get the text it saw, for runs saved before context was captured. */
async function replay(run: AnswerRun): Promise<Retrieved[]> {
  const out = new Map<string, Retrieved>();
  for (const s of run.searches) {
    for (const c of await searchResumes(s.query, s.resumeIds ?? [])) {
      const have = out.get(c.resumeId);
      const chunks = c.chunks.map((k) => k.text);
      out.set(c.resumeId, have ? { ...have, chunks: [...new Set([...have.chunks, ...chunks])] } : { resumeId: c.resumeId, fileName: c.fileName, chunks });
    }
  }
  return [...out.values()];
}

export async function judgeRuns(runs: AnswerRun[], model: JudgeModel, concurrency = 6): Promise<JudgedRun[]> {
  const usable = runs.filter((r) => !r.error);
  const results: JudgedRun[] = new Array(usable.length);
  let next = 0;
  let done = 0;
  async function worker() {
    while (next < usable.length) {
      const i = next++;
      const run = usable[i];
      const contextSource = run.retrieved ? "captured" : "replayed";
      const retrieved = run.retrieved ?? (await replay(run));
      results[i] = {
        caseId: run.caseId, family: run.family, query: run.query, repeat: run.repeat,
        answer: run.answer, contextSource, judge: await judgeAnswer(model, run.answer, retrieved),
      };
      console.log(`  judged ${++done}/${usable.length} ${run.caseId} #${run.repeat}`);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, usable.length) }, worker));
  return results;
}

export const loadAnswerRuns = (dir: string): AnswerRun[] =>
  JSON.parse(readFileSync(join(dir, "raw-runs.json"), "utf8")) as AnswerRun[];

/** Known right/wrong claims: does the judge agree with a human (me, here, for 12 items)? */
export interface JudgeCheckItem { id: string; resumeId: string; claim: string; supported: boolean }
export interface JudgeCheckRun extends JudgeCheckItem { judged: boolean | null; reason: string; error?: string }

export async function runJudgeCheck(model: JudgeModel): Promise<JudgeCheckRun[]> {
  const items = JSON.parse(readFileSync(join(__dirname, "data", "judge-checks.json"), "utf8")) as JudgeCheckItem[];
  const out: JudgeCheckRun[] = [];
  for (const item of items) {
    const resume = resumes.find((r) => r.id === item.resumeId)!;
    const context = `[${resume.fileName} | ${resume.id}]\n${resumeText(resume)}`;
    try {
      const raw = await model.verifyClaims([item.claim], context);
      const [verdict] = finalizeVerdicts([item.claim], raw, context);
      out.push({ ...item, judged: verdict.supported, reason: verdict.reason });
    } catch (error) {
      out.push({ ...item, judged: null, reason: "", error: String(error) });
    }
  }
  return out;
}
