import test from "node:test";
import assert from "node:assert/strict";
import { runReport } from "./reports.service.js";
import { reportCsv } from "../../print/report-export.service.js";

const companyId = "10000000-0000-4000-8000-000000000001";
const locationId = "20000000-0000-4000-8000-000000000001";
const definition = { version: 1, companyId, locationIds: [locationId], period: { from: "2026-01-01", to: "2026-01-31", dateBasis: "received_at" }, timezone: "America/Los_Angeles", filters: {}, page: 1, pageSize: 1, kind: "received_purchase_lines", sort: "newest" };
const scope = { actorId: "a", companyId, company: { id: companyId, name: "Shop Co" }, locationIds: [locationId], locations: [{ id: locationId, name: "Chino" }], role: "admin" };

function source(id, overrides = {}) {
  return {
    delivery_line_id: id, delivery_id: `30000000-0000-4000-8000-${id.padStart(12, "0")}`, receipt_line_id: `40000000-0000-4000-8000-${id.padStart(12, "0")}`,
    purchase_order_id: "50000000-0000-4000-8000-000000000001", purchase_line_id: "60000000-0000-4000-8000-000000000001", invoice_run_id: null,
    received_at: "2026-01-10T20:00:00.000Z", order_number: "PO-10", reference: "Dock 1", supplier_id: "70000000-0000-4000-8000-000000000001", supplier_name: "Parts Co",
    location_id: locationId, location_name: "Chino", purchaser_id: "80000000-0000-4000-8000-000000000001", purchaser_name: "Office", catalog_part_id: "90000000-0000-4000-8000-000000000001",
    part_number: "FILTER-1", manufacturer: "Fleet", description: "Filter", uom_code: "EA", currency: "USD", cost_source: "purchase_order_snapshot", unit_cost: "10.005", line_total: "50.025",
    po_currency: "USD", po_unit_price: "9.99", usable_quantity: "2", held_quantity: "1", rejected_quantity: "2", shortage_quantity: "0", reason: "inspect", ...overrides,
  };
}

function dependencies(rows, extra = {}) {
  const statements = [];
  const client = { query: async (sql) => { statements.push(sql); return { rows: [] }; } };
  return { client, statements, authorizeScope: async () => scope, readRows: async () => ({ rows, overflow: false }), readSupplierOptions: async () => [{ id: "70000000-0000-4000-8000-000000000001", name: "Parts Co" }], now: () => new Date("2026-02-01T00:00:00Z"), ...extra };
}

test("uses usable quantity and recorded receipt unit cost without counting held or rejected quantities", async () => {
  const deps = dependencies([source("1")]);
  const result = await runReport(definition, { actor: { id: "a" } }, deps);
  assert.equal(result.rows[0].receivedPurchaseValue, "20.01");
  assert.equal(result.rows[0].heldCostEvidence, "10.01");
  assert.equal(result.rows[0].rejectedCostEvidence, "20.01");
  assert.equal(result.rows[0].receiptLineTotalEvidence, "50.025");
  assert.equal(result.summaries[0].value, "20.01");
  assert.equal(result.coverage.rejectedRows, 1);
  assert.equal(result.coverage.reviewRows, 1);
  assert.equal(result.coverage.supplierCount, 1);
  assert.deepEqual(result.coverage.usableQuantityByUom, [{ uomCode: "EA", quantity: "2" }]);
  assert.match(result.coverage.notices.join(" "), /unreconciled financial treatment/);
  assert.equal(result.charts.some((chart) => chart.kind === "line"), true);
  assert.equal(result.charts.some((chart) => chart.kind === "bar"), true);
  const supplierPoint = result.charts.find((chart) => chart.id === "received-purchase-suppliers:USD").points[0];
  assert.equal(supplierPoint.key, "70000000-0000-4000-8000-000000000001");
  assert.match(result.rows[0].evidence[0].href, /adminView=inventory/);
  assert.match(result.rows[0].evidence[1].href, /inventorySection=inbound/);
  assert.match(deps.statements[0], /repeatable read read only/);
  assert.match(deps.statements[1], /statement_timeout/);
  assert.equal(deps.statements.at(-1), "commit");
});

test("part-price chart points open their exact delivery evidence", async () => {
  const partDefinition = {
    ...definition,
    kind: "part_price_history",
    sort: "oldest",
    filters: { catalogPartId: "90000000-0000-4000-8000-000000000001" },
  };
  const result = await runReport(partDefinition, { actor: { id: "a" } }, dependencies([source("1")]));
  const point = result.charts.find((chart) => chart.id === "part-price-history:USD").points[0];
  assert.equal(point.key, "1");
  assert.equal(point.href, result.rows[0].evidence.find((item) => item.type === "delivery").href);
  assert.match(point.href, /adminView=inventory/);
  assert.match(point.href, /inventorySection=inbound/);
  assert.match(point.href, /deliveryId=30000000-0000-4000-8000-000000000001/);
});

test("keeps usable quantities separate by unit and sums them exactly", async () => {
  const result = await runReport(definition, { actor: { id: "a" } }, dependencies([
    source("1", { usable_quantity: "0.1", uom_code: "EA" }),
    source("2", { usable_quantity: "0.2", uom_code: "EA" }),
    source("3", { usable_quantity: "2", uom_code: "GAL" }),
  ]));
  assert.deepEqual(result.coverage.usableQuantityByUom, [{ uomCode: "EA", quantity: "0.3" }, { uomCode: "GAL", quantity: "2" }]);
});

test("keeps missing receipt cost unknown and does not substitute PO unit price", async () => {
  const result = await runReport(definition, { actor: { id: "a" } }, dependencies([source("1", { unit_cost: null, currency: null, receipt_line_id: null })]));
  assert.equal(result.rows[0].receivedPurchaseValue, null);
  assert.equal(result.rows[0].poUnitPrice, "9.99");
  assert.equal(result.coverage.unknownCostRows, 1);
  assert.deepEqual(result.summaries, []);
});

test("paginates the response but hashes and full-export rows from the same full result", async () => {
  const rows = [source("1"), source("2", { received_at: "2026-01-11T20:00:00Z" })];
  const page = await runReport(definition, { actor: { id: "a" } }, dependencies(rows));
  const full = await runReport(definition, { actor: { id: "a" } }, dependencies(rows, { fullExport: true, now: () => new Date("2026-03-01T00:00:00Z") }));
  assert.equal(page.rows.length, 1);
  assert.equal(full.rows.length, 2);
  assert.equal(page.export.contentHash, full.export.contentHash);
  assert.notEqual(page.contentHash, full.contentHash);
});

test("charts each selected local calendar day using all matching receipt lines beyond the first page", async () => {
  const rows = [
    source("1", { received_at: "2026-01-05T17:00:00Z" }),
    source("2", { received_at: "2026-01-06T07:59:00Z" }),
    source("3", { received_at: "2026-01-06T07:59:30Z", currency: null, unit_cost: null }),
    source("4", { received_at: "2026-01-06T08:00:00Z", currency: "USD", unit_cost: null }),
    source("5", { received_at: "2026-01-06T08:00:00Z", currency: "CAD" }),
  ];
  const result = await runReport(definition, {}, dependencies(rows));
  const usd = result.charts.find((chart) => chart.id === "received-purchase-trend:USD").points;
  const cad = result.charts.find((chart) => chart.id === "received-purchase-trend:CAD").points;
  const pointData = ({ value, receiptLineCount, unknownCostRows, valueStatus }) => ({ value, receiptLineCount, unknownCostRows, valueStatus });

  assert.equal(result.rows.length, 1);
  assert.equal(usd.length, 31);
  assert.deepEqual(usd.map(({ key }) => key), Array.from({ length: 31 }, (_, i) => `2026-01-${String(i + 1).padStart(2, "0")}`));
  assert.ok(usd.every(({ grain, currency }) => grain === "day" && currency === "USD"));
  assert.deepEqual(pointData(usd[0]), { value: "0.00", receiptLineCount: 0, unknownCostRows: 0, valueStatus: "no_receipts" });
  assert.deepEqual(pointData(usd[4]), { value: "40.02", receiptLineCount: 3, unknownCostRows: 1, valueStatus: "partial" });
  assert.deepEqual(usd[4].evidenceIds.sort(), ["1", "2"]);
  assert.deepEqual(pointData(usd[5]), { value: null, receiptLineCount: 2, unknownCostRows: 1, valueStatus: "unknown" });
  assert.equal(cad.length, 31);
  assert.deepEqual(pointData(cad[5]), { value: "20.01", receiptLineCount: 2, unknownCostRows: 0, valueStatus: "known" });
  assert.deepEqual(result.summaries.map(({ currency, value }) => ({ currency, value })), [
    { currency: "CAD", value: "20.01" }, { currency: "USD", value: "40.02" },
  ]);
});

test("retains daily gaps for an entirely unpriced currency and never invents an unidentified currency", async () => {
  const unknown = { unit_cost: null, held_quantity: "0", rejected_quantity: "0" };
  const identified = await runReport(definition, {}, dependencies([source("1", unknown)]));
  const point = identified.charts.find(({ id }) => id === "received-purchase-trend:USD").points[9];
  assert.equal(point.value, null);
  assert.equal(point.valueStatus, "unknown");
  assert.equal(point.unknownCostRows, 1);
  assert.deepEqual(identified.summaries, []);

  const unidentified = await runReport(definition, {}, dependencies([source("1", { ...unknown, currency: null })]));
  assert.deepEqual(unidentified.charts, []);
  assert.equal(unidentified.coverage.unknownCostRows, 1);
});

test("preserves recorded period rows and longer-range chart buckets", async () => {
  const trendDefinition = { ...definition, kind: "received_purchase_trend" };
  const rows = [source("1"), source("2", { received_at: "2026-01-11T20:00:00Z" })];
  const daily = await runReport(trendDefinition, {}, dependencies(rows, { fullExport: true }));
  assert.deepEqual(daily.rows.map(({ key, value }) => ({ key, value })), [
    { key: "2026-01-10", value: "20.01" }, { key: "2026-01-11", value: "20.01" },
  ]);
  assert.equal(daily.charts.find(({ kind }) => kind === "line").points.length, 31);

  const weekly = await runReport({
    ...trendDefinition,
    period: { ...definition.period, to: "2026-03-01" },
  }, {}, dependencies(rows));
  assert.deepEqual(weekly.charts.find(({ kind }) => kind === "line").points.map(({ key, grain, value }) => ({ key, grain, value })), [
    { key: "2026-01-05", grain: "week", value: "40.02" },
  ]);
});

test("fails instead of silently truncating over 5000 source rows", async () => {
  const deps = dependencies([], { readRows: async () => ({ rows: [], overflow: true }) });
  await assert.rejects(runReport(definition, { actor: { id: "a" } }, deps), (error) => error.code === "REPORT_RESULT_TOO_LARGE" && error.statusCode === 422);
  assert.equal(deps.statements.at(-1), "rollback");
});

test("adds canonical local receipt displays with explicit DST offsets while preserving UTC source timestamps", async () => {
  const rows = [
    source("1", { received_at: "2026-11-30T03:30:00.000Z" }),
    source("2", { received_at: "2026-11-01T08:30:00.000Z" }),
    source("3", { received_at: "2026-11-01T09:30:00.000Z" }),
  ];
  const wideDefinition = { ...definition, period: { from: "2026-11-01", to: "2026-11-30", dateBasis: "received_at" }, pageSize: 10 };
  const result = await runReport(wideDefinition, { actor: { id: "a" } }, dependencies(rows, { now: () => new Date("2026-11-30T03:45:00.000Z") }));
  assert.equal(result.rows[0].receivedAt, "2026-11-30T03:30:00.000Z");
  assert.equal(result.rows[0].receivedLocalDate, "2026-11-29");
  assert.equal(result.rows[0].receivedDisplay, "2026-11-29 19:30:00 -08:00");
  assert.equal(result.sourceFreshness.asOfDisplay, "2026-11-29 19:45:00 -08:00");
  const repeatedHour = result.rows.filter((row) => row.receivedLocalDate === "2026-11-01").map((row) => row.receivedDisplay).sort();
  assert.deepEqual(repeatedHour, ["2026-11-01 01:30:00 -07:00", "2026-11-01 01:30:00 -08:00"]);
});

test("volatile local as-of display does not change report hashes", async () => {
  const first = await runReport(definition, { actor: { id: "a" } }, dependencies([source("1")], { now: () => new Date("2026-02-01T00:00:00Z") }));
  const second = await runReport(definition, { actor: { id: "a" } }, dependencies([source("1")], { now: () => new Date("2026-02-01T01:00:00Z") }));
  assert.notEqual(first.sourceFreshness.asOfDisplay, second.sourceFreshness.asOfDisplay);
  assert.equal(first.export.contentHash, second.export.contentHash);
  assert.equal(first.contentHash, second.contentHash);
});

test("chart previews distinguish deliveries, lines and incomplete shares across the full currency scope", async () => {
  const rows = [
    source("1"), source("2", { delivery_id: source("1").delivery_id }),
    source("3", { supplier_id: "other", supplier_name: "Other", unit_cost: null }),
    source("4", { currency: "CAD" }),
  ];
  for (const to of ["2026-01-31", "2026-03-01", "2026-11-30"]) {
    const result = await runReport({ ...definition, period: { ...definition.period, to } }, {}, dependencies(rows));
    const point = result.charts.find(chart => chart.id === "received-purchase-trend:USD").points.find(point => point.value === "40.02");
    assert.equal(point.receiptCount, 2);
    assert.equal(point.currencyReceiptLineCount, 3);
    assert.equal(point.supplierCount, 2);
    assert.equal(point.supplierName, null);
    assert.equal(point.unknownCostRows, 1);
    assert.equal(point.valueStatus, "partial");
    const suppliers = result.charts.find(chart => chart.id === "received-purchase-suppliers:USD");
    assert.equal(suppliers.shareComplete, false);
    assert.equal(result.charts.find(chart => chart.id === "received-purchase-suppliers:CAD").shareComplete, true);
    const [supplier] = suppliers.points;
    assert.equal(supplier.supplierName, "Parts Co");
    assert.equal(supplier.receiptCount, 1);
    assert.equal(supplier.receiptLineCount, 2);
    assert.equal(supplier.unknownCostRows, 0);
    assert.equal(supplier.value, "40.02");
  }
});

test("unit price previews compare only unambiguous earlier receipts with the same currency, part and unit", async () => {
  const rows = [
    source("1", { unit_cost: "90071992547409.1234" }),
    source("2", { received_at: "2026-01-12T10:00:00Z", unit_cost: "90071992547409.1233" }),
    source("3", { received_at: "2026-01-11T10:00:00Z", uom_code: "BOX" }),
    source("4", { received_at: "2026-01-11T10:00:00Z", currency: "CAD" }),
    source("5", { received_at: "2026-01-13T10:00:00Z" }),
    source("6", { received_at: "2026-01-13T10:00:00Z" }),
    source("7", { received_at: "2026-01-14T10:00:00Z" }),
  ];
  const result = await runReport({ ...definition, kind: "part_price_history", filters: { catalogPartId: rows[0].catalog_part_id } }, {}, dependencies(rows));
  const points = result.charts.find(chart => chart.currency === "USD").points;
  const point = points.find(point => point.key === "2");
  assert.equal(point.supplierName, "Parts Co");
  assert.equal(point.quantity, "2");
  assert.equal(point.uom, "EA");
  assert.equal(point.partNumber, "FILTER-1");
  assert.equal(point.previousUnitCost, "90071992547409.1234");
  assert.equal(point.unitCostChange, "-0.0001");
  for (const key of ["1", "3", "5", "6", "7"]) assert.equal(points.find(point => point.key === key).unitCostChange, null);
});

test("purchase highlights use all filtered receipts before pagination", async () => {
  const rows = [source("1"), source("2", {usable_quantity:"4",part_number:"FILTER-2",catalog_part_id:"second"})];
  const result = await runReport({...definition,pageSize:1}, {actor:{id:"a"}}, dependencies(rows));
  assert.equal(result.rows.length, 1);
  assert.ok(result.purchaseHighlights.some(item => item.name.includes("FILTER-2")));
  assert.match(JSON.stringify(result.purchaseHighlights), /Office/);
});

test("expensive items show the highest recorded unit cost for each unit across all pages",async()=>{
 const items=[source("1"),source("2",{unit_cost:"22",part_number:"PUMP"}),source("3",{unit_cost:"14",part_number:"OIL",uom_code:"gal"})];
 const result=await runReport({...definition,kind:"expensive_received_purchases",filters:{currency:"USD",minUnitPrice:"1"}},{actor:{id:"a"}},dependencies(items));
 assert.equal(result.rows.length,1);
 assert.deepEqual(result.purchaseHighlights.filter(item=>item.label.startsWith("Highest unit cost")).map(item=>item.value),["22","14"]);
});

test("price history points follow the receipt's report date across local midnight", async () => {
  const rows = [
    source("1", { received_at: "2026-01-11T07:59:59Z" }),
    source("2", { received_at: "2026-01-11T08:00:00Z" }),
  ];
  const report = await runReport({
    ...definition, kind: "part_price_history", pageSize: 10,
    filters: { catalogPartId: rows[0].catalog_part_id },
  }, {}, dependencies(rows));
  const points = report.charts.find(chart => chart.currency === "USD").points;
  assert.deepEqual(Object.fromEntries(points.map(p => [p.key, p.label])), { 1: "2026-01-10", 2: "2026-01-11" });
  for (const row of report.rows) {
    assert.equal(points.find(p => p.key === row.deliveryLineId).label, row.receivedLocalDate);
  }
  const csv = reportCsv(report);
  assert.match(csv, /"2026-01-10 23:59:59 -08:00","2026-01-11T07:59:59\.000Z"/);
  assert.match(csv, /"2026-01-11 00:00:00 -08:00","2026-01-11T08:00:00\.000Z"/);
});
