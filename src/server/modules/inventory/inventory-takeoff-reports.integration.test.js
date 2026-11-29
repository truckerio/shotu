import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { closePool, query } from "../../db/pool.js";
import { configureInventoryReuse, mutateInventoryReuse } from "../../db/repositories/inventory-reuse.repo.js";
import { getInventoryReports } from "./inventory-reports.service.js";
import { createInventoryReuseFixture, reuseDigest } from "./inventory-reuse.fixture.js";

const run = process.env.RUN_POSTGRES_INTEGRATION === "1";
after(async () => { if (run) await closePool(); });
const command = (base, action, actorId, extra = {}) => ({ ...base, action, capability: action === "legacy_track" ? "remove" : action, actorId, idempotencyKey: randomUUID(), requestHash: reuseDigest(randomUUID()), ...extra });
async function cleanupTakeoffs(companyId) {
  for (const table of ["inventory_reuse_takeoff_events", "inventory_aggregate_cost_layer_positions", "inventory_aggregate_cost_layers", "inventory_position_reconciliation_exceptions", "inventory_position_balances", "inventory_reuse_operations", "inventory_reuse_audit_events", "inventory_reuse_repairs", "inventory_reuse_cases", "inventory_reuse_catalog_policies", "inventory_stock_movements", "inventory_reuse_takeoff_items"]) await query(`delete from ${table} where company_id=$1`, [companyId]);
}

test("PostgreSQL reports include pending and released quantity and measured take-offs without fabricated receipt or cost", { skip: !run }, async () => {
  const fixture = await createInventoryReuseFixture({ installed: false });
  const base = { companyId: fixture.companyId, locationId: fixture.locationId };
  const quantityPartId = randomUUID(), measuredPartId = randomUUID();
  const context = { actor: { id: fixture.adminId, role: "admin" }, companyIds: new Set([fixture.companyId]), locationIds: new Set([fixture.locationId]), companyRoles: new Map([[fixture.companyId, "admin"]]) };
  try {
    await query(`insert into parts_catalog(id,company_id,normalized_part_number,part_number,description,uom_code,tracking_mode)
      values($1,$2,$3,$4,'Report quantity take-off','ea','quantity'),($5,$2,$6,$7,'Report measured take-off','gal','measured_bulk')`, [quantityPartId, fixture.companyId, `RQT${fixture.suffix}`, `RQT-${fixture.suffix}`, measuredPartId, `RMT${fixture.suffix}`, `RMT-${fixture.suffix}`]);
    await configureInventoryReuse({ ...base, actorId: fixture.adminId, kind: "grant", userId: fixture.adminId, capabilities: ["remove", "receive", "release"], reason: "take-off report QA" });
    for (const catalogPartId of [quantityPartId, measuredPartId]) await configureInventoryReuse({ ...base, actorId: fixture.adminId, kind: "policy", catalogPartId, reuseAllowed: true, repairAllowed: false, coreReturnAllowed: false, scrapAllowed: true, evidence: "take-off report QA" });
    const quantity = (await mutateInventoryReuse(command(base, "legacy_track", fixture.adminId, { assetId: fixture.assetId, catalogPartId: quantityPartId, removalWorkorderId: fixture.workorderId, reason: "Removed quantity part", ownership: "company", ownershipEvidence: "Fleet-owned component", intendedRoute: "inspect_for_reuse" }))).case;
    const measured = (await mutateInventoryReuse(command(base, "legacy_track", fixture.adminId, { assetId: fixture.assetId, catalogPartId: measuredPartId, removalWorkorderId: fixture.workorderId, quantity: 0.625, reason: "Removed measured fluid", ownership: "company", ownershipEvidence: "Fleet-owned fluid", intendedRoute: "inspect_for_reuse" }))).case;
    const received = (await mutateInventoryReuse(command(base, "receive", fixture.adminId, { caseId: quantity.id, exactUnitId: quantity.takeoffItemId, evidence: "Physical quantity part matched", expectedVersion: quantity.caseVersion }))).case;
    await mutateInventoryReuse(command(base, "release", fixture.adminId, { caseId: quantity.id, decision: "release", inspectionEvidence: "Quantity part passed inspection", reason: "Approved for reuse", targetPositionId: fixture.storagePositionId, expectedVersion: received.caseVersion }));
    const reports = await getInventoryReports(new URLSearchParams({ locationId: fixture.locationId }), context);
    assert.equal(reports.custody.summary.awaiting_handoff, 1);
    assert.equal(reports.custody.summary.released_exact_position, 1);
    const reportedQuantity = reports.custody.items.find((item) => item.id === quantity.id);
    const reportedMeasured = reports.custody.items.find((item) => item.id === measured.id);
    assert.ok(reportedQuantity); assert.ok(reportedMeasured);
    assert.deepEqual({ status: reportedQuantity.status, part: reportedQuantity.part_number, uom: reportedQuantity.uom_code, quantity: reportedQuantity.quantity, receipt: reportedQuantity.receipt_id, invoice: reportedQuantity.invoice_run_id, cost: reportedQuantity.unit_cost, source: reportedQuantity.cost_source, position: reportedQuantity.position_id, path: reportedQuantity.position_path }, { status: "released", part: `RQT-${fixture.suffix}`, uom: "ea", quantity: "1.000", receipt: null, invoice: null, cost: null, source: null, position: fixture.storagePositionId, path: "Reuse QA bin" });
    assert.deepEqual({ status: reportedMeasured.status, part: reportedMeasured.part_number, uom: reportedMeasured.uom_code, quantity: reportedMeasured.quantity, receipt: reportedMeasured.receipt_id, invoice: reportedMeasured.invoice_run_id, cost: reportedMeasured.unit_cost, source: reportedMeasured.cost_source, position: reportedMeasured.position_id }, { status: "awaiting_handoff", part: `RMT-${fixture.suffix}`, uom: "gal", quantity: "0.625", receipt: null, invoice: null, cost: null, source: null, position: null });
    await assert.rejects(getInventoryReports(new URLSearchParams({ locationId: fixture.locationId }), { ...context, companyIds: new Set([randomUUID()]) }), { statusCode: 404 });
  } finally { await cleanupTakeoffs(fixture.companyId); await fixture.cleanup(); }
});
