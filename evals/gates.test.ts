import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { checkGates } from "./gates";

describe("checkGates", () => {
  it("passes at or above the minimum and fails below it", () => {
    const results = checkGates({ a: 0.9, b: 0.9 }, { a: 0.9, b: 0.89 });
    assert.deepEqual(results.map((r) => r.pass), [true, false]);
  });

  it("fails a metric that could not be measured", () => {
    assert.equal(checkGates({ a: 0.5 }, { a: NaN })[0].pass, false);
    assert.equal(checkGates({ a: 0.5 }, {})[0].pass, false);
  });
});
