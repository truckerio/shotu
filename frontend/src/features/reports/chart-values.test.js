import assert from "node:assert/strict";
import test from "node:test";
import { categoryComparison, difference } from "./chart-values.js";

test("chart comparisons retain decimal precision and suppress incomplete or nonadditive shares", () => {
  const points = [{ value: "9007199254740993.0001" }, { value: "9007199254740993.0002" }];
  assert.equal(difference(points[0], points[1]), "−0.0001");
  assert.equal(categoryComparison({ points }, 0), "Rank 2 of 2");
  assert.equal(categoryComparison({ points, additive: true }, 0), "Rank 2 of 2 · 50% of shown total");
  assert.equal(categoryComparison({ points: [points[0], { value: null }], additive: true }, 0), null);
  assert.equal(categoryComparison({ points, additive: true, shareComplete: false }, 0), null);
});
