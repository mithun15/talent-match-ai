import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  evidenceRecall,
  firstRelevantRank,
  hitAt1,
  mean,
  recallAtK,
  reciprocalRank,
} from "./metrics";

describe("retrieval metrics", () => {
  const ranked = ["a", "b", "c", "d"];

  it("hit@1 is 1 only when the top result is relevant", () => {
    assert.equal(hitAt1(ranked, ["a"]), 1);
    assert.equal(hitAt1(ranked, ["b"]), 0);
    assert.equal(hitAt1([], ["a"]), 0);
  });

  it("recall@k is the share of relevant resumes inside the top k", () => {
    assert.equal(recallAtK(ranked, ["a", "d"], 3), 0.5);
    assert.equal(recallAtK(ranked, ["a", "d"], 4), 1);
    assert.equal(recallAtK(ranked, ["z"], 4), 0);
  });

  it("reciprocal rank is 1, 0.5, 0.33 … and 0 when missing", () => {
    assert.equal(reciprocalRank(ranked, ["a"]), 1);
    assert.equal(reciprocalRank(ranked, ["b"]), 0.5);
    assert.ok(Math.abs(reciprocalRank(ranked, ["c", "d"]) - 1 / 3) < 1e-9);
    assert.equal(reciprocalRank(ranked, ["z"]), 0);
  });

  it("uses the best-placed relevant resume when several are relevant", () => {
    assert.equal(firstRelevantRank(ranked, ["d", "b"]), 2);
  });

  it("evidence recall needs the proof text in a chunk of the right resume", () => {
    const chunks = new Map([
      ["a", ["Built a Power BI\ndashboard for hotels"]],
      ["b", ["Python and SQL"]],
    ]);
    // Line wraps and case don't matter.
    assert.equal(evidenceRecall([{ resumeId: "a", text: "power bi dashboard" }], chunks), 1);
    // The text exists, but in another resume's chunk: doesn't count.
    assert.equal(evidenceRecall([{ resumeId: "a", text: "Python and SQL" }], chunks), 0);
    assert.equal(
      evidenceRecall(
        [
          { resumeId: "a", text: "Power BI" },
          { resumeId: "b", text: "Rust" },
        ],
        chunks,
      ),
      0.5,
    );
  });

  it("any one of several accepted proof texts is enough", () => {
    const chunks = new Map([["a", ["SKILLS Languages: C++, C#"]]]);
    const evidence = [{ resumeId: "a", text: ["built services in C#", "Languages: C++, C#"] }];
    assert.equal(evidenceRecall(evidence, chunks), 1);
    assert.equal(evidenceRecall([{ resumeId: "a", text: ["built services in Rust"] }], chunks), 0);
  });

  it("mean of nothing is NaN, not 0", () => {
    assert.ok(Number.isNaN(mean([])));
    assert.equal(mean([1, 0]), 0.5);
  });
});
