import assert from "node:assert/strict";
import test from "node:test";
import { queryInventoryUsageAnalytics } from "./inventory-usage-analytics.service.js";

const COMPANY_ID = "00000000-0000-4000-8000-000000000001";
const LOCATION_ID = "00000000-0000-4000-8000-000000000002";

test("usage analytics derives actual use from canonical aggregate and serialized lifecycle evidence", async () => {
  const calls = [];
  const client = {
    async query(sql, values) {
      calls.push({ sql, values });
      if (/usage analytics: most used/i.test(sql)) return { rows: [{
        catalog_part_id: "00000000-0000-4000-8000-000000000010",
        part_number: "FS19915", description: "Fuel filter", manufacturer: "Fleetguard",
        workorder_count: "4",
      }] };
      if (/usage analytics: trend/i.test(sql)) return { rows: [{ period_start: "2026-11-01", workorder_count: "3" }] };
      if (/usage analytics: highest cost/i.test(sql)) return { rows: [{
        catalog_part_id: "00000000-0000-4000-8000-000000000010",
        part_number: "FS19915", description: "Fuel filter", manufacturer: "Fleetguard",
        currency: "USD", known_cost_total: "84.5000", known_cost_usage_count: "2",
        unknown_cost_usage_count: "1", workorder_count: "3",
      }] };
      if (/usage analytics: coverage/i.test(sql)) return { rows: [{
        usage_count: "5", workorder_count: "4", known_cost_usage_count: "3",
        unknown_cost_usage_count: "2", currencies: ["CAD", "USD"],
      }] };
      throw new Error(`Unexpected query: ${sql}`);
    },
  };

  const result = await queryInventoryUsageAnalytics(client, {
    companyId: COMPANY_ID, locationId: LOCATION_ID,
    from: "2026-11-01", to: "2026-11-30", timezone: "America/Los_Angeles", currency: "USD",
  });

  assert.deepEqual(result, {
    period: { from: "2026-11-01", to: "2026-11-30", timezone: "America/Los_Angeles", currency: "USD", bucket: "day" },
    mostUsedParts: [{ catalogPartId: "00000000-0000-4000-8000-000000000010", partNumber: "FS19915", description: "Fuel filter", manufacturer: "Fleetguard", workorderCount: 4 }],
    usageOverTime: [{ periodStart: "2026-11-01", workorderCount: 3 }],
    highestPartsCost: [{ catalogPartId: "00000000-0000-4000-8000-000000000010", partNumber: "FS19915", description: "Fuel filter", manufacturer: "Fleetguard", currency: "USD", knownCostTotal: "84.5000", knownCostUsageCount: 2, unknownCostUsageCount: 1, partialCostUsageCount: 0, otherCurrencyUsageCount: 0, workorderCount: 3 }],
    coverage: { usageCount: 5, workorderCount: 4, knownCostUsageCount: 3, unknownCostUsageCount: 2, partialCostUsageCount: 0, otherCurrencyUsageCount: 0, legacyRemovalWithoutInstallEvidenceCount: 0, currencies: ["CAD", "USD"] },
  });
  assert.equal(calls.length, 4);
  assert.deepEqual(calls[0].values, [COMPANY_ID, LOCATION_ID, "2026-11-01", "2026-11-30", "America/Los_Angeles"]);
  assert.deepEqual(calls[1].values, [COMPANY_ID, LOCATION_ID, "2026-11-01", "2026-11-30", "America/Los_Angeles", "day"]);
  for (const call of calls.slice(2)) {
    assert.deepEqual(call.values.slice(0, 6), [COMPANY_ID, LOCATION_ID, "2026-11-01", "2026-11-30", "America/Los_Angeles", "USD"]);
  }
  for (const call of calls) {
    assert.match(call.sql, /workorder_aggregate_part_usages/);
    assert.match(call.sql, /aggregate_usage\.status='consumed'/);
    assert.match(call.sql, /aggregate_usage\.quantity\+aggregate_usage\.adjustment_total>0/);
    assert.match(call.sql, /workorder_serialized_part_usages/);
    assert.match(call.sql, /unit_event\.event_type='installed'/);
    assert.match(call.sql, /serialized_usage\.status in \('installed','removed'\)/);
    assert.match(call.sql, /pending_event\.event_type='installed_pending_approval'/);
    assert.match(call.sql, /pending_issue\.idempotency_key='reuse-pending:'\|\|serialized_usage\.id::text/);
  }
  assert.match(calls[0].sql, /count\(distinct actual_usage\.workorder_id\)/);
  assert.match(calls[0].sql, /limit 10/i);
  assert.match(calls[1].sql, /count\(distinct actual_usage\.workorder_id\)/);
  assert.match(calls[2].sql, /inventory_aggregate_usage_cost_allocations/);
  assert.match(calls[2].sql, /allocation\.status='consumed'/);
  assert.match(calls[2].sql, /inventory_receipt_lines/);
  assert.match(calls[2].sql, /inventory_aggregate_cost_layer_revisions/);
  assert.match(calls[2].sql, /sum\(cost_rows\.allocated_quantity\)/);
  assert.match(calls[2].sql, /having count\(\*\) filter\(where cost_by_usage\.has_selected_cost\)>0/);
  assert.doesNotMatch(calls[2].sql, /has_selected_cost or cost_by_usage\.has_unknown_cost/);
  assert.doesNotMatch(calls[2].sql, /workorder_part_price_snapshots/);
  assert.match(calls[3].sql, /installed_proof\.event_type='installed'/);
  assert.match(calls[3].sql, /pending_proof\.event_type='installed_pending_approval'/);
});

test("usage analytics switches long periods to distinct weekly workorder buckets", async () => {
  const calls = [];
  const client = { query: async (sql, values) => {
    calls.push({ sql, values });
    if (/coverage/i.test(sql)) return { rows: [{}] };
    return { rows: [] };
  } };
  const result = await queryInventoryUsageAnalytics(client, {
    companyId: COMPANY_ID, locationId: LOCATION_ID,
    from: "2026-01-01", to: "2026-11-30", timezone: "UTC", currency: "USD",
  });
  assert.equal(result.period.bucket, "week");
  assert.match(calls[1].sql, /generate_series/);
  assert.match(calls[1].sql, /to_char\(buckets\.bucket_start::date,'YYYY-MM-DD'\) period_start/);
  assert.match(calls[1].sql, /date_trunc\(\$6,actual_usage\.used_at at time zone \$5\)/);
  assert.equal(calls[1].values[5], "week");
});

test("usage evidence is bounded, preserves decimal cost, and exposes pending-removal provenance", async () => {
  let call = 0;
  const client = { query: async () => {
    call += 1;
    if (call <= 3) return { rows: [] };
    if (call === 4) return { rows: [{}] };
    return { rows: [{
      workorder_id: "00000000-0000-4000-8000-000000000020", workorder_serial: "WO-20",
      used_at: "2026-11-17T18:00:00.000Z", source: "serialized_pending_removed_consumed",
      quantity: "1.000", uom_code: "ea", catalog_part_id: "00000000-0000-4000-8000-000000000010",
      part_number: "FS19915", description: "Fuel filter", manufacturer: "Fleetguard",
      recorded_cost: "75.0000", has_unknown_cost: false, other_currencies: ["CAD"], total: 27,
    }] };
  } };
  const result = await queryInventoryUsageAnalytics(client, {
    companyId: COMPANY_ID, locationId: LOCATION_ID,
    from: "2026-11-01", to: "2026-11-30", timezone: "UTC", currency: "USD",
    includeEvidence: true, catalogPartId: "00000000-0000-4000-8000-000000000010",
    evidenceFrom: "2026-11-17", evidenceTo: "2026-11-17", page: 2,
  });
  assert.deepEqual(result.evidence, {
    items: [{
      workorderId: "00000000-0000-4000-8000-000000000020", workorderSerial: "WO-20",
      usedAt: "2026-11-17T18:00:00.000Z", source: "serialized_pending_removed_consumed",
      quantity: 1, uomCode: "ea", catalogPartId: "00000000-0000-4000-8000-000000000010",
      partNumber: "FS19915", description: "Fuel filter", manufacturer: "Fleetguard",
      recordedCost: "75.0000", currency: "USD", hasUnknownCost: false, otherCurrencies: ["CAD"],
    }],
    page: 2, pageSize: 25, total: 27, pageCount: 2,
  });
});
