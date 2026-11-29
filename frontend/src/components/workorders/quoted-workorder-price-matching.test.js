import assert from "node:assert/strict";
import test from "node:test";
import { quotedLaborRate, quotedPartRate, quotedPriceContext } from "./quoted-workorder-prices.js";

const hourly = { catalogPartId: "hourly", trackingMode: "no_stock", uomCode: "hr" };
const physical = { catalogPartId: "stock", trackingMode: "serialized", uomCode: "pc" };
const lines = [
  { lineId: "a", type: "labor", catalogPartId: "hourly", unit: "hr", quantity: "1.5", unitPrice: "100.0000" },
  { lineId: "b", type: "labor", catalogPartId: "hourly", unit: "hr", quantity: "2", unitPrice: "125.0000" },
  { lineId: "c", type: "part", catalogPartId: "stock", unit: "pc", quantity: "1", unitPrice: "40.0000" },
  { lineId: "d", type: "part", catalogPartId: "stock", unit: "pc", quantity: "2", unitPrice: "45.1001" },
  { lineId: "labor", type: "labor", laborProductId: "labor", unit: "hr", quantity: "1", unitPrice: "0" },
  { lineId: "inspection", type: "labor", catalogPartId: "flat-service", unit: "ea", quantity: "1", unitPrice: "175.0000" },
];
const projection = { revisionId: "estimate", currency: "USD", lines };
const quotedDetail = { workorder: { formData: { quotationVersion: 1 } }, quotedPrices: projection };
const quote = quotedPriceContext(quotedDetail);

test("stable no-stock quote line identity wins over duplicate catalog matches", () => {
  assert.deepEqual(quotedPartRate(quote, { ...hourly, quoteLineId: "b", qty: "5" }).lines, [lines[1]]);
  assert.deepEqual(quotedPartRate(quote, { ...hourly, quoteLineId: "a" }).lines, [lines[0]]);
  assert.equal(quotedPartRate(quote, { ...hourly, quoteLineId: "missing" }).status, "unavailable");
  assert.equal(quotedPartRate(quote, { ...hourly, quoteLineId: "b", catalogPartId: "another" }).status, "unavailable");
  assert.equal(quotedPartRate(quote, { ...hourly, quoteLineId: "b", uomCode: "ea" }).status, "unavailable");
  assert.equal(quotedPartRate(quote, hourly), null, "An actual hourly row added later has no quote rate");
});

test("stable quote identity shows a flat ea catalog labor rate", () => {
  const rate = quotedPartRate(quote, {
    catalogPartId: "flat-service", trackingMode: "no_stock", uomCode: "ea",
    taxCategoryCode: "ordinary_repair_labor", quoteLineId: "inspection",
  });
  assert.deepEqual(rate.lines, [lines[5]]);
});

test("physical allocations use canonical catalog and unit, keeping all distinct frozen prices", () => {
  const rate = quotedPartRate(quote, { ...physical, effectiveQuantity: "1" });
  assert.equal(rate.multiple, true);
  assert.deepEqual(rate.lines, [lines[2], lines[3]], "Both original quantities are retained without distributing them among usage rows");
  assert.equal(quotedPartRate(quote, { ...physical, uomCode: "ea" }).status, "unavailable");
  assert.equal(quotedPartRate(quote, { ...physical, catalogPartId: "replacement" }), null);
  const sameRate = quotedPartRate({ ...quote, lines: [lines[2], { ...lines[3], unitPrice: "40" }] }, physical);
  assert.equal(sameRate.multiple, false);
});

test("legacy labor can show a zero Estimate price only for its exact product and unit", () => {
  assert.deepEqual(quotedLaborRate(quote, "labor", "hr").lines, [lines[4]]);
  assert.equal(quotedLaborRate(quote, "labor", "ea").status, "unavailable");
  assert.equal(quotedLaborRate(quote, "replacement-product", "hr"), null);
});

test("ordinary Workorders and missing or malformed quoted data resolve differently", () => {
  assert.equal(quotedPriceContext({ workorder: { formData: {} } }), null);
  const missing = quotedPriceContext({ workorder: quotedDetail.workorder });
  assert.equal(quotedPartRate(missing, physical).status, "unavailable");
  const invalidCurrency = quotedPriceContext({ ...quotedDetail, quotedPrices: { ...projection, currency: "" } });
  assert.equal(quotedPartRate(invalidCurrency, physical).status, "unavailable");
  const invalidRate = { ...quote, lines: [{ ...lines[0], unitPrice: null }] };
  assert.equal(quotedPartRate(invalidRate, { ...hourly, quoteLineId: "a" }).status, "unavailable");
  const duplicateId = { ...quote, lines: [lines[0], lines[0]] };
  assert.equal(quotedPartRate(duplicateId, { ...hourly, quoteLineId: "a" }).status, "unavailable");
});
