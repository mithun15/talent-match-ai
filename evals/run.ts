import { assertEvalCollection } from "./env"; // must be first
import { config } from "../indexer/config";
import { warmUpReranker } from "../indexer/rerank";
import { runAnswers } from "./answer";
import { createOpenAiJudge, JUDGE_MODEL } from "./judge";
import { judgeRuns, loadAnswerRuns, runJudgeCheck } from "./judge-stage";
import { answerValues, checkGates, gateTable, judgeCheckValues, judgeValues, loadGates, retrievalValues } from "./gates";
import { cases, resumes } from "./data";
import { answerSummary, judgeCheckSummary, judgeSummary, retrievalCsv, retrievalSummary, writeResults } from "./report";
import { runRetrieval } from "./retrieval";

const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? undefined : args[i + 1];
};

async function main() {
  assertEvalCollection(config.qdrant.collection);
  const stage = flag("stage") ?? "retrieval";
  const only = flag("case")?.split(",");
  const limit = flag("limit") ? Number(flag("limit")) : undefined;
  const selected = cases.filter((c) => !only || only.includes(c.caseId)).slice(0, limit);

  if (stage === "retrieval") {
    await warmUpReranker();
    const runs = await runRetrieval(selected);
    const gates = checkGates(loadGates().retrieval, retrievalValues(runs));
    const summary = `${retrievalSummary(runs)}\n\n${gateTable(gates)}`;
    if (gates.some((g) => !g.pass)) process.exitCode = 1;
    const dir = writeResults("retrieval", {
      "raw-runs.json": JSON.stringify(runs, null, 2),
      "results.csv": retrievalCsv(runs),
      "summary.md": summary,
    });
    console.log(summary);
    console.log(`\nSaved to ${dir}`);
    return;
  }
  if (stage === "answer") {
    const repeat = Number(flag("repeat") ?? 1);
    await warmUpReranker();
    const runs = await runAnswers(selected, resumes, repeat);
    const gates = checkGates(loadGates().answer, answerValues(runs));
    const summary = `${answerSummary(runs, repeat)}\n\n${gateTable(gates)}`;
    if (gates.some((g) => !g.pass)) process.exitCode = 1;
    const dir = writeResults("answer", {
      "raw-runs.json": JSON.stringify(runs, null, 2),
      "summary.md": summary,
    });
    console.log(summary);
    console.log(`\nSaved to ${dir}`);
    return;
  }
  if (stage === "judge-check") {
    const runs = await runJudgeCheck(createOpenAiJudge());
    const gates = checkGates({ judge_check_agreement: loadGates().judge.judge_check_agreement }, judgeCheckValues(runs));
    const summary = `${judgeCheckSummary(runs, JUDGE_MODEL)}\n\n${gateTable(gates)}`;
    if (gates.some((g) => !g.pass)) process.exitCode = 1;
    const dir = writeResults("judge-check", { "raw-runs.json": JSON.stringify(runs, null, 2), "summary.md": summary });
    console.log(summary);
    console.log(`\nSaved to ${dir}`);
    return;
  }
  if (stage === "judge") {
    const from = flag("from");
    if (!from) throw new Error("--stage judge needs --from <results folder of an answer run>.");
    const judged = await judgeRuns(loadAnswerRuns(from), createOpenAiJudge());
    const { claim_support_rate, runs_all_supported } = loadGates().judge;
    const gates = checkGates({ claim_support_rate, runs_all_supported }, judgeValues(judged));
    const summary = `${judgeSummary(judged, JUDGE_MODEL)}\n\n${gateTable(gates)}`;
    if (gates.some((g) => !g.pass)) process.exitCode = 1;
    const dir = writeResults("judge", { "judged-runs.json": JSON.stringify(judged, null, 2), "summary.md": summary });
    console.log(summary);
    console.log(`\nSaved to ${dir}`);
    return;
  }
  throw new Error(`Unknown stage "${stage}". Available: retrieval, answer, judge-check, judge`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
