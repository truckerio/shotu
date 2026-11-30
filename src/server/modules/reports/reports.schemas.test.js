import test from "node:test";
import assert from "node:assert/strict";
import { reportDefinitionSchema } from "./reports.schemas.js";

const companyId = "10000000-0000-4000-8000-000000000001";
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
