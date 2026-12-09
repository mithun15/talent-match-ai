import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { finalizeVerdicts, judgeAnswer, type JudgeModel, type RawVerdict } from "./judge";

const context = "[a.pdf | a]\nLakeview Hotels Group — Revenue Analyst\nMar 2021 – Present";

describe("finalizeVerdicts", () => {
  it("keeps a supported claim whose quote really is in the resume text", () => {
    const [v] = finalizeVerdicts(["c"], [{ index: 0, supported: true, quote: "Revenue Analyst  Mar 2021", reason: "" }], context);
    assert.equal(v.supported, true);
  });

  it("turns 'supported' into unsupported when the quote is invented", () => {
    const [v] = finalizeVerdicts(["c"], [{ index: 0, supported: true, quote: "Michelin-star group", reason: "" }], context);
    assert.equal(v.supported, false);
    assert.match(v.reason, /not in the resume text/);
  });

  it("turns 'supported' into unsupported when there is no quote at all", () => {
    const [v] = finalizeVerdicts(["c"], [{ index: 0, supported: true, quote: null, reason: "" }], context);
    assert.equal(v.supported, false);
  });

  it("leaves an unsupported verdict unsupported", () => {
    const [v] = finalizeVerdicts(["c"], [{ index: 0, supported: false, quote: null, reason: "not stated" }], context);
    assert.equal(v.supported, false);
  });

  it("throws when a claim has no verdict, so it can't pass by being skipped", () => {
    assert.throws(() => finalizeVerdicts(["c1", "c2"], [{ index: 0, supported: false, quote: null, reason: "" }], context));
  });
});

describe("judgeAnswer", () => {
  const fake = (claims: string[], verdicts: RawVerdict[]): JudgeModel => ({
    extractClaims: async () => claims,
    verifyClaims: async () => verdicts,
  });
  const retrieved = [{ resumeId: "a", fileName: "a.pdf", chunks: ["Lakeview Hotels Group — Revenue Analyst"] }];

  it("an answer with no claims has nothing to judge (not a pass, not a fail)", async () => {
    const result = await judgeAnswer(fake([], []), "No uploaded resume mentions Rust.", retrieved);
    assert.deepEqual(result, { claims: [] });
  });

  it("a crashing judge makes the result unavailable", async () => {
    const broken: JudgeModel = { extractClaims: async () => { throw new Error("boom"); }, verifyClaims: async () => [] };
    const result = await judgeAnswer(broken, "x", retrieved);
    assert.match(result.error ?? "", /boom/);
  });

  it("judges each claim", async () => {
    const result = await judgeAnswer(
      fake(["works at Lakeview", "knows Rust"], [
        { index: 0, supported: true, quote: "Lakeview Hotels Group", reason: "stated" },
        { index: 1, supported: false, quote: null, reason: "not stated" },
      ]),
      "x", retrieved,
    );
    assert.deepEqual(result.claims.map((c) => c.supported), [true, false]);
  });
});
