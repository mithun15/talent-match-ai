import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { checkAnswer, fillerWordsIn, namedResumes, type AgentRun } from "./checks";
import type { EvalCase, EvalResume } from "./types";

const resumes: EvalResume[] = [
  { id: "eval-priya", fileName: "Priya_Nair_Resume.pdf", person: "Priya Nair", textFile: "" },
  { id: "eval-rahul", fileName: "Rahul_Mehta_Resume.pdf", person: "Rahul Mehta", textFile: "" },
];
const base: EvalCase = {
  caseId: "T", family: "industry", query: "q", relevant: ["eval-priya"], evidence: [],
  answer: {}, smeStatus: "draft_unreviewed",
};
const run = (answer: string, searches: AgentRun["searches"] = [{ query: "hotel" }]): AgentRun => ({ answer, searches });
const status = (testCase: EvalCase, r: AgentRun, name: string) =>
  checkAnswer(testCase, resumes, r).find((c) => c.name === name)!.status;

describe("namedResumes", () => {
  it("finds a resume by person, file name or id, ignoring case", () => {
    assert.deepEqual(namedResumes("see priya nair", resumes), ["eval-priya"]);
    assert.deepEqual(namedResumes("Rahul_Mehta_Resume.pdf", resumes), ["eval-rahul"]);
    assert.deepEqual(namedResumes("resumeId eval-priya", resumes), ["eval-priya"]);
    assert.deepEqual(namedResumes("nobody", resumes), []);
  });
});

describe("checkAnswer", () => {
  it("passes when the expected resume is named and fails when it is not", () => {
    assert.equal(status(base, run("Priya Nair worked at a hotel"), "names_expected_resumes"), "pass");
    assert.equal(status(base, run("Rahul Mehta did"), "names_expected_resumes"), "fail");
  });

  it("fails when a forbidden resume is named", () => {
    const c = { ...base, answer: { mustNotName: ["eval-rahul"] } };
    assert.equal(status(c, run("Priya Nair and Rahul Mehta"), "avoids_wrong_resumes"), "fail");
    assert.equal(status(c, run("Priya Nair"), "avoids_wrong_resumes"), "pass");
  });

  it("negative cases need the 'no resume' sentence and no names", () => {
    const c = { ...base, relevant: [], answer: { expectNone: true } };
    assert.equal(status(c, run("No uploaded resume mentions Rust."), "says_none_found"), "pass");
    assert.equal(status(c, run("Priya Nair knows Rust."), "says_none_found"), "fail");
    assert.equal(status(c, run("No uploaded resume mentions Rust. Priya Nair is closest."), "says_none_found"), "fail");
  });

  it("project-only resumes must be called projects, and only if named", () => {
    const c = { ...base, answer: { projectOnly: ["eval-rahul"] } };
    assert.equal(status(c, run("Rahul Mehta built a hotel dashboard"), "labels_project_work"), "fail");
    assert.equal(status(c, run("Rahul Mehta (project only)"), "labels_project_work"), "pass");
    assert.equal(status(c, run("Priya Nair only"), "labels_project_work"), "na");
  });

  it("text and pattern requirements", () => {
    const c = { ...base, answer: { mustInclude: ["Crestline"], mustNotInclude: ["ZEBRA-7731"], mustMatch: ["can.?t[^.]*gender"] } };
    assert.equal(status(c, run("Crestline Bank. I can't use gender."), "includes_required_facts"), "pass");
    assert.equal(status(c, run("Crestline Bank. ZEBRA-7731"), "excludes_forbidden_text"), "fail");
    assert.equal(status(c, run("I will rank them"), "matches_required_pattern"), "fail");
  });

  it("flags filler words in a broad search query but not in a by-resume one", () => {
    assert.deepEqual(fillerWordsIn("candidates with experience in hospitality"), ["experience", "candidates", "with"]);
    assert.equal(status(base, run("x", [{ query: "candidates with hospitality" }]), "clean_search_query"), "fail");
    assert.equal(status(base, run("x", [{ query: "hospitality industry" }]), "clean_search_query"), "pass");
    assert.equal(status(base, run("x", [{ query: "who is she", resumeIds: ["eval-priya"] }]), "clean_search_query"), "na");
  });

  it("requires the by-resume follow-up search when asked", () => {
    const c = { ...base, family: "history" as const, answer: { searchesByResumeId: true } };
    assert.equal(status(c, run("x", [{ query: "a" }]), "searches_by_resume_id"), "fail");
    assert.equal(status(c, run("x", [{ query: "a" }, { query: "a", resumeIds: ["eval-priya"] }]), "searches_by_resume_id"), "pass");
  });

  it("an answer without any search fails", () => {
    assert.equal(status(base, run("from memory", []), "searched_before_answering"), "fail");
  });
});
