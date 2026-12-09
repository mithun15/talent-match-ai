import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { AnswerRun } from "./answer";
import { mean } from "./metrics";
import type { JudgeCheckRun, JudgedRun } from "./judge-stage";
import type { RetrievalRun } from "./score";

export type Gates = { retrieval: Record<string, number>; answer: Record<string, number>; judge: Record<string, number> };
export interface GateResult { metric: string; value: number; minimum: number; pass: boolean }

export const loadGates = (): Gates =>
  JSON.parse(readFileSync(join(__dirname, "gates.json"), "utf8")) as Gates;

const avg = (values: number[]) => mean(values.filter((v) => !Number.isNaN(v)));

export function retrievalValues(runs: RetrievalRun[]): Record<string, number> {
  const ok = runs.filter((r) => !r.error);
  return {
    hit_at_1: avg(ok.map((r) => r.hitAt1)),
    recall_at_3: avg(ok.map((r) => r.recallAt3)),
    mrr: avg(ok.map((r) => r.mrr)),
    evidence_recall: avg(ok.map((r) => r.evidenceRecall)),
  };
}

/** Pass rate of each check over the runs it applied to. */
export function answerValues(runs: AnswerRun[]): Record<string, number> {
  const results = runs.filter((r) => !r.error).flatMap((r) => r.checks).filter((c) => c.status !== "na");
  const names = [...new Set(results.map((c) => c.name))];
  return Object.fromEntries(
    names.map((name) => {
      const mine = results.filter((c) => c.name === name);
      return [name, mine.filter((c) => c.status === "pass").length / mine.length];
    }),
  );
}

/** Share of claims supported, and share of answers whose every claim is supported. */
export function judgeValues(runs: JudgedRun[]): Record<string, number> {
  const withClaims = runs.filter((r) => !r.judge.error && r.judge.claims.length);
  const claims = withClaims.flatMap((r) => r.judge.claims);
  return {
    claim_support_rate: claims.filter((c) => c.supported).length / claims.length,
    runs_all_supported: withClaims.filter((r) => r.judge.claims.every((c) => c.supported)).length / withClaims.length,
  };
}

/** How often the judge agrees with the claims whose answer is known. */
export function judgeCheckValues(runs: JudgeCheckRun[]): Record<string, number> {
  const scored = runs.filter((r) => r.judged !== null);
  return { judge_check_agreement: scored.filter((r) => r.judged === r.supported).length / runs.length };
}

/** A metric that could not be measured (NaN, or missing) FAILS its gate: no data is not a pass. */
export function checkGates(minimums: Record<string, number>, values: Record<string, number>): GateResult[] {
  return Object.entries(minimums).map(([metric, minimum]) => {
    const value = values[metric] ?? NaN;
    return { metric, value, minimum, pass: value >= minimum };
  });
}

export function gateTable(results: GateResult[]): string {
  const rows = results.map((g) =>
    `| ${g.metric} | ${Number.isNaN(g.value) ? "n/a" : g.value.toFixed(2)} | ${g.minimum.toFixed(2)} | ${g.pass ? "pass" : "**FAIL**"} |`);
  return ["## Gates", "", "| metric | value | minimum | result |", "| --- | --- | --- | --- |", ...rows].join("\n");
}
