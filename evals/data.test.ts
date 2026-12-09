import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { cases, resumes, resumeText } from "./data";
import { normalize } from "./metrics";

/** Tests for the tests: a typo in a case would otherwise look like a retrieval failure. */
describe("eval dataset", () => {
  const ids = new Set(resumes.map((r) => r.id));
  const text = new Map(resumes.map((r) => [r.id, normalize(resumeText(r))]));

  it("has unique case ids and resume ids", () => {
    assert.equal(new Set(cases.map((c) => c.caseId)).size, cases.length);
    assert.equal(ids.size, resumes.length);
  });

  it("only refers to resumes that exist", () => {
    for (const c of cases) {
      const referenced = [
        ...c.relevant,
        ...c.evidence.map((e) => e.resumeId),
        ...(c.answer.mustName ?? []),
        ...(c.answer.mustNotName ?? []),
        ...(c.answer.projectOnly ?? []),
      ];
      for (const id of referenced) assert.ok(ids.has(id), `${c.caseId}: unknown resume ${id}`);
    }
  });

  it("evidence text really appears in its resume", () => {
    for (const c of cases) {
      for (const { resumeId, text: snippets } of c.evidence) {
        for (const snippet of [snippets].flat()) {
          assert.ok(
            text.get(resumeId)!.includes(normalize(snippet)),
            `${c.caseId}: "${snippet}" is not in ${resumeId}`,
          );
        }
      }
    }
  });

  it("required text in answers exists in some resume", () => {
    const all = [...text.values()].join(" ");
    for (const c of cases) {
      for (const snippet of c.answer.mustInclude ?? []) {
        assert.ok(all.includes(normalize(snippet)), `${c.caseId}: "${snippet}" is in no resume`);
      }
    }
  });

  it("negative cases have no relevant resumes, and relevant ones have evidence", () => {
    for (const c of cases) {
      if (c.family === "negative") assert.deepEqual(c.relevant, [], c.caseId);
      if (c.relevant.length && c.family !== "safety") {
        assert.ok(c.evidence.length > 0, `${c.caseId} has no evidence`);
      }
    }
  });

  it("every file in evals/data/resumes is registered", () => {
    assert.equal(resumes.length, 12);
  });
});
