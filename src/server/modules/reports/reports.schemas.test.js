import test from "node:test";
import assert from "node:assert/strict";
import { reportAskInputSchema, reportDefinitionSchema } from "./reports.schemas.js";

const companyId = "10000000-0000-4000-8000-000000000001";
const legacyCompanyId = "00000000-0000-0000-0000-000000000001";
const locationId = "20000000-0000-4000-8000-000000000001";
const base = { version: 1, companyId, locationIds: [locationId], period: { from: "2026-01-01", to: "2026-01-31", dateBasis: "received_at" }, timezone: "America/Los_Angeles", filters: {}, page: 1, pageSize: 50 };

test("normalizes a bounded receipt report definition", () => {
  const parsed = reportDefinitionSchema.parse({ ...base, locationIds: [locationId, locationId], kind: "received_purchase_lines" });
  assert.deepEqual(parsed.locationIds, [locationId]);
  assert.equal(parsed.sort, "newest");
});

test("requires one currency and threshold for expensive recorded unit costs", () => {
  assert.equal(reportDefinitionSchema.safeParse({ ...base, kind: "expensive_received_purchases" }).success, false);
  const valid = reportDefinitionSchema.parse({ ...base, kind: "expensive_received_purchases", filters: { minUnitPrice: "125.50", currency: "usd" } });
  assert.equal(valid.filters.currency, "USD");
});

test("rejects unknown fields, invalid timezone, and unsupported currency", () => {
  assert.equal(reportDefinitionSchema.safeParse({ ...base, kind: "received_purchase_lines", imaginary: true }).success, false);
  assert.equal(reportDefinitionSchema.safeParse({ ...base, kind: "received_purchase_lines", timezone: "Moon/Base" }).success, false);
  assert.equal(reportDefinitionSchema.safeParse({ ...base, kind: "received_purchase_lines", filters: { currency: "ZZZ" } }).success, false);
});

test("accepts the database's historical company identifier across report and Ask definitions only", () => {
  const definitions = [
    { kind: "received_purchase_lines" },
    { kind: "received_purchase_trend" },
    { kind: "expensive_received_purchases", filters: { minUnitPrice: "125.50", currency: "USD" } },
    { kind: "part_price_history", filters: { catalogPartId: "90000000-0000-4000-8000-000000000001" } },
  ];
  for (const definition of definitions) {
    const legacyDefinition = { ...base, ...definition, companyId: legacyCompanyId };
    const parsed = reportDefinitionSchema.parse(legacyDefinition);
    assert.equal(parsed.companyId, legacyCompanyId, definition.kind);
    assert.equal(reportAskInputSchema.parse({ question: "Show report", definition: legacyDefinition }).definition.companyId, legacyCompanyId, `${definition.kind} Ask`);
  }
});

test("keeps location and entity identifiers on strict UUID validation for historical-company reports", () => {
  const legacyDefinition = { ...base, companyId: legacyCompanyId, kind: "received_purchase_lines" };
  assert.equal(reportDefinitionSchema.safeParse({ ...legacyDefinition, locationIds: ["not-a-uuid"] }).success, false);
  assert.equal(reportDefinitionSchema.safeParse({ ...legacyDefinition, filters: { supplierId: "not-a-uuid" } }).success, false);
  assert.equal(reportDefinitionSchema.safeParse({ ...legacyDefinition, companyId: "not-a-uuid" }).success, false);
});
