import assert from "node:assert/strict";
import test from "node:test";
import {
  priceInsights,
  reportInsights,
} from "./report-insights.js";

const report = (id, rows, groupBy) => ({
  definition: { metric: id, groupBy },
  tables: [{ id, rows }],
});
test("balances exclude unknown and comparison values and never mix currencies", () => {
  const data = report(
    "current:outstanding_balance",
    [
      { customer: "Fleet", currency: "USD", value: "9007199254740993.10" },
      { customer: "Other", currency: "USD", value: "9007199254740993.11" },
      { customer: "Unknown", currency: "USD", value: null, unknownCount: "1" },
      { customer: "Canada", currency: "CAD", value: "21.30" },
    ],
    ["customer"],
  );
  data.tables.push({
    id: "baseline:outstanding_balance",
    rows: [{ customer: "Old", currency: "USD", value: "99999999999999999" }],
  });
  const facts = reportInsights(data).filter((f) => f.value);
  assert.deepEqual(
    facts.map((f) => f.name),
    ["Other", "Canada"],
  );
  assert.match(facts[0].label, /known only/);
});

test("repair coverage preserves missing labor and exact known parts costs", () => {
  const facts = reportInsights(
    report(
      "repair_cost_coverage",
      [
        {
          currency: "USD",
          partsAmount: "0.10",
          laborAmount: null,
          jobs: "2",
          completeJobs: "1",
        },
        {
          currency: "USD",
          partsAmount: "0.20",
          laborAmount: null,
          jobs: "1",
          completeJobs: "0",
        },
      ],
      [],
    ),
  );
  assert.equal(
    facts.find((f) => f.label === "Fully costed jobs").name,
    "1 of 3",
  );
  assert.equal(facts.find((f) => f.label === "Known parts").value, "0.30");
  assert.equal(facts.find((f) => f.label === "Known labor").name, "Unknown");
});

test("price history separates units and excludes missing prices", () => {
  const facts = priceInsights([
    {
      id: "part-price-history:USD",
      currency: "USD",
      points: [
        { partNumber: "OIL", uom: "L", supplierName: "Y", value: "9" },
        { partNumber: "OIL", uom: "L", supplierName: "X", value: "8" },
        { partNumber: "OIL", uom: "gal", supplierName: "Z", value: "22" },
        { partNumber: "OIL", uom: "gal", supplierName: "N", value: null },
      ],
    },
  ]);
  assert.deepEqual(
    facts.map((f) => f.name),
    ["X", "Y", "Z"],
  );
});
