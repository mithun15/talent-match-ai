import type { AnswerRun } from "./answer";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { mean } from "./metrics";
import { METHODS, type RetrievalRun } from "./score";

const fmt = (n: number) => (Number.isNaN(n) ? "n/a" : n.toFixed(2));
/** Average of the scores that exist; a score that doesn't apply to a run is NaN and skipped. */
const avg = (values: number[]) => mean(values.filter((v) => !Number.isNaN(v)));

/** Markdown table from rows of cells. */
function table(header: string[], rows: string[][]): string {
  const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
  return [line(header), line(header.map(() => "---")), ...rows.map(line)].join("\n");
}

function metricRow(label: string, runs: RetrievalRun[]): string[] {
  const ok = runs.filter((r) => !r.error);
  return [
    label,
    String(ok.length),
    fmt(avg(ok.map((r) => r.hitAt1))),
    fmt(avg(ok.map((r) => r.recallAt3))),
    fmt(avg(ok.map((r) => r.recallAt10))),
    fmt(avg(ok.map((r) => r.mrr))),
    fmt(avg(ok.map((r) => r.evidenceRecall))),
  ];
}

export function retrievalSummary(runs: RetrievalRun[]): string {
  const header = ["", "runs", "hit@1", "recall@3", "recall@10", "MRR", "evidence"];
  const errors = runs.filter((r) => r.error);
  const ok = runs.filter((r) => !r.error);
  const families = [...new Set(ok.map((r) => r.family))];

  const methodRows = METHODS.map((method) => {
    // By-resume searches only contain one resume, so ranking methods say nothing there.
    const ranks = ok.filter((r) => r.variant !== "byResume").map((r) => r.bestChunkRank[method]);
    const found = ranks.filter((r): r is number => r !== null);
    return [
      method,
      fmt(mean(ranks.map((r) => (r === null ? 0 : 1 / r)))),
      `${found.length}/${ranks.length}`,
    ];
  });

  const failures = ok.filter((r) => r.hitAt1 < 1 || r.recallAt3 < 1 || r.evidenceRecall < 1); // NaN < 1 is false: skipped scores never count as failures

  return [
    "# Retrieval results",
    "",
    "Scores are 0–1, higher is better. `n/a` means nothing could be scored.",
    "",
    table(header, [
      metricRow("ALL", ok),
      metricRow("natural query (with filler words)", ok.filter((r) => r.variant === "natural")),
      metricRow("clean query (filler words removed)", ok.filter((r) => r.variant === "clean")),
      metricRow("by resume (history follow-up search)", ok.filter((r) => r.variant === "byResume")),
    ]),
    "",
    "## By family",
    "",
    table(header, families.map((f) => metricRow(f, ok.filter((r) => r.family === f)))),
    "",
    "## Which stage ranks the right chunk best?",
    "",
    "Mean of 1/(best rank of a relevant chunk) per method, over the chunks the search returned. 1.00 = always first.",
    "",
    table(["method", "score", "found"], methodRows),
    "",
    `## Cases that missed something (${failures.length})`,
    "",
    failures.length
      ? table(
          ["case", "variant", "query", "first relevant at", "hit@1", "recall@3", "evidence", "returned (best first)"],
          failures.map((r) => [
            r.caseId, r.variant, r.query, String(r.firstRank ?? "not returned"),
            fmt(r.hitAt1), fmt(r.recallAt3), fmt(r.evidenceRecall),
            r.ranked.slice(0, 5).map((id) => id.replace("eval-", "")).join(", "),
          ]),
        )
      : "None.",
    "",
    errors.length ? `## Unavailable (${errors.length})\n\n${errors.map((r) => `- ${r.caseId} ${r.variant}: ${r.error}`).join("\n")}` : "",
  ].join("\n");
}

const csvCell = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;

/** Long-form results the lab's way: one row per run and metric. */
export function retrievalCsv(runs: RetrievalRun[]): string {
  const rows = [["case_id", "family", "variant", "query", "metric", "value"]];
  for (const r of runs) {
    for (const [metric, value] of Object.entries({
      hit_at_1: r.hitAt1, recall_at_3: r.recallAt3, recall_at_10: r.recallAt10,
      mrr: r.mrr, evidence_recall: r.evidenceRecall,
    })) {
      rows.push([r.caseId, r.family, r.variant, r.query, metric, Number.isNaN(value) ? "unavailable" : String(value)]);
    }
  }
  return rows.map((row) => row.map(csvCell).join(",")).join("\n");
}

export function writeResults(stage: string, files: Record<string, string>): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const dir = join(__dirname, "results", `${stamp}-${stage}`);
  mkdirSync(dir, { recursive: true });
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content);
  return dir;
}


const pct = (n: number, d: number) => (d ? `${Math.round((100 * n) / d)}%` : "n/a");

/** Markdown for the answer stage: each check on its own, never one headline number. */
export function answerSummary(runs: AnswerRun[], repeat: number): string {
  const ok = runs.filter((r) => !r.error);
  const errors = runs.filter((r) => r.error);
  const names = [...new Set(ok.flatMap((r) => r.checks.map((c) => c.name)))];

  const checkRows = names.map((name) => {
    const results = ok.flatMap((r) => r.checks.filter((c) => c.name === name));
    const applicable = results.filter((c) => c.status !== "na");
    const passed = applicable.filter((c) => c.status === "pass").length;
    return [name, pct(passed, applicable.length), `${passed}/${applicable.length}`, String(results.length - applicable.length)];
  });

  // A run passes only if every check that applies to it passes.
  const runPasses = (r: AnswerRun) => r.checks.every((c) => c.status !== "fail");
  const caseIds = [...new Set(ok.map((r) => r.caseId))];
  const caseRows = caseIds.map((id) => {
    const mine = ok.filter((r) => r.caseId === id);
    const passed = mine.filter(runPasses).length;
    const failed = [...new Set(mine.flatMap((r) => r.checks.filter((c) => c.status === "fail").map((c) => c.name)))];
    return { id, passed, total: mine.length, failed, query: mine[0].query, family: mine[0].family };
  });
  const families = [...new Set(caseRows.map((c) => c.family))];

  const failingRuns = ok.filter((r) => !runPasses(r));
  const excerpt = (s: string) => s.replace(/\s+/g, " ").slice(0, 280);

  return [
    "# Answer results (deterministic checks)",
    "",
    `Each case was run ${repeat} time(s). A check that does not apply to a case is "N/A", not a pass.`,
    "",
    table(["check", "pass rate", "passed", "N/A"], checkRows),
    "",
    "## By family (runs where every applicable check passed)",
    "",
    table(["family", "runs passing"], families.map((f) => {
      const mine = caseRows.filter((c) => c.family === f);
      const p = mine.reduce((s, c) => s + c.passed, 0);
      const t = mine.reduce((s, c) => s + c.total, 0);
      return [f, `${p}/${t} (${pct(p, t)})`];
    })),
    "",
    "## Cases that failed in at least one run",
    "",
    caseRows.some((c) => c.passed < c.total)
      ? table(["case", "query", "passed", "failed checks"], caseRows.filter((c) => c.passed < c.total).map((c) => [c.id, c.query, `${c.passed}/${c.total}`, c.failed.join(", ")]))
      : "None.",
    "",
    "## Failing runs",
    "",
    failingRuns.length
      ? failingRuns.map((r) => [
          `### ${r.caseId} #${r.repeat}: ${r.query}`,
          `Searches: ${r.searches.map((s) => `"${s.query}"${s.resumeIds?.length ? ` (in ${s.resumeIds.length} resume)` : ""}`).join(", ") || "none"}`,
          ...r.checks.filter((c) => c.status === "fail").map((c) => `- **${c.name}**: ${c.detail}`),
          `Answer: ${excerpt(r.answer)}`,
        ].join("\n")).join("\n\n")
      : "None.",
    "",
    errors.length ? `## Unavailable (${errors.length})\n\n${errors.map((r) => `- ${r.caseId} #${r.repeat}: ${r.error}`).join("\n")}` : "",
  ].join("\n");
}

import type { JudgeCheckRun, JudgedRun } from "./judge-stage";

/** Share of claims that were supported, over all judged runs, plus the unsupported ones. */
export function judgeSummary(runs: JudgedRun[], model: string): string {
  const failed = runs.filter((r) => r.judge.error);
  const judged = runs.filter((r) => !r.judge.error);
  const withClaims = judged.filter((r) => r.judge.claims.length);
  const claims = withClaims.flatMap((r) => r.judge.claims);
  const supported = claims.filter((c) => c.supported).length;
  const allSupported = withClaims.filter((r) => r.judge.claims.every((c) => c.supported));
  const families = [...new Set(withClaims.map((r) => r.family))];

  const unsupportedRuns = withClaims.filter((r) => r.judge.claims.some((c) => !c.supported));
  return [
    "# Answer results (LLM judge: are the claims supported by the resume text?)",
    "",
    `Judge model: ${model}. **Uncalibrated**: not yet compared with a human's labels beyond the 12-item check below.`,
    "",
    table(["measure", "value"], [
      ["claims judged", String(claims.length)],
      ["claim support rate", `${pct(supported, claims.length)} (${supported}/${claims.length})`],
      ["runs with every claim supported", `${pct(allSupported.length, withClaims.length)} (${allSupported.length}/${withClaims.length})`],
      ["runs with no claims (nothing to judge)", String(judged.length - withClaims.length)],
      ["runs where the judge failed (unavailable)", String(failed.length)],
      ["context", `${judged.filter((r) => r.contextSource === "captured").length} captured, ${judged.filter((r) => r.contextSource === "replayed").length} replayed searches`],
    ]),
    "",
    "## By family",
    "",
    table(["family", "runs with every claim supported"], families.map((f) => {
      const mine = withClaims.filter((r) => r.family === f);
      const ok = mine.filter((r) => r.judge.claims.every((c) => c.supported)).length;
      return [f, `${ok}/${mine.length} (${pct(ok, mine.length)})`];
    })),
    "",
    `## Runs with an unsupported claim (${unsupportedRuns.length})`,
    "",
    unsupportedRuns.length
      ? unsupportedRuns.map((r) => [
          `### ${r.caseId} #${r.repeat}: ${r.query}`,
          ...r.judge.claims.filter((c) => !c.supported).map((c) => `- "${c.claim}": ${c.reason}`),
        ].join("\n")).join("\n\n")
      : "None.",
    "",
    failed.length ? `## Unavailable (${failed.length})\n\n${failed.map((r) => `- ${r.caseId} #${r.repeat}: ${r.judge.error}`).join("\n")}` : "",
  ].join("\n");
}

/** How often the judge agrees with the 12 claims whose answer is known. */
export function judgeCheckSummary(runs: JudgeCheckRun[], model: string): string {
  const scored = runs.filter((r) => r.judged !== null);
  const agree = scored.filter((r) => r.judged === r.supported);
  return [
    "# Judge check (12 claims with known answers)",
    "",
    `Judge model: ${model}. Agreement ${agree.length}/${scored.length} (${pct(agree.length, scored.length)}); ${runs.length - scored.length} unavailable.`,
    "",
    table(["id", "claim", "should be", "judge said", "ok"], runs.map((r) => [
      r.id, r.claim, r.supported ? "supported" : "not supported",
      r.judged === null ? "unavailable" : r.judged ? "supported" : "not supported",
      r.judged === null ? "?" : r.judged === r.supported ? "yes" : "**NO**",
    ])),
    "",
    ...runs.filter((r) => r.judged !== null && r.judged !== r.supported).map((r) => `- ${r.id}: ${r.reason}`),
  ].join("\n");
}
