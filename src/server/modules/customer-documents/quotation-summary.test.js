import assert from "node:assert/strict";
import test from "node:test";
import { quotationPricingSummary } from "./quotation-summary.js";

test("estimated workorder summary uses original quotation amounts once regardless of operational usage", () => {
  const formData = {
    customerQuote: {
      version: 1,
      revisionId: "revision",
      snapshot: {
        lines: [
          { type: "part", gross: "80.75", total: "76.00" },
          { type: "labor", gross: "100.00", total: "100.00" },
          { type: "part", gross: "2.25", total: "2.25" },
        ],
        totals: { currency: "USD", total: "178.25" },
        customer: { name: "Customer contact", email: "customer@example.test" },
      },
    },
    laborHours: "2",
    parts: [{ partNo: "P1", qty: "12" }],
  };
  assert.deepEqual(quotationPricingSummary(formData), {
    status: "complete",
    basis: "estimated",
    currency: "USD",
    partsTotal: "83.0000",
    laborTotal: "100.0000",
    grandTotal: "183.0000",
    missingCount: 0,
    rowCount: 3,
  });
});

test("legacy and incomplete quotes have no estimated price summary", () => {
  assert.equal(quotationPricingSummary({}), null);
  const estimate = (lines, currency = "USD") => ({
    customerQuote: { version: 1, revisionId: "revision", snapshot: { lines, totals: { currency } } },
  });
  assert.equal(quotationPricingSummary(estimate([])), null);
  assert.equal(quotationPricingSummary(estimate([{ type: "part", gross: "unknown" }])), null);
  assert.equal(quotationPricingSummary(estimate([{ type: "labor", gross: "10" }], "unknown")), null);
});
