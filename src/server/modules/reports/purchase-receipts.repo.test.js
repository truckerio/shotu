import test from "node:test";
import assert from "node:assert/strict";
import { readPurchaseReceiptRows } from "./purchase-receipts.repo.js";

const definition = {
  kind: "expensive_received_purchases", period: { from: "2026-01-01", to: "2026-01-31" }, timezone: "America/Los_Angeles",
  filters: { supplierId: "70000000-0000-4000-8000-000000000001", catalogPartId: "90000000-0000-4000-8000-000000000001", currency: "USD", minUnitPrice: "100" },
};
const scope = { companyId: "10000000-0000-4000-8000-000000000001", locationIds: ["20000000-0000-4000-8000-000000000001"] };

test("queries only posted purchase delivery lines and applies tenant, shop, date, currency, and threshold constraints", async () => {
  let query;
  const client = { query: async (text, values) => { query = { text, values }; return { rows: [] }; } };
  await readPurchaseReceiptRows(client, definition, scope, { maximumRows: 5000 });
  assert.match(query.text, /from inventory_purchase_delivery_lines/);
  assert.match(query.text, /delivery\.status='posted'/);
  assert.match(query.text, /purchase\.id=delivery\.order_id/);
  assert.match(query.text, /delivery_line\.purchase_line_id is not null/);
  assert.doesNotMatch(query.text, /local_inventory_receipts/);
  assert.match(query.text, /delivery\.company_id=\$1/);
  assert.match(query.text, /delivery\.location_id=any\(\$2::uuid\[\]\)/);
  assert.match(query.text, /at time zone \$5/);
  assert.match(query.text, /receipt_line\.unit_cost >= \$9::numeric/);
  assert.equal(query.values[7], "USD");
  assert.equal(query.values[8], "100");
  assert.equal(query.values[9], 5001);
  assert.equal(query.values[10], true);
});

test("detects overflow with one sentinel row and never silently truncates", async () => {
  const rows = [{ id: 1 }, { id: 2 }, { id: 3 }];
  const result = await readPurchaseReceiptRows({ query: async () => ({ rows }) }, { ...definition, kind: "received_purchase_lines", filters: {} }, scope, { maximumRows: 2 });
  assert.equal(result.overflow, true);
  assert.deepEqual(result.rows, rows.slice(0, 2));
});
