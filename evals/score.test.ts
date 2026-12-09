import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { CandidateMatch, ChunkMatch } from "../indexer/vectorstore";
import { scoreRetrieval } from "./score";
import type { EvalCase } from "./types";

const chunk = (text: string, finalRank = 1): ChunkMatch => ({
  chunkIndex: 0, section: "skills", companyName: null, designation: null, projectName: null,
  finalRank, finalScore: 1, rerankRank: 1, rerankScore: 0, rrfRank: 1, rrfScore: 1,
  cosineRank: 2, cosine: 0.5, bm25Rank: null, bm25: null, text,
});
const candidate = (resumeId: string, text: string): CandidateMatch => ({
  resumeId, fileName: `${resumeId}.pdf`, score: 1, chunks: [chunk(text)],
});

const testCase: EvalCase = {
  caseId: "T1", family: "skill", query: "python", relevant: ["a"],
  evidence: [{ resumeId: "a", text: "Languages: Python" }],
  answer: {}, smeStatus: "draft_unreviewed",
};

/** The point of these tests: the scorer must be able to say "bad". */
describe("scoreRetrieval", () => {
  it("gives full marks when the right resume is first and shows its proof", () => {
    const run = scoreRetrieval(testCase, "natural", "python", [
      candidate("a", "Languages: Python"), candidate("b", "Java"),
    ]);
    assert.deepEqual([run.hitAt1, run.recallAt3, run.mrr, run.evidenceRecall], [1, 1, 1, 1]);
  });

  it("flags the right resume in second place", () => {
    const run = scoreRetrieval(testCase, "natural", "python", [
      candidate("b", "Java"), candidate("a", "Languages: Python"),
    ]);
    assert.equal(run.hitAt1, 0);
    assert.equal(run.mrr, 0.5);
    assert.equal(run.firstRank, 2);
  });

  it("flags the right resume missing entirely", () => {
    const run = scoreRetrieval(testCase, "natural", "python", [candidate("b", "Java")]);
    assert.deepEqual([run.hitAt1, run.recallAt3, run.mrr, run.evidenceRecall], [0, 0, 0, 0]);
    assert.equal(run.firstRank, null);
  });

  it("flags the right resume returned without the text that proves it", () => {
    const run = scoreRetrieval(testCase, "natural", "python", [candidate("a", "EDUCATION B.Sc.")]);
    assert.equal(run.hitAt1, 1);
    assert.equal(run.evidenceRecall, 0);
  });

  it("leaves scores that don't apply as NaN, not as passes", () => {
    const run = scoreRetrieval(testCase, "byResume", "python", [candidate("a", "Languages: Python")], {
      ranking: false, evidence: true,
    });
    assert.ok(Number.isNaN(run.hitAt1) && Number.isNaN(run.mrr));
    assert.equal(run.evidenceRecall, 1);
  });
});
