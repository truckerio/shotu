import assert from "node:assert/strict";
import { test } from "node:test";
import { quotationActuals } from "./quotation-actuals.js";

const part = (id, quantity, unitPrice = "40") => ({
  id, type: "part", source: { id: "hose" }, description: "Brake hose",
  unit: "ea", quantity, unitPrice,
});
const quoteLabor = {
  id: "labor", type: "labor", source: { id: "brakes" }, description: "Brake service",
  unit: "hr", quantity: "1", unitPrice: "100",
};
const usage = (id, catalog_part_id, effective_quantity, price = {}) => ({
  id, catalog_part_id, effective_quantity, uom_code: "ea", status: "installed_pending_approval", ...price,
});
const workorder = (lines, form = {}, status = "mechanic_done") => ({
  status,
  form_data: {
    customerQuote: { version: 1, revisionId: "quote", snapshot: { lines, totals: { currency: "USD" } } },
    ...form,
  },
});

test("a revised Estimate prices changed recorded quantities at the frozen quoted rates", () => {
  const original = workorder([part("part-1", "2"), quoteLabor], {
    laborHours: "1", laborProduct: { productId: "brakes", uomCode: "hr" },
  });
  const changed = workorder([part("part-1", "2"), quoteLabor], {
    laborHours: "1.25", laborProduct: { productId: "brakes", uomCode: "hr" },
  });
  const before = quotationActuals(original, [], [usage("part-usage", "hose", "2.000")]);
  const after = quotationActuals(changed, [], [usage("part-usage", "hose", "3.000")]);
  assert.equal(after.parts[0].quoteLineId, "part-1");
  assert.equal(after.parts[0].quantity, "3");
  assert.equal(after.parts[0].totalPrice, "120.0000");
  assert.equal(after.labor.hours, "1.25");
  assert.equal(after.labor.totalPrice, "125.0000");
  assert.notEqual(after.pricingFingerprint, before.pricingFingerprint);
});

test("paid labor added to a parts-only quote requires an exact selected-price snapshot", () => {
  const source = workorder([part("part-1", "2")], {
    laborHours: "1.5", laborProduct: { productId: "brakes", uomCode: "hr" },
  });
  const aggregate = [usage("part-usage", "hose", "2")];
  assert.throws(() => quotationActuals(source, [], aggregate), {
    code: "CUSTOMER_DOCUMENT_SELLING_PRICE_REQUIRED",
  });
  const price = {
    id: "labor-price", labor_product_id: "brakes", hours: "1.50", uom_code: "hr",
    selection: "selling_price", unit_price: "90", total_price: "135.0000", currency: "USD",
  };
  assert.equal(quotationActuals(source, [], aggregate, price).labor.totalPrice, "135.0000");
  assert.throws(() => quotationActuals(source, [], aggregate, { ...price, hours: "1.25" }), {
    code: "CUSTOMER_DOCUMENT_SELLING_PRICE_REQUIRED",
  });
});

test("a newly installed part appears only at its exact selected-price snapshot", () => {
  const source = workorder([part("part-1", "2")]);
  const quotedPart = usage("part-usage", "hose", "2");
  const addedPart = usage("extra", "clamp", "1");
  assert.throws(() => quotationActuals(source, [], [quotedPart, addedPart]), {
    code: "CUSTOMER_DOCUMENT_SELLING_PRICE_REQUIRED",
  });
  const pricedPart = {
    ...addedPart, price_snapshot_id: "clamp-price", price_quantity: "1.000",
    selection: "selling_price", unit_price: "3.75", total_price: "3.7500", currency: "USD",
  };
  const result = quotationActuals(source, [], [quotedPart, pricedPart]);
  assert.equal(result.parts.length, 2);
  assert.equal(result.parts[1].catalogPartId, "clamp");
  assert.equal(result.parts[1].priceSnapshotId, "clamp-price");
  assert.equal(result.parts[1].totalPrice, "3.7500");
});

test("duplicate quoted rates keep their original allocation and reject ambiguous changes", () => {
  const source = workorder([part("part-1", "2"), part("part-2", "1", "50")]);
  const exact = quotationActuals(source, [], [usage("part-usage", "hose", "3")]);
  assert.deepEqual(exact.parts.map((row) => row.totalPrice), ["80.0000", "50.0000"]);
  assert.throws(() => quotationActuals(source, [], [usage("part-usage", "hose", "4")]), {
    code: "CUSTOMER_DOCUMENT_SELLING_PRICE_REQUIRED",
  });
});

test("unallocated active work is incomplete while a completed scope may remove quoted parts", () => {
  const lines = [part("part-1", "2"), quoteLabor];
  const form = { laborHours: "1", laborProduct: { productId: "brakes", uomCode: "hr" } };
  assert.throws(() => quotationActuals(workorder(lines, form, "in_progress"), [], []), {
    code: "CUSTOMER_DOCUMENT_SELLING_PRICE_REQUIRED",
  });
  assert.deepEqual(quotationActuals(workorder(lines, form), [], []).parts, []);
});

test("quote no-stock evidence matches current form rows and new no-stock items require a selected price", () => {
  const source = workorder([part("part-1", "2")], {
    parts: [
      { noStockLineId: "quoted-line", trackingMode: "no_stock", catalogPartId: "hose", qty: "2", uomCode: "ea" },
      { noStockLineId: "new-line", trackingMode: "no_stock", catalogPartId: "fee", qty: "1", uomCode: "ea" },
    ],
  });
  assert.throws(() => quotationActuals(source, [], []), {
    code: "CUSTOMER_DOCUMENT_SELLING_PRICE_REQUIRED",
  });
  const snapshot = {
    id: "new-line", catalog_part_id: "fee", uom_code: "ea", price_snapshot_id: "fee-price",
    quantity: "1", price_quantity: "1.000", sourceKind: "no_stock_line",
    selection: "selling_price", unit_price: "2", total_price: "2.0000", currency: "USD",
  };
  const actual = quotationActuals(source, [], [], null, [snapshot]);
  assert.equal(actual.parts[1].priceSnapshotId, "fee-price");
  assert.equal(actual.parts[1].totalPrice, "2.0000");
});

test("hourly lines from the same catalog item retain the quote rates and identities after quantities change", () => {
  const hourLine = (id, quantity, unitPrice) => ({
    id, type: "labor", source: { kind: "inventory_part", id: "hourly" }, description: id,
    unit: "hr", quantity, unitPrice,
  });
  const hourRow = (quoteLineId, qty) => ({
    quoteLineId, qty, noStockLineId: `persisted-${quoteLineId}`, catalogPartId: "hourly", uomCode: "hr",
  });
  const source = workorder([hourLine("diagnosis", "1", "90"), part("replacement", "1"), hourLine("installation", "2", "110"), quoteLabor], {
    parts: [hourRow("installation", "2"), hourRow("diagnosis", "1.25")],
    laborHours: "1", laborProduct: { productId: "brakes", uomCode: "hr" },
  });
  const actual = quotationActuals(source, [], [usage("replacement-usage", "hose", "1")]);
  assert.deepEqual(actual.parts.map((line) => [line.quoteLineId, line.lineType || "part", line.totalPrice]), [
    ["diagnosis", "labor", "112.5000"],
    ["replacement", "part", "40.0000"],
    ["installation", "labor", "220.0000"],
  ]);
  assert.equal(actual.labor.totalPrice, "100.0000");

  source.form_data.parts = [{ ...hourRow("diagnosis", "1.25"), noStockLineId: undefined, trackingMode: "no_stock" }];
  assert.deepEqual(quotationActuals(source, [], [usage("replacement-usage", "hose", "1")]).parts.map((line) => line.quoteLineId), ["replacement"]);

  source.form_data.parts = [{ ...hourRow("diagnosis", "1.25"), quoteLineId: "another-row" }];
  assert.throws(() => quotationActuals(source, [], [usage("replacement-usage", "hose", "1")]), {
    code: "CUSTOMER_DOCUMENT_SELLING_PRICE_REQUIRED",
  });
});

test("flat no-stock catalog labor retains its frozen quote line and price in actuals", () => {
  const flatLabor = {
    id: "inspection", type: "labor", source: { kind: "inventory_part", id: "flat-service" },
    description: "Annual inspection", unit: "ea", quantity: "1", unitPrice: "175.0000",
  };
  const source = workorder([flatLabor], {
    parts: [{
      quoteLineId: "inspection", noStockLineId: "persisted-inspection", trackingMode: "no_stock",
      catalogPartId: "flat-service", uomCode: "ea", qty: "1",
    }],
  });
  const actual = quotationActuals(source, [], []);
  assert.deepEqual(actual.parts.map((line) => [line.quoteLineId, line.lineType, line.unit, line.totalPrice]), [
    ["inspection", "labor", "ea", "175.0000"],
  ]);
});
