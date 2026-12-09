import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { executeAskPlan } from "../ask/ask-analytics.service.js";
import { executeAskFillPlan } from "../ask/ask-fills.service.js";
import { permissionsForRole } from "../../auth/permissions.js";
import { closePool, getPool, query } from "../../db/pool.js";
import { getInventoryReports } from "./inventory-reports.service.js";
import { receiveDirectInventory } from "./direct-inventory-receipt.service.js";
import { authorizeWorkorderFillReportAccess, listInventoryBulkFills, readInventoryBulkFillOptions, recordInventoryBulkFill, voidInventoryBulkFill } from "./inventory-bulk-fills.service.js";

import { saveNormalizedModulePolicy } from "../../db/repositories/module-access-rules.repo.js";
import {
  reserveAggregateWorkorderUsage, markAggregateUsagesPending, consumeAggregateUsagesForApproval,
  releaseOrReverseAggregateWorkorderUsage,
} from "../../db/repositories/inventory-aggregate-workorder-usage.repo.js";

const enabled = process.env.RUN_BULK_FILL_INTEGRATION === "1";
if (enabled) {
  const url = new URL(process.env.DATABASE_URL);
  if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
      || !/^\/(?:ask_build_test|bulk_fill_test)_[a-f0-9]{32}$/.test(url.pathname)) {
    throw new Error("Bulk fill integration requires a fresh disposable loopback database.");
  }
}
after(async () => { if (enabled) await closePool(); });

test("standalone measured fills keep accounting, positions, cost and correction evidence in sync", { skip: !enabled }, async () => {
  const [companyId, otherCompanyId, locationId, otherLocationId, actorId, partId, positionId, assetId, otherAssetId] =
    Array.from({ length: 9 }, randomUUID);
  await query("insert into companies(id,slug,name) values($1::uuid,$1::uuid::text,'Fill QA'),($2::uuid,$2::uuid::text,'Other Fill QA')", [companyId, otherCompanyId]);
  await query("insert into locations(id,company_id,name) values($1,$2,'Fill yard'),($3,$2,'Other yard')", [locationId, companyId, otherLocationId]);
  await query("insert into user_profiles(id,display_name) values($1,'Fill QA')", [actorId]);
  await query(`insert into assets(id,company_id,location_id,unit_type,unit_no)
    values($1,$2,$3,'truck','FILL-001'),($4,$2,$5,'truck','FILL-002')`, [assetId, companyId, locationId, otherAssetId, otherLocationId]);
  await query(`insert into parts_catalog(id,company_id,part_number,normalized_part_number,description,uom_code,tracking_mode)
    values($1,$2,'FILL-QA','FILLQA','DEF QA','gal','measured_bulk')`, [partId, companyId]);
  await query(`insert into inventory_positions(id,company_id,location_id,code,name,kind,usage,can_store,is_pickable)
    values($1,$2,$3,'TANK','Fill tank','bin','storage',true,true)`, [positionId, companyId, locationId]);
  const context = { actor: { id: actorId, role: "admin" }, companyIds: new Set([companyId]), companyRoles: new Map([[companyId, "admin"]]),
    locationIds: new Set([locationId]), sessionMode: "standard" };
  const receipt = (quantity) => receiveDirectInventory({
    locationId, catalogPartId: partId, targetPositionId: positionId, expectedPartVersion: 1,
    trackingMode: "measured_bulk", uomCode: "gal", quantity, idempotencyKey: randomUUID(),
    confirmation: "new_company_stock_received", noPurchaseOrderReason: "Fill QA stock setup",
  }, context);
  await receipt(3);
  await receipt(7);

  const stock = async () => (await query(`select
    (select quantity_on_hand from inventory_items where company_id=$1 and catalog_part_id=$2) as stock,
    (select quantity from inventory_position_balances where company_id=$1 and position_id=$3 and catalog_part_id=$2) as physical,
    (select sum(quantity_on_hand) from inventory_aggregate_cost_layers where company_id=$1 and catalog_part_id=$2) as cost,
    (select count(*)::int from inventory_bulk_fill_events where company_id=$1) as fills,
    (select count(*)::int from inventory_stock_movements where company_id=$1 and movement_type='issue') as issues,
    (select count(*)::int from inventory_stock_movements where company_id=$1 and movement_type='return') as returns
  `, [companyId, partId, positionId])).rows[0];
  const stockReportUsed = async () => {
    const summary = await getInventoryReports(new URLSearchParams({ locationId }), context);
    const posted = new Date().toISOString().slice(0, 10);
    const stockReport = await getInventoryReports(new URLSearchParams({
      locationId, section: "stock", from: posted, to: posted, timezone: "UTC",
    }), context);
    return [
      Number(summary.stock.find((part) => part.id === partId).used_last_30_days),
      Number(stockReport.items.find((part) => part.id === partId).used_last_30_days),
    ];
  };
  const options = await readInventoryBulkFillOptions(partId, locationId, new URLSearchParams({ search: "FILL" }), context);
  assert.deepEqual(options.vehicles.map((vehicle) => vehicle.id), [assetId]);
  assert.equal(options.positions[0].available, "10.000");

  const input = { assetId, sourcePositionId: positionId, occurredAt: "2026-10-02T12:00:00Z", quantity: "4.125", uomCode: "gal", idempotencyKey: randomUUID() };
  const record = (changes = {}, actor = context) => recordInventoryBulkFill(partId, locationId, { ...input, ...changes }, actor);
  const duplicates = await Promise.all([record(), record({ quantity: "4.125" })]);
  const fill = duplicates[0].event;
  assert.deepEqual(duplicates.map(({ replayed }) => replayed).sort(), [false, true]);
  assert.equal(duplicates[1].event.id, fill.id);
  assert.equal(fill.quantity, "4.125");
  assert.equal(fill.assetId, assetId);
  assert.ok(fill.stockIssueId);
  assert.deepEqual(await stockReportUsed(), [4.125, 4.125]);
  assert.deepEqual(await stock(), { stock: "5.875", physical: "5.875", cost: "5.875", fills: 1, issues: 1, returns: 0 });
  const layerDebits = await query(`select quantity from inventory_bulk_fill_cost_allocations where company_id=$1 and fill_event_id=$2 order by quantity`, [companyId, fill.id]);
  assert.deepEqual(layerDebits.rows.map((layer) => layer.quantity), ["1.125", "3.000"]);
  const scope = new URLSearchParams({ locationId, assetId, from: "2026-10-02", to: "2026-10-02" });
  assert.deepEqual((await listInventoryBulkFills(null, null, scope, context)).items.map((event) => event.id), [fill.id]);
  await assert.rejects(record({ quantity: "1" }), { code: "INVENTORY_FILL_REPLAY_CONFLICT" });
  await assert.rejects(record({ assetId: otherAssetId, idempotencyKey: randomUUID() }), { statusCode: 404 });
  await assert.rejects(record({ uomCode: "l", idempotencyKey: randomUUID() }), { statusCode: 422 });
  await assert.rejects(record({}, { ...context, companyRoles: new Map([[companyId, "mechanic"]]) }), { statusCode: 403 });
  await assert.rejects(record({}, { ...context, sessionMode: "kiosk" }), { statusCode: 403 });
  await assert.rejects(record({}, { ...context, companyIds: new Set([otherCompanyId]), companyRoles: new Map([[otherCompanyId, "admin"]]) }), { statusCode: 404 });
  await assert.rejects(record({}, { ...context, companyRoles: new Map([[companyId, "office"]]), locationIds: new Set([otherLocationId]) }), { statusCode: 404 });

  // The stock and position writes are before allocating layers. Disturb only
  // this disposable fixture's exact positioned batch balances to prove rollback.
  await query(`update inventory_aggregate_cost_layer_positions set quantity_on_hand=0 where company_id=$1`, [companyId]);
  const beforeFailure = await stock();
  await assert.rejects(record({ quantity: "2", idempotencyKey: randomUUID() }), { code: "INVENTORY_FILL_RECONCILIATION_REQUIRED" });
  assert.deepEqual(await stock(), beforeFailure);
  await query(`update inventory_aggregate_cost_layer_positions position
    set quantity_on_hand=layer.quantity_on_hand from inventory_aggregate_cost_layers layer
    where position.company_id=$1 and layer.company_id=position.company_id and layer.id=position.cost_layer_id`, [companyId]);

  const correction = { reason: "Fill was entered in error", restoreStock: true, idempotencyKey: randomUUID() };
  const voidFill = (changes = {}) => voidInventoryBulkFill(partId, locationId, fill.id, { ...correction, ...changes }, context);
  const voids = await Promise.all([voidFill(), voidFill()]);
  assert.deepEqual(voids.map(({ replayed }) => replayed).sort(), [false, true]);
  assert.ok(voids[0].event.stockReturnId);
  assert.ok(voids[0].event.voidedAt);
  assert.deepEqual(await stockReportUsed(), [0, 0], "A voided data-entry mistake is excluded from posted stock usage");
  assert.deepEqual(await stock(), { stock: "10.000", physical: "10.000", cost: "10.000", fills: 1, issues: 1, returns: 1 });
  await assert.rejects(voidFill({ idempotencyKey: randomUUID() }), { code: "INVENTORY_FILL_ALREADY_VOIDED" });
  assert.ok((await listInventoryBulkFills(null, null, scope, context)).items[0].voidedAt);

  // Keep an existing reserve at every layer and race different fill requests.
  await query("update inventory_items set quantity_reserved=2 where company_id=$1", [companyId]);
  await query("update inventory_position_balances set quantity_reserved=2 where company_id=$1", [companyId]);
  await query(`update inventory_aggregate_cost_layer_positions set quantity_reserved=2 where company_id=$1
    and cost_layer_id=(select id from inventory_aggregate_cost_layers where company_id=$1 and quantity_on_hand=3)`, [companyId]);
  await query("update inventory_aggregate_cost_layers set quantity_reserved=2 where company_id=$1 and quantity_on_hand=3", [companyId]);
  const race = await Promise.allSettled([record({ quantity: "5", idempotencyKey: randomUUID() }), record({ quantity: "5", idempotencyKey: randomUUID() })]);
  assert.equal(race.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(race.find((result) => result.status === "rejected").reason.code, "INVENTORY_FILL_INSUFFICIENT_STOCK");
  assert.deepEqual(await stock(), { stock: "5.000", physical: "5.000", cost: "5.000", fills: 2, issues: 2, returns: 1 });
  const reserve = (await query("select quantity_reserved from inventory_items where company_id=$1", [companyId])).rows[0];
  assert.equal(reserve.quantity_reserved, "2.000");
  const sameRequest = { quantity: "0.250", idempotencyKey: randomUUID() };
  const locked = await getPool().connect();
  try {
    await locked.query("begin");
    await locked.query("select id from parts_catalog where id=$1 for no key update", [partId]);
    await assert.rejects(record(sameRequest), { statusCode: 503, code: "INVENTORY_FILL_RETRY", retryable: true });
    assert.deepEqual(await stock(), { stock: "5.000", physical: "5.000", cost: "5.000", fills: 2, issues: 2, returns: 1 });
  } finally {
    await locked.query("rollback");
    locked.release();
  }
  assert.equal((await record(sameRequest)).replayed, false);
  assert.equal((await record(sameRequest)).replayed, true);
  assert.deepEqual(await stock(), { stock: "4.750", physical: "4.750", cost: "4.750", fills: 3, issues: 3, returns: 1 });
  const workorders = (await query("select count(*)::int as count from operational_workorders where company_id=$1", [companyId])).rows[0];
  assert.equal(workorders.count, 0);
});

test("approved Workorder fill annotations share one stock issue and reconcile source corrections", { skip: !enabled }, async () => {
  const [companyId, otherCompanyId, locationId, otherLocationId, actorId, partId, positionId, assetId, workorderId] =
    Array.from({ length: 9 }, randomUUID);
  await query("insert into companies(id,slug,name) values($1,$2,'Workorder Fill QA'),($3,$4,'Other QA')",
    [companyId, `workorder-fill-${companyId}`, otherCompanyId, `other-fill-${otherCompanyId}`]);
  await query("insert into locations(id,company_id,name) values($1,$2,'Fill yard'),($3,$2,'Other yard')", [locationId, companyId, otherLocationId]);
  await query("insert into user_profiles(id,display_name) values($1,'Fill QA')", [actorId]);
  await query("insert into user_company_memberships(user_id,company_id,role) values($1,$2,'office')", [actorId, companyId]);
  await query("insert into user_location_memberships(user_id,location_id,company_id) values($1,$2,$3)", [actorId, locationId, companyId]);
  await query("insert into assets(id,company_id,location_id,unit_type,unit_no) values($1,$2,$3,'Truck','WO-FILL-01')",
    [assetId, companyId, locationId]);
  await query(`insert into parts_catalog(id,company_id,part_number,normalized_part_number,description,uom_code,tracking_mode)
    values($1,$2,'WO-FILL-QA','WOFILLQA','DEF QA','gal','measured_bulk')`, [partId, companyId]);
  await query(`insert into inventory_positions(id,company_id,location_id,code,name,kind,usage,can_store,is_pickable)
    values($1,$2,$3,'TANK','Fill tank','bin','storage',true,true)`, [positionId, companyId, locationId]);
  await query(`insert into operational_workorders(
    id,company_id,serial,asset_id,location_id,created_by_user_id,concern,status,created_at)
    values($1,$2,'QA-FILL-WO',$3,$4,$5,'Measured workorder use','in_progress',now()-interval '1 hour')`,
  [workorderId, companyId, assetId, locationId, actorId]);
  const context = { actor: { id: actorId, role: "office" }, companyIds: new Set([companyId]), companyRoles: new Map([[companyId, "office"]]),
    locationIds: new Set([locationId]), sessionMode: "standard", permissions: permissionsForRole("office") };
  await receiveDirectInventory({
    locationId, catalogPartId: partId, targetPositionId: positionId, expectedPartVersion: 1,
    trackingMode: "measured_bulk", uomCode: "gal", quantity: 16, idempotencyKey: randomUUID(),
    confirmation: "new_company_stock_received", noPurchaseOrderReason: "Disposable Workorder fill QA",
  }, context);
  const scope = { workorderId, companyIds: [companyId], locationIds: [locationId], actorId };
  const reserved = await reserveAggregateWorkorderUsage({
    ...scope, catalogPartId: partId, sourcePositionId: positionId, quantity: 6, uomCode: "gal",
    repairOrder: "Recorded tank fill", idempotencyKey: randomUUID(), requestHash: "a".repeat(64),
  });
  assert.equal(reserved.kind, "reserved");
  const aggregateUsageId = reserved.usage.id;
  const occurredAt = new Date(Date.now()-60_000).toISOString();
  const command = (quantity, overrides = {}) => ({
    quantity, aggregateUsageId, occurredAt, source: "workorder", uomCode: "gal", idempotencyKey: randomUUID(), ...overrides,
  });
  const record = (input, actor = context, yard = locationId) => recordInventoryBulkFill(partId, yard, input, actor);
  const options = () => readInventoryBulkFillOptions(partId, locationId, new URLSearchParams({ source: "workorder", search: "QA-FILL" }), context);
  assert.deepEqual((await options()).usages, []);
  await assert.rejects(record(command(1)), { statusCode: 404 });
  const approval = await getPool().connect();
  try {
    await approval.query("begin");
    await markAggregateUsagesPending(approval, { workorderId, companyId, actorId });
    await consumeAggregateUsagesForApproval(approval, { workorderId, companyId, actorId });
    await approval.query("update operational_workorders set status='closed',closed_at=now() where company_id=$1 and id=$2", [companyId, workorderId]);
    await approval.query("commit");
  } finally { approval.release(); }
  assert.deepEqual((await options()).usages.map(({ id, remaining }) => [id, remaining]), [[aggregateUsageId, "6.000"]]);
  await assert.rejects(record(command(1, { occurredAt: "2026-01-01T00:00:00Z" })), { code: "INVENTORY_FILL_WORKORDER_SOURCE" });
  await assert.rejects(record(command(1, { uomCode: "l" })), { statusCode: 422 });
  await assert.rejects(record(command(1), { ...context, locationIds: new Set([otherLocationId]) }, otherLocationId), { statusCode: 404 });
  await assert.rejects(record(command(1), { ...context, companyIds: new Set([otherCompanyId]), companyRoles: new Map([[otherCompanyId, "admin"]]) }),
    { statusCode: 404 });

  const stockSnapshot = async () => (await query(`select
    (select sum(quantity_on_hand) from inventory_items where company_id=$1) stock,
    (select sum(quantity) from inventory_position_balances where company_id=$1) positions,
    (select sum(quantity_on_hand) from inventory_aggregate_cost_layers where company_id=$1) costs,
    (select count(*)::int from inventory_stock_movements where company_id=$1) movements,
    (select count(*)::int from inventory_position_movements where company_id=$1) position_movements
  `, [companyId])).rows[0];
  const standalone = await recordInventoryBulkFill(partId, locationId, {
    assetId, sourcePositionId: positionId, quantity: "1.125", uomCode: "gal",
    occurredAt, idempotencyKey: randomUUID(),
  }, context);
  assert.equal(standalone.event.source, "standalone");
  const reportPeriod = { from: occurredAt.slice(0,10), to: new Date().toISOString().slice(0,10) };
  async function ask(metric) {
    const client = await getPool().connect();
    try {
      await client.query("begin isolation level repeatable read read only");
      const execute = metric.startsWith("fill_") ? executeAskFillPlan : executeAskPlan;
      const result = await execute({ metric, groupBy: ["yard"], timezone: "UTC", period: reportPeriod },
        { companyId, locationIds: [locationId] }, context, { client });
      await client.query("commit");
      return result;
    } catch (error) {
      await client.query("rollback");
      throw error;
    } finally {
      client.release();
    }
  }
  const askValue = async (metric) => Number((await ask(metric)).tables[0].rows[0].value);
  assert.equal(await askValue("fill_events"), 1);
  assert.equal(await askValue("consumed_quantity"), 7.125);
  const stockAfterApproval = await stockSnapshot();
  const firstRequest = command("2.250");
  const heldWorkorder = await getPool().connect();
  try {
    await heldWorkorder.query("begin");
    await heldWorkorder.query("select id from operational_workorders where company_id=$1 and id=$2 for update", [companyId, workorderId]);
    await assert.rejects(record(firstRequest), { code: "INVENTORY_FILL_RETRY" });
  } finally {
    await heldWorkorder.query("rollback");
    heldWorkorder.release();
  }
  const duplicates = await Promise.all([record(firstRequest), record(firstRequest)]);
  assert.deepEqual(duplicates.map(({ replayed }) => replayed).sort(), [false, true]);
  const first = duplicates[0].event;
  assert.equal(first.workorderId, workorderId);
  assert.equal(first.source, "workorder");
  await query("update operational_workorders set status='odoo_entered' where company_id=$1 and id=$2", [companyId, workorderId]);
  const archivedHistory = await listInventoryBulkFills(null, null, new URLSearchParams({ locationId, activeOnly: "true", source: "workorder" }), context);
  assert.ok(archivedHistory.items.some(({ id, evidenceStatus }) => id === first.id && evidenceStatus === "confirmed"), "Posting to Odoo keeps confirmed fill evidence");
  assert.deepEqual((await options()).usages.map(({ id, remaining }) => [id, remaining]), [[aggregateUsageId, "3.750"]]);
  await assert.rejects(record({ ...firstRequest, quantity: "1.000" }), { code: "INVENTORY_FILL_REPLAY_CONFLICT" });
  const second = (await record(command("1.750"))).event;
  assert.notEqual(first.id, second.id);
  assert.equal(first.stockIssueId, second.stockIssueId);
  assert.notEqual(first.stockIssueId, standalone.event.stockIssueId);
  assert.equal(await askValue("fill_events"), 3);
  assert.equal(await askValue("fill_quantity"), 5.125);
  assert.equal(await askValue("consumed_quantity"), 7.125, "Workorder annotations must not increase consumed quantity");
  assert.deepEqual(await stockSnapshot(), stockAfterApproval);

  const pending = [command("1.500"),command("1.500")];
  const race = await Promise.allSettled(pending.map((input) => record(input)));
  assert.equal(race.filter(({ status }) => status === "fulfilled").length, 1);
  const failed = race.findIndex(({ status }) => status === "rejected");
  assert.ok(["INVENTORY_FILL_WORKORDER_CAPACITY","INVENTORY_FILL_RETRY"].includes(race[failed].reason.code));
  await assert.rejects(record(pending[failed]), { code: "INVENTORY_FILL_WORKORDER_CAPACITY" });
  assert.deepEqual(await stockSnapshot(), stockAfterApproval);

  const correction = { source: "workorder", restoreStock: false, reason: "Annotation entered twice", idempotencyKey: randomUUID() };
  const retire = () => voidInventoryBulkFill(partId, locationId, second.id, correction, context);
  const retired = await retire();
  assert.equal(retired.event.evidenceStatus, "voided");
  assert.equal(retired.event.stockReturnId, null);
  assert.equal((await retire()).replayed, true);
  assert.deepEqual(await stockSnapshot(), stockAfterApproval);

  const resultScope = new URLSearchParams({ locationId, activeOnly: "true", source: "workorder" });
  const active = () => listInventoryBulkFills(null, null, resultScope, context);
  const adjust = (targetQuantity) => releaseOrReverseAggregateWorkorderUsage({
    ...scope, usageId: aggregateUsageId, action: "adjust", targetQuantity, reason: "Verified fluid use",
    idempotencyKey: randomUUID(), requestHash: "b".repeat(64),
  });
  assert.equal((await active()).items.length, 2);
  assert.equal((await adjust(4.5)).kind, "adjusted");
  assert.equal((await active()).items.length, 2);
  assert.equal((await adjust(3)).kind, "adjusted");
  assert.deepEqual(await active(), { items: [], page: 1, hasMore: false, needsReview: true });
  const affectedReport = await ask("fill_events");
  assert.equal(Number(affectedReport.tables[0].rows[0].value), 1);
  assert.ok(affectedReport.notices.some((notice) => /need review/i.test(notice)), "Report must disclose reconciliation exclusions");
  assert.equal((await adjust(5)).kind, "adjusted");
  assert.equal((await active()).items.length, 0, "Raising usage never revives retired annotations");
  await record(command("2.000"));
  await query("update operational_workorders set location_id=$3 where company_id=$1 and id=$2", [companyId, workorderId, otherLocationId]);
  assert.equal((await active()).items.length, 0);
  await query("update operational_workorders set location_id=$3 where company_id=$1 and id=$2", [companyId, workorderId, locationId]);
  await record(command("2.000"));
  assert.equal((await active()).items.length, 1);
  assert.equal((await releaseOrReverseAggregateWorkorderUsage({
    ...scope, usageId: aggregateUsageId, action: "reverse", reason: "Correct unconsumed fluid",
    idempotencyKey: randomUUID(), requestHash: "c".repeat(64),
  })).kind, "reversed");
  assert.equal((await active()).items.length, 0);
  assert.equal((await active()).needsReview, true);
  const types = (await query(`select distinct kind from inventory_workorder_bulk_fill_retirements
    where company_id=$1 order by kind`, [companyId])).rows.map(({ kind }) => kind);
  assert.deepEqual(types, ["manual_void","source_over_capacity","source_reversed","source_scope_changed"]);
  assert.equal((await stockSnapshot()).stock, "14.875");

  await saveNormalizedModulePolicy({
    companyId, locationId, actorId, moduleAccess: { office: { detail: { parts: "hidden" } } },
  });
  await assert.rejects(options, { code: "INVENTORY_FILL_WORKORDER_FORBIDDEN" });
  await assert.rejects(record(command(1)), { code: "INVENTORY_FILL_WORKORDER_FORBIDDEN" });
  const hidden = await listInventoryBulkFills(null, null, new URLSearchParams({ locationId }), context);
  assert.equal(hidden.linkedEvidenceUnavailable, true);
  assert.equal(hidden.needsReview, false);
  const client = await getPool().connect();
  try {
    await assert.rejects(authorizeWorkorderFillReportAccess({ companyId, locationIds: [locationId] }, context, { client }),
      { code: "INVENTORY_FILL_WORKORDER_FORBIDDEN" });
  } finally { client.release(); }
});
