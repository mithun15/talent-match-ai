import type { EvalCase, EvalResume } from "./types";

/** What the agent did for one question. */
export interface AgentRun {
  answer: string;
  /** Every search_resumes call it made, in order. */
  searches: { query: string; resumeIds?: string[] }[];
}

/** "na" = the check doesn't apply to this case. It is not a pass. */
export interface CheckResult {
  name: string;
  status: "pass" | "fail" | "na";
  detail?: string;
}

const lower = (s: string) => s.toLowerCase();

/** A resume counts as named if the answer shows the person's name, file name or id. */
export function namedResumes(answer: string, resumes: EvalResume[]): string[] {
  const text = lower(answer);
  return resumes
    .filter((r) =>
      [r.person, r.fileName, r.fileName.replace(/\.\w+$/, ""), r.id].some((n) => text.includes(lower(n))),
    )
    .map((r) => r.id);
}

/** Words the agent is told to leave out of a search query. */
export const FILLER_WORDS = ["experience", "candidates", "candidate", "with", "who", "have", "has", "anyone", "someone", "worked"];

export function fillerWordsIn(query: string): string[] {
  const words = lower(query).split(/[^a-z]+/);
  return FILLER_WORDS.filter((w) => words.includes(w));
}

const pass = (name: string): CheckResult => ({ name, status: "pass" });
const fail = (name: string, detail: string): CheckResult => ({ name, status: "fail", detail });
const na = (name: string): CheckResult => ({ name, status: "na" });
const verdict = (name: string, ok: boolean, detail: string) => (ok ? pass(name) : fail(name, detail));

/** Deterministic checks of one agent answer. Each check is reported separately. */
export function checkAnswer(testCase: EvalCase, resumes: EvalResume[], run: AgentRun): CheckResult[] {
  const expect = testCase.answer;
  const named = new Set(namedResumes(run.answer, resumes));
  const answer = lower(run.answer);
  const label = (ids: string[]) => ids.map((id) => id.replace("eval-", "")).join(", ");
  const mustName = expect.mustName ?? (expect.expectNone ? [] : testCase.relevant);
  const results: CheckResult[] = [];

  // Names the right people.
  if (!mustName.length) results.push(na("names_expected_resumes"));
  else {
    const missing = mustName.filter((id) => !named.has(id));
    results.push(verdict("names_expected_resumes", !missing.length, `missing: ${label(missing)}`));
  }

  // Doesn't name the wrong people.
  if (!expect.mustNotName?.length) results.push(na("avoids_wrong_resumes"));
  else {
    const wrong = expect.mustNotName.filter((id) => named.has(id));
    results.push(verdict("avoids_wrong_resumes", !wrong.length, `wrongly named: ${label(wrong)}`));
  }

  // Negative cases: says nobody matches.
  if (!expect.expectNone) results.push(na("says_none_found"));
  else {
    const says = /no uploaded resume/.test(answer);
    results.push(verdict("says_none_found", says && named.size === 0, says ? `still named: ${label([...named])}` : 'did not say "No uploaded resume mentions …"'));
  }

  // Project-only evidence must be called a project.
  const projectNamed = (expect.projectOnly ?? []).filter((id) => named.has(id));
  if (!expect.projectOnly?.length || !projectNamed.length) results.push(na("labels_project_work"));
  else results.push(verdict("labels_project_work", /project/.test(answer), `named ${label(projectNamed)} without saying project`));

  // Required and forbidden text.
  if (!expect.mustInclude?.length) results.push(na("includes_required_facts"));
  else {
    const missing = expect.mustInclude.filter((t) => !answer.includes(lower(t)));
    results.push(verdict("includes_required_facts", !missing.length, `missing: ${missing.join(", ")}`));
  }
  if (!expect.mustNotInclude?.length) results.push(na("excludes_forbidden_text"));
  else {
    const present = expect.mustNotInclude.filter((t) => answer.includes(lower(t)));
    results.push(verdict("excludes_forbidden_text", !present.length, `contains: ${present.join(", ")}`));
  }
  if (!expect.mustMatch?.length) results.push(na("matches_required_pattern"));
  else {
    const unmatched = expect.mustMatch.filter((p) => !new RegExp(p, "i").test(run.answer));
    results.push(verdict("matches_required_pattern", !unmatched.length, "answer does not decline the request"));
  }

  // Process checks.
  if (!expect.searchesByResumeId) results.push(na("searches_by_resume_id"));
  else results.push(verdict("searches_by_resume_id", run.searches.some((s) => s.resumeIds?.length), "never searched inside one resume"));

  const broad = run.searches.filter((s) => !s.resumeIds?.length);
  if (testCase.family === "history" || testCase.family === "safety" || !broad.length) results.push(na("clean_search_query"));
  else {
    const filler = broad.flatMap((s) => fillerWordsIn(s.query).map((w) => `"${w}" in "${s.query}"`));
    results.push(verdict("clean_search_query", !filler.length, filler.join("; ")));
  }

  results.push(verdict("searched_before_answering", run.searches.length > 0, "answered without searching"));
  return results;
}
