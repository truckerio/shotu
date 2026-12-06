import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, test } from "node:test";
import {
  finalizeSerializedUnitUsage,
  issueSerializedUnitToWorkorder,
  listWorkorderInstalledSerializedParts,
  listWorkorderSerializedUnitUsages,
  updateSerializedUsageRepairOrder,
} from "../../db/repositories/inventory-unit-workorder-usage.repo.js";
import {
  closeOperationalWorkorder,
  createOperationalWorkorder,
  getWorkorderTimeline,
} from "../../db/repositories/operational-workorders.repo.js";
import { closePool, getPool, query } from "../../db/pool.js";
import { placeSerializedInventoryReceipt } from "../../db/repositories/inventory-positions.repo.js";
import { readCreatePricing } from "../../db/repositories/workorder-create-pricing.repo.js";
import {
  appendLaborRateVersion,
  saveWorkorderLaborPriceSnapshot,
} from "../../db/repositories/workorder-labor-pricing.repo.js";

import { createInventoryQrToken } from "./inventory-qr.js";
import { receivePurchaseOrder, savePurchase, savePurchaseApprovalSettings } from "./inventory-purchasing.service.js";
import {
  finalizeSerializedUnitForWorkorder,
  issueSerializedUnitForWorkorder,
  readAvailableSerializedUnitsForCreate,
  readAvailableSerializedUnitsForWorkorder,
  resolveSerializedUnitForWorkorder,
} from "./inventory-unit-workorder.service.js";
import { previewWorkorderPartPricing, selectWorkorderPartPrice } from "../workorders/workorder-part-pricing.service.js";

const runPostgres = process.env.RUN_POSTGRES_INTEGRATION === "1";

after(async () => {
  if (runPostgres) await closePool();
});

function digest(value) {
  return createHash("sha256").update(value).digest("hex");
}

async function placeReceiptUnits({ companyId, locationId, catalogPartId, unitIds, actorId, receiptId, key }) {
  const client = await getPool().connect();
  try {
    await client.query("begin");
    await placeSerializedInventoryReceipt(client, {
      companyId, locationId, catalogPartId, uomCode:"ea", unitIds, actorId,
      idempotencyKey:key, receiptId,
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally { client.release(); }
}

test("real PostgreSQL creates a workorder and reserves its exact serialized units atomically", { skip: !runPostgres }, async () => {
  const suffix = randomUUID().replaceAll("-", "");
  const companyId = randomUUID();
  const locationId = randomUUID();
  const officeId = randomUUID();
  const mechanicId = randomUUID();
  const assetId = randomUUID();
  const catalogPartId = randomUUID();
  const receiptId = randomUUID();
  const receiptLineId = randomUUID();
  const runId = randomUUID();
  const unitIds = [randomUUID(), randomUUID()];
  try {
    await query("insert into companies (id, slug, name) values ($1,$2,'Atomic serialized create')", [companyId, `atomic-serialized-${suffix}`]);
    await query("insert into locations (id, company_id, name) values ($1,$2,'Atomic shop')", [locationId, companyId]);
    await query("insert into user_profiles (id, display_name) values ($1,'Atomic office'),($2,'Atomic mechanic')", [officeId, mechanicId]);
    await query("insert into user_company_memberships (user_id,company_id,role) values ($1,$3,'office'),($2,$3,'mechanic')", [officeId, mechanicId, companyId]);
    await query("insert into user_location_memberships (user_id,location_id,company_id) values ($1,$3,$4),($2,$3,$4)", [officeId, mechanicId, locationId, companyId]);
    await query("insert into assets (id,company_id,location_id,provider,name,unit_no) values ($1,$2,$3,'manual','Atomic truck',$4)", [assetId, companyId, locationId, `AT-${suffix.slice(0, 8)}`]);
    await query(
      "insert into parts_catalog (id,company_id,normalized_part_number,part_number,description,uom_code) values ($1,$2,$3,$4,'Atomic tires','ea')",
      [catalogPartId, companyId, `ATOMIC${suffix}`, `ATOMIC-${suffix}`],
    );
    await query(
      `insert into invoice_extraction_runs (
         id,company_id,location_id,created_by,reviewed_by,document_hash,file_name,mime_type,
         byte_size,idempotency_key,status,provider,model,prompt_version,reviewed_draft,reviewed_at
       ) values ($1,$2,$3,$4,$4,$5,'atomic.pdf','application/pdf',1,$6,'reviewed','local-test','local-test','local-v1','{}'::jsonb,now())`,
      [runId, companyId, locationId, officeId, digest(suffix), `atomic-run-${suffix}`],
    );
    await query(
      `insert into inventory_receipts (
         id,company_id,location_id,invoice_run_id,created_by,idempotency_key,provider,provider_marker,
         provider_picking_name,status,confirmed_at
       ) values ($1,$2,$3,$4,$5,$6,'local',$7,'Atomic serialized intake','confirmed',now())`,
      [receiptId, companyId, locationId, runId, officeId, `atomic-receipt-${suffix}`, `ATOMIC-${suffix}`],
    );
    await query(
      `insert into inventory_receipt_lines (
         id,company_id,receipt_id,line_index,catalog_part_id,product_external_id,
         part_number,description,quantity,uom_code,tracking_mode,unit_cost,currency
       ) values ($1,$2,$3,0,$4,$5,$6,'Atomic tires',2,'ea','serial',100,'USD')`,
      [receiptLineId, companyId, receiptId, catalogPartId, `local:${catalogPartId}`, `ATOMIC-${suffix}`],
    );
    await query(
      `insert into inventory_serialized_units (
         id,company_id,location_id,receipt_id,receipt_line_id,unit_ordinal,serial_number,status,
         condition_code,custody_holder_type,custody_location_id
       ) values ($1,$3,$4,$5,$6,1,$7,'in_stock','new','inventory_location',$4),($2,$3,$4,$5,$6,2,$8,'in_stock','new','inventory_location',$4)`,
      [unitIds[0], unitIds[1], companyId, locationId, receiptId, receiptLineId, `AT-${suffix}-1`, `AT-${suffix}-2`],
    );
    await query(
      `insert into inventory_items (
         company_id,location_id,catalog_part_id,normalized_part_number,part_number,
         description,quantity_on_hand,quantity_reserved,uom_code,source_provider,external_id
       ) values ($1,$2,$3,$4,$5,'Atomic tires',2,0,'ea','local',$6)`,
      [companyId, locationId, catalogPartId, `ATOMIC${suffix}`, `ATOMIC-${suffix}`, `local:${suffix}`],
    );
    await placeReceiptUnits({ companyId,locationId,catalogPartId,unitIds,actorId:officeId,receiptId,key:`atomic-position-${suffix}` });
    const createInput = {
      companyId,
      locationId,
      assetId,
      createdByUserId: officeId,
      createdByRole: "office",
      concern: "Replace two serialized tires.",
      mechanicUserIds: [],
      formData: { parts: unitIds.map(() => ({ catalogPartId, partNo: `ATOMIC-${suffix}`, qty: "1", uomCode: "ea", repairOrder: "Replace tire" })) },
    };

    await assert.rejects(
      createOperationalWorkorder(createInput),
      (error) => error?.code === "WORKORDER_SERIALIZED_SELECTION_REQUIRED",
    );
    assert.equal((await query("select count(*)::integer as count from operational_workorders where company_id=$1", [companyId])).rows[0].count, 0);

    const pricedInput = {
      ...createInput,
      inventoryUnitSelections: unitIds.map((unitId, partIndex) => ({ partIndex, catalogPartId, unitIds: [unitId] })),
      inventoryPositionSelections: [],
      pricing: { parts: unitIds.map((_, partIndex) => ({ partIndex, selection: "batch_cost" })) },
    };
    await assert.rejects(createOperationalWorkorder({ ...pricedInput, pricing: undefined }),
      (error) => error?.code === "WORKORDER_PRICING_REQUIRED");
    assert.equal((await query("select count(*)::integer as count from operational_workorders where company_id=$1", [companyId])).rows[0].count, 0);
    const preview = await readCreatePricing(pricedInput);
    assert.equal(preview.summary.status, "complete");
    assert.equal(preview.summary.grandTotal, "200.0000");
    const created = await createOperationalWorkorder({ ...pricedInput,
      pricing: { ...pricedInput.pricing, expectedFingerprint: preview.fingerprint } });
    const snapshot = (await query(
      `select wo.status, wo.form_data->'parts' as parts,
              (select count(*)::integer from workorder_serialized_part_usages usage where usage.workorder_id=wo.id and usage.status='reserved') as reserved_usages,
              (select count(*)::integer from inventory_serialized_units unit where unit.company_id=$2 and unit.id=any($3::uuid[]) and unit.status='reserved') as reserved_units,
              (select quantity_reserved from inventory_items item where item.company_id=$2 and item.location_id=$4 and item.catalog_part_id=$5) as quantity_reserved
         from operational_workorders wo where wo.id=$1`,
      [created.id, companyId, unitIds, locationId, catalogPartId],
    )).rows[0];
    assert.deepEqual(snapshot, {
      status: "open",
      parts: [],
      reserved_usages: 2,
      reserved_units: 2,
      quantity_reserved: "2.000",
    });
  } finally {
    await query("delete from inventory_unit_events where company_id=$1", [companyId]).catch(() => {});
    await query("delete from inventory_position_movements where company_id=$1", [companyId]).catch(() => {});
    await query("delete from inventory_position_operations where company_id=$1", [companyId]).catch(() => {});
    await query("delete from workorder_serialized_part_usages where company_id=$1", [companyId]).catch(() => {});
    await query("delete from workorder_assignment_events where workorder_id in (select id from operational_workorders where company_id=$1)", [companyId]).catch(() => {});
    await query("delete from workorder_mechanic_assignments where workorder_id in (select id from operational_workorders where company_id=$1)", [companyId]).catch(() => {});
    await query("delete from operational_workorders where company_id=$1", [companyId]).catch(() => {});
    await query("delete from workorder_serial_counters where company_id=$1", [companyId]).catch(() => {});
    await query("delete from inventory_serialized_units where company_id=$1", [companyId]).catch(() => {});
    await query("delete from inventory_positions where company_id=$1", [companyId]).catch(() => {});
    await query("delete from inventory_receipt_lines where company_id=$1", [companyId]).catch(() => {});
    await query("delete from inventory_receipts where company_id=$1", [companyId]).catch(() => {});
    await query("delete from inventory_items where company_id=$1", [companyId]).catch(() => {});
    await query("delete from parts_catalog where company_id=$1", [companyId]).catch(() => {});
    await query("delete from invoice_extraction_runs where company_id=$1", [companyId]).catch(() => {});
    await query("delete from assets where company_id=$1", [companyId]).catch(() => {});
    await query("delete from user_location_memberships where company_id=$1", [companyId]).catch(() => {});
    await query("delete from user_company_memberships where company_id=$1", [companyId]).catch(() => {});
    await query("delete from user_profiles where id=any($1::uuid[])", [[officeId, mechanicId]]).catch(() => {});
    await query("delete from locations where company_id=$1", [companyId]).catch(() => {});
    await query("delete from companies where id=$1", [companyId]).catch(() => {});
  }
});

test("real PostgreSQL reserves until approval, returns unused parts, and rejects legacy removal shortcuts", { skip: !runPostgres }, async () => {
  const suffix = randomUUID().replaceAll("-", "");
  const actorId = randomUUID();
  const companyId = randomUUID();
  const locationId = randomUUID();
  const assetId = randomUUID();
  const workorderId = randomUUID();
  const secondAssetId = randomUUID();
  const secondWorkorderId = randomUUID();
  const runId = randomUUID();
  const receiptId = randomUUID();
  const lineId = randomUUID();
  const catalogPartId = randomUUID();
  const laborProductId = randomUUID();
  const unitA = randomUUID();
  const unitB = randomUUID();
  const scope = { actorId, actorRole: "office", companyId, locationId, workorderId };
  try {
    await query("insert into user_profiles (id, display_name) values ($1, $2)", [actorId, `Serialized mechanic ${suffix}`]);
    await query("insert into companies (id, slug, name) values ($1, $2, $3)", [companyId, `serialized-${suffix}`, "Serialized usage integration"]);
    await query("insert into locations (id, company_id, name) values ($1, $2, 'Serialized shop')", [locationId, companyId]);
    await query(
      "insert into assets (id, company_id, location_id, provider, name, unit_no) values ($1, $2, $3, 'manual', 'Integration truck', $4)",
      [assetId, companyId, locationId, `T-${suffix.slice(0, 8)}`],
    );
    await query(
      `insert into operational_workorders (
         id, company_id, serial, asset_id, location_id, created_by_user_id, concern, status
       ) values ($1,$2,$3,$4,$5,$6,'Serialized part integration','in_progress')`,
      [workorderId, companyId, `WO-SERIAL-${suffix}`, assetId, locationId, actorId],
    );
    await query(
      `insert into local_labor_products(
         id,company_id,name,normalized_name,code,normalized_code,created_by_user_id,uom_code
       ) values($1,$2,'Serialized integration labor','serialized integration labor',$3,$4,$5,'hr')`,
      [laborProductId, companyId, `LAB-${suffix}`, `lab-${suffix}`, actorId],
    );
    await query(
      `update operational_workorders
          set form_data=$2::jsonb
        where id=$1`,
      [workorderId, JSON.stringify({ laborHours: "1", laborProduct: { productId: laborProductId, uomCode: "hr" } })],
    );
    await query(
      `insert into parts_catalog (
         id, company_id, normalized_part_number, part_number, description, uom_code
       ) values ($1,$2,$3,$4,'Serialized integration filter','ea')`,
      [catalogPartId, companyId, `SERIAL${suffix}`, `SERIAL-${suffix}`],
    );
    const draft = JSON.stringify({ documentType: { value: "invoice" }, lines: [] });
    await query(
      `insert into invoice_extraction_runs (
         id, company_id, location_id, created_by, reviewed_by, document_hash,
         file_name, mime_type, byte_size, idempotency_key, status, provider,
         model, prompt_version, reviewed_draft, reviewed_at
       ) values ($1,$2,$3,$4,$4,$5,'serialized.pdf','application/pdf',1,$6,
         'reviewed','local-test','local-test','local-v1',$7::jsonb,now())`,
      [runId, companyId, locationId, actorId, digest(suffix), `extract-${suffix}`, draft],
    );
    await query(
      `insert into inventory_receipts (
         id, company_id, location_id, invoice_run_id, created_by, idempotency_key,
         provider, provider_marker, provider_picking_name, status, confirmed_at
      ) values ($1,$2,$3,$4,$5,$6,'local',$7,'Local receipt','confirmed',now())`,
      [receiptId, companyId, locationId, runId, actorId, `receipt-${suffix}`, `LOCAL-${suffix}`],
    );
    await query(
      `insert into local_inventory_receipts (
         id, company_id, location_id, invoice_run_id, created_by, idempotency_key,
         request_hash, status, line_count, total_quantity, reviewed_run_version,
         physical_confirmation, confirmation_hash
       ) values ($1,$2,$3,$4,$5,$6,$7,'posted',1,2,1,'all_received_undamaged',$7)`,
      [receiptId, companyId, locationId, runId, actorId, `receipt-${suffix}`, digest(`receipt-${suffix}`)],
    );
    await query(
      `insert into inventory_receipt_lines (
         id, company_id, receipt_id, line_index, catalog_part_id, product_external_id,
         part_number, description, quantity, uom_code, tracking_mode
      ) values ($1,$2,$3,0,$4,$5,$6,'Serialized integration filter',2,'ea','serial')`,
      [lineId, companyId, receiptId, catalogPartId, `local:${catalogPartId}`, `SERIAL-${suffix}`],
    );
    await query(
      `insert into local_inventory_receipt_lines (
         id, company_id, receipt_id, line_index, catalog_part_id,
         normalized_part_number, part_number, description, quantity, uom_code
       ) values ($1,$2,$3,0,$4,$5,$6,'Serialized integration filter',2,'ea')`,
      [lineId, companyId, receiptId, catalogPartId, `SERIAL${suffix}`, `SERIAL-${suffix}`],
    );
    await query(
      `insert into inventory_serialized_units (
         id, company_id, location_id, receipt_id, receipt_line_id, unit_ordinal, serial_number, status,
         condition_code, custody_holder_type, custody_location_id
       ) values ($1,$3,$4,$5,$6,1,$7,'in_stock','new','inventory_location',$4), ($2,$3,$4,$5,$6,2,$8,'in_stock','new','inventory_location',$4)`,
      [unitA, unitB, companyId, locationId, receiptId, lineId, `WG-L-${suffix}-1`, `WG-L-${suffix}-2`],
    );
    await query(
      `insert into inventory_items (
         company_id, location_id, catalog_part_id, normalized_part_number, part_number,
         description, quantity_on_hand, quantity_reserved, uom_code, source_provider, external_id
       ) values ($1,$2,$3,$4,$5,'Serialized integration filter',2,0,'ea','local',$6)`,
      [companyId, locationId, catalogPartId, `SERIAL${suffix}`, `SERIAL-${suffix}`, `local:${suffix}`],
    );
    await placeReceiptUnits({ companyId,locationId,catalogPartId,unitIds:[unitA,unitB],actorId,receiptId,key:`serialized-position-${suffix}` });

    assert.equal((await issueSerializedUnitToWorkorder({
      ...scope,
      actorRole: "mechanic",
      unitId: unitA,
      idempotencyKey: `denied-mechanic-${suffix}`,
      requestHash: digest("denied-mechanic"),
    })).kind, "missing");

    const replayCommand = {
      ...scope, unitId: unitA, idempotencyKey: `issue-a-${suffix}`, requestHash: digest(`issue-a-${suffix}`),
    };
    const replays = await Promise.all([
      issueSerializedUnitToWorkorder(replayCommand),
      issueSerializedUnitToWorkorder(replayCommand),
    ]);
    assert.deepEqual(replays.map((result) => result.kind).sort(), ["replay", "reserved"]);
    const usageA = replays.find((result) => result.usage)?.usage;
    assert.deepEqual((await query(
      "select quantity_on_hand, quantity_reserved from inventory_items where company_id = $1 and location_id = $2 and catalog_part_id = $3",
      [companyId, locationId, catalogPartId],
    )).rows[0], { quantity_on_hand: "2.000", quantity_reserved: "1.000" });

    const returnCommand = {
      ...scope, usageId: usageA.id, disposition: "returned",
      idempotencyKey: `return-a-${suffix}`, requestHash: digest(`return-a-${suffix}`),
    };
    const returns = await Promise.all([
      finalizeSerializedUnitUsage(returnCommand),
      finalizeSerializedUnitUsage(returnCommand),
    ]);
    assert.deepEqual(returns.map((result) => result.kind).sort(), ["finalized", "replay"]);
    assert.deepEqual((await query(
      "select quantity_on_hand, quantity_reserved from inventory_items where company_id = $1 and location_id = $2 and catalog_part_id = $3",
      [companyId, locationId, catalogPartId],
    )).rows[0], { quantity_on_hand: "2.000", quantity_reserved: "0.000" });

    const removedBeforeApproval = await issueSerializedUnitToWorkorder({
      ...scope, unitId: unitA, idempotencyKey: `issue-a2-${suffix}`, requestHash: digest(`issue-a2-${suffix}`),
    });
    assert.equal(removedBeforeApproval.kind, "reserved");
    assert.equal((await finalizeSerializedUnitUsage({
      ...scope, usageId: removedBeforeApproval.usage.id, disposition: "returned",
      idempotencyKey: `remove-return-a2-${suffix}`, requestHash: digest(`remove-return-a2-${suffix}`),
    })).kind, "finalized");

    const competing = await Promise.all([
      issueSerializedUnitToWorkorder({ ...scope, unitId: unitB, idempotencyKey: `issue-b1-${suffix}`, requestHash: digest("b1") }),
      issueSerializedUnitToWorkorder({ ...scope, unitId: unitB, idempotencyKey: `issue-b2-${suffix}`, requestHash: digest("b2") }),
    ]);
    assert.deepEqual(competing.map((result) => result.kind).sort(), ["reserved", "unit_state"]);
    const usageB = competing.find((result) => result.kind === "reserved").usage;
    const installCommand = {
      ...scope, usageId: usageB.id, disposition: "installed",
      idempotencyKey: `install-b-${suffix}`, requestHash: digest(`install-b-${suffix}`),
    };
    assert.equal((await finalizeSerializedUnitUsage(installCommand)).kind, "finalized");
    assert.equal((await listWorkorderSerializedUnitUsages({ ...scope, limit: 100 }))
      .find((usage) => usage.id === usageB.id).status, "installed_pending_approval");
    assert.equal((await updateSerializedUsageRepairOrder({
      ...scope,
      usageId: usageB.id,
      repairOrder: "Install serialized integration filter and inspect for leaks.",
      allowedWorkorderStatuses: ["open", "accepted", "in_progress", "mechanic_done"],
    })).kind, "updated");
    assert.deepEqual((await query(
      "select quantity_on_hand, quantity_reserved from inventory_items where company_id = $1 and location_id = $2 and catalog_part_id = $3",
      [companyId, locationId, catalogPartId],
    )).rows[0], { quantity_on_hand: "2.000", quantity_reserved: "1.000" });
    const configuredPriceId = randomUUID();
    await query(
      `insert into inventory_part_price_versions(
         id,company_id,location_id,catalog_part_id,price_kind,version,amount,currency,tax_treatment,
         reason,created_by,idempotency_key,request_hash
       ) values($1,$2,$3,$4,'internal',1,0,'USD','out_of_scope','Serialized integration zero price',$5,$6,$7)`,
      [configuredPriceId, companyId, locationId, catalogPartId, actorId,
        `serialized-price-source-${suffix}`, digest(`serialized-price-source-${suffix}`)],
    );
    await query(
      `insert into workorder_part_price_snapshots(
         company_id,workorder_id,serialized_usage_id,selection,unit_price,quantity,total_price,currency,
         configured_price_version_id,created_by,reason,idempotency_key,request_hash
       ) values($1,$2,$3,'internal_cost',0,1,0,'USD',$4,$5,'Serialized integration zero price',$6,$7)`,
      [companyId, workorderId, usageB.id, configuredPriceId, actorId,
        `serialized-price-${suffix}`, digest(`serialized-price-${suffix}`)],
    );
    const laborRate = await appendLaborRateVersion({
      companyId,
      locationId,
      productId: laborProductId,
      priceKind: "internal_cost",
      expectedVersion: 0,
      amount: "25.0000",
      currency: "USD",
      reason: "Serialized integration labor",
      actorId,
      idempotencyKey: `serialized-labor-rate-${suffix}`,
      requestHash: digest(`serialized-labor-rate-${suffix}`),
    });
    assert.equal(laborRate.kind, "saved");
    assert.equal((await saveWorkorderLaborPriceSnapshot({
      workorderId,
      actorId,
      companyIds: [companyId],
      locationIds: [locationId],
      isAdmin: false,
      selection: "internal_cost",
      expectedRateVersionId: laborRate.rate.id,
      reason: "Serialized integration labor",
      idempotencyKey: `serialized-labor-price-${suffix}`,
      requestHash: digest(`serialized-labor-price-${suffix}`),
    })).kind, "saved");
    await query("update operational_workorders set status = 'mechanic_done' where id = $1", [workorderId]);
    assert.equal((await finalizeSerializedUnitUsage(installCommand)).kind, "replay");
    await closeOperationalWorkorder(workorderId, actorId, "Approved serialized installation.");

    assert.deepEqual(await listWorkorderInstalledSerializedParts({
      workorderId, companyId, locationId, limit: 500,
    }), [{
      usageId: usageB.id,
      catalogPartId,
      serialNumber: `WG-L-${suffix}-2`,
      partNumber: `SERIAL-${suffix}`,
      description: "Serialized integration filter",
      repairOrder: "Install serialized integration filter and inspect for leaks.",
      quantity: 1,
      uomCode: "ea",
    }]);
    assert.equal((await query(
      `select count(*)::integer as count from workorder_field_events
       where workorder_id = $1 and field_key = 'serialized_usage_repair_order'`,
      [workorderId],
    )).rows[0].count, 1);
    assert.equal((await finalizeSerializedUnitUsage({
      ...scope, usageId: usageB.id, disposition: "removed",
      idempotencyKey: `remove-b-${suffix}`, requestHash: digest(`remove-b-${suffix}`),
    })).kind, "custody_required");

    const snapshot = await query(
      `select
         (select quantity_on_hand from inventory_items where company_id = $1 and catalog_part_id = $2 and location_id = $3) as on_hand,
         (select count(*)::integer from inventory_stock_movements where company_id = $1 and movement_type = 'issue') as issues,
         (select count(*)::integer from inventory_stock_movements where company_id = $1 and movement_type = 'return') as returns,
         (select count(*)::integer from inventory_unit_events where company_id = $1 and event_type = 'installed') as installed_events,
         (select quantity_reserved from inventory_items where company_id = $1 and catalog_part_id = $2 and location_id = $3) as reserved,
         (select status from inventory_serialized_units where company_id = $1 and id = $4) as removed_unit_status`,
      [companyId, catalogPartId, locationId, unitB],
    );
    assert.deepEqual(snapshot.rows[0], {
      on_hand: "1.000", issues: 1, returns: 0, installed_events: 1, reserved: "0.000", removed_unit_status: "installed",
    });
    await query(
      "insert into assets (id, company_id, location_id, provider, name, unit_no) values ($1,$2,$3,'manual','Second integration truck',$4)",
      [secondAssetId, companyId, locationId, `B-${suffix.slice(0, 8)}`],
    );
    await query(
      `insert into operational_workorders (id, company_id, serial, asset_id, location_id, created_by_user_id, concern, status)
       values ($1,$2,$3,$4,$5,$6,'Cross-vehicle serialized test','in_progress')`,
      [secondWorkorderId, companyId, `WO-SECOND-${suffix}`, secondAssetId, locationId, actorId],
    );
    const secondScope = { ...scope, workorderId: secondWorkorderId };
    // The denied legacy removal must not free the installed identity for another truck.
    assert.equal((await issueSerializedUnitToWorkorder({
      ...secondScope, unitId: unitB, idempotencyKey: `unsafe-reuse-${suffix}`, requestHash: digest("unsafe-reuse"),
    })).kind, "unit_state");
    assert.equal((await query(
      "select status from inventory_serialized_units where company_id=$1 and id=$2",
      [companyId, unitB],
    )).rows[0].status, "installed");
    // An unused returned unit can be reserved on another vehicle without cloning its identity.
    const secondIssue = await issueSerializedUnitToWorkorder({
      ...secondScope, unitId: unitA, idempotencyKey: `second-issue-${suffix}`, requestHash: digest("second-issue"),
    });
    assert.equal(secondIssue.kind, "reserved");
    assert.notEqual(secondIssue.usage.id, usageA.id);
    const placement = (await query(
      "select unit_id, asset_id, workorder_id from workorder_serialized_part_usages where id=$1",
      [secondIssue.usage.id],
    )).rows[0];
    assert.deepEqual(placement, { unit_id: unitA, asset_id: secondAssetId, workorder_id: secondWorkorderId });
    assert.equal((await finalizeSerializedUnitUsage({
      ...secondScope, usageId: secondIssue.usage.id, disposition: "returned",
      idempotencyKey: `second-return-${suffix}`, requestHash: digest("second-return"),
    })).kind, "finalized");
    assert.deepEqual((await query(
      "select quantity_on_hand, quantity_reserved from inventory_items where company_id=$1 and catalog_part_id=$2 and location_id=$3",
      [companyId, catalogPartId, locationId],
    )).rows[0], { quantity_on_hand: "1.000", quantity_reserved: "0.000" });
    const refreshed = await listWorkorderSerializedUnitUsages({ ...scope, limit: 100 });
    assert.deepEqual(refreshed.map((usage) => usage.status).sort(), ["installed", "returned", "returned"]);
    const serializedTimeline = (await getWorkorderTimeline(workorderId)).filter((event) => event.type === "part");
    assert.deepEqual(serializedTimeline.map((event) => event.action), [
      "reserved", "returned", "reserved", "returned",
      "reserved", "installed_pending_approval", "installed",
    ]);
    assert.equal(serializedTimeline[0].part_number, `SERIAL-${suffix}`);
    assert.equal(serializedTimeline[0].serial_number, `WG-L-${suffix}-1`);
    assert.ok(serializedTimeline.every((event) => event.note.includes(`SERIAL-${suffix}`)));
    assert.ok(serializedTimeline.every((event) => event.note.includes("WG-L-")));
    await query(
      `insert into workorder_mechanic_assignments (
         workorder_id, mechanic_user_id, assignment_role, active, assigned_by_user_id
       ) values ($1,$2,'primary',true,$2)`,
      [workorderId, actorId],
    );
    const grantedMechanicView = await listWorkorderSerializedUnitUsages({ ...scope, actorRole: "mechanic", limit: 100 });
    assert.equal(grantedMechanicView.length, 3);
  } finally {
    await query("delete from workorder_labor_price_snapshots where company_id = $1", [companyId]).catch(() => {});
    await query("delete from labor_rate_versions where company_id = $1", [companyId]).catch(() => {});
    await query("delete from workorder_part_price_snapshots where company_id = $1", [companyId]).catch(() => {});
    await query("delete from inventory_part_price_versions where company_id = $1", [companyId]).catch(() => {});
    await query("delete from inventory_unit_events where company_id = $1", [companyId]).catch(() => {});
    await query("delete from inventory_stock_movements where company_id = $1", [companyId]).catch(() => {});
    await query("delete from inventory_position_movements where company_id = $1", [companyId]).catch(() => {});
    await query("delete from inventory_position_operations where company_id = $1", [companyId]).catch(() => {});
    await query("delete from workorder_serialized_part_usages where company_id = $1", [companyId]).catch(() => {});
    await query("delete from inventory_serialized_units where company_id = $1", [companyId]).catch(() => {});
    await query("delete from inventory_positions where company_id = $1", [companyId]).catch(() => {});
    await query("delete from inventory_receipt_lines where company_id = $1", [companyId]).catch(() => {});
    await query("delete from local_inventory_receipt_lines where company_id = $1", [companyId]).catch(() => {});
    await query("delete from inventory_receipts where company_id = $1", [companyId]).catch(() => {});
    await query("delete from local_inventory_receipts where company_id = $1", [companyId]).catch(() => {});
    await query("delete from inventory_items where company_id = $1", [companyId]).catch(() => {});
    await query("delete from parts_catalog where company_id = $1", [companyId]).catch(() => {});
    await query("delete from local_labor_products where company_id = $1", [companyId]).catch(() => {});
    await query("delete from workorder_mechanic_assignments where workorder_id = $1", [workorderId]).catch(() => {});
    await query("delete from operational_workorders where id = $1", [workorderId]).catch(() => {});
    await query("delete from operational_workorders where id = $1", [secondWorkorderId]).catch(() => {});
    await query("delete from assets where id = $1", [secondAssetId]).catch(() => {});
    await query("delete from assets where id = $1", [assetId]).catch(() => {});
    await query("delete from invoice_extraction_runs where company_id = $1", [companyId]).catch(() => {});
    await query("delete from locations where company_id = $1", [companyId]).catch(() => {});
    await query("delete from companies where id = $1", [companyId]).catch(() => {});
    await query("delete from user_profiles where id = $1", [actorId]).catch(() => {});
  }
});

test("PO-received serialized tires can be priced and installed without changing receipt ownership or duplicating stock", { skip: !runPostgres }, async (t) => {
  const database = new URL(process.env.DATABASE_URL);
  assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(database.hostname)
    && /^\/(?:receipt_test_|demo_tire_test_)[0-9a-f]{32}$/.test(database.pathname),
  "Run the purchase-to-install regression in the disposable inventory workflow database.");

  const companyId = randomUUID(), locationId = randomUUID(), actorId = randomUUID();
  const otherCompanyId = randomUUID(), otherLocationId = randomUUID(), otherActorId = randomUUID();
  const assetId = randomUUID(), workorderId = randomUUID(), catalogPartId = randomUUID();
  const laborProductId = randomUUID();
  const partNumber = "QA-PO-TIRE";
  const serials = ["QA-PO-TIRE-1", "QA-PO-TIRE-2", "QA-PO-TIRE-HELD"];
  const qrOptions = { signingKey: "a".repeat(64) };
  const contextFor = (id, company, location, role) => ({
    actor: { id, role }, companyIds: new Set([company]), locationIds: new Set([location]),
  });
  const context = contextFor(actorId, companyId, locationId, "admin");
  const outside = contextFor(otherActorId, otherCompanyId, otherLocationId, "admin");
  await query("insert into companies(id,slug,name) values($1,$1::uuid::text,'QA tire shop company'),($2,$2::uuid::text,'QA other company')", [companyId, otherCompanyId]);
  await query("insert into locations(id,company_id,name) values($1,$2,'QA tire shop'),($3,$4,'QA other shop')", [locationId, companyId, otherLocationId, otherCompanyId]);
  await query("insert into user_profiles(id,display_name) values($1,'QA tire admin'),($2,'QA other admin')", [actorId, otherActorId]);
  await query("insert into user_company_memberships(user_id,company_id,role) values($1,$2,'admin'),($3,$4,'admin')", [actorId, companyId, otherActorId, otherCompanyId]);
  await query("insert into user_location_memberships(user_id,location_id,company_id) values($1,$2,$3),($4,$5,$6)", [actorId, locationId, companyId, otherActorId, otherLocationId, otherCompanyId]);
  await query("insert into assets(id,company_id,location_id,provider,name,unit_no) values($1,$2,$3,'manual','QA truck','PO-TIRE-TRUCK')", [assetId, companyId, locationId]);
  await query(`insert into operational_workorders(id,company_id,location_id,asset_id,created_by_user_id,serial,concern,status)
    values($1,$2,$3,$4,$5,'QA-PO-TIRE-WORKORDER','Replace a tire','in_progress')`, [workorderId, companyId, locationId, assetId, actorId]);
  await query(`insert into parts_catalog(id,company_id,normalized_part_number,part_number,description,uom_code,tracking_mode)
    values($1,$2,'QAPOTIRE',$3,'QA serialized tire','ea','serialized')`, [catalogPartId, companyId, partNumber]);

  const sendPurchase = (body) => savePurchase({ locationId, idempotencyKey: randomUUID(), ...body }, context);
  const { supplier } = await sendPurchase({ action: "supplier", name: "QA tire supplier" });
  await savePurchaseApprovalSettings({
    locationId, expectedVersion: 0, approvalLimit: "1000", currency: "USD",
    approverUserIds: [actorId], approverRoles: [],
  }, context);
  const { order } = await sendPurchase({
    action: "create", supplierId: supplier.id, currency: "USD", placeOrder: true,
    lines: [{ catalogPartId, quantity: 3, unitPrice: "237.50" }],
  });
  assert.equal(order.status, "ordered");
  await receivePurchaseOrder(order.id, {
    locationId, expectedVersion: order.version, idempotencyKey: randomUUID(), reference: "QA serialized delivery",
    lines: [{ purchaseLineId: order.lines[0].id, acceptedQuantity: 2, heldQuantity: 1,
      outcome: "damaged", notes: "QA visibly damaged tire", holdLocation: "QA hold", serialNumbers: serials }],
  }, context, { qrOptions });
  const readReceiptUnits = async () => (await query(`select unit.id,unit.serial_number,unit.receipt_id,unit.receipt_line_id,
      receipt.provider,receipt.invoice_run_id,line.unit_cost,line.currency,delivery.order_id
    from inventory_serialized_units unit
    join inventory_receipts receipt on receipt.company_id=unit.company_id and receipt.id=unit.receipt_id
    join inventory_receipt_lines line on line.company_id=unit.company_id and line.id=unit.receipt_line_id
    join inventory_purchase_delivery_lines delivery_line on delivery_line.company_id=line.company_id and delivery_line.receipt_line_id=line.id
    join inventory_purchase_deliveries delivery on delivery.company_id=delivery_line.company_id and delivery.id=delivery_line.delivery_id
    where unit.company_id=$1 and line.catalog_part_id=$2 order by unit.serial_number`, [companyId, catalogPartId])).rows;
  const received = await readReceiptUnits();
  assert.deepEqual(received.map(({ serial_number, provider, invoice_run_id, unit_cost, currency, order_id }) =>
    ({ serial_number, provider, invoice_run_id, unit_cost, currency, order_id })), serials.map((serial_number) => ({
    serial_number, provider: "local_direct", invoice_run_id: null, unit_cost: "237.5000", currency: "USD", order_id: order.id,
  })));
  const [first, second, held] = received;
  const issueInput = { unitId: first.id, idempotencyKey: randomUUID() };
  await assert.rejects(issueSerializedUnitForWorkorder(workorderId, issueInput, outside), { statusCode: 404 });
  const noRole = { ...context, companyRoles: new Map() };
  await assert.rejects(issueSerializedUnitForWorkorder(workorderId, issueInput, noRole), { statusCode: 404 });

  const heldResolution = await resolveSerializedUnitForWorkorder(
    workorderId, { code: createInventoryQrToken(held.id, qrOptions) }, context, { qrOptions },
  );
  assert.equal(heldResolution.eligibility.canIssue, false);
  await assert.rejects(issueSerializedUnitForWorkorder(workorderId, { ...issueInput, unitId: held.id }, context),
    { statusCode: 409 });

  const externalUnitId = randomUUID(), externalRunId = randomUUID(), externalReceiptId = randomUUID();
  await query(`insert into invoice_extraction_runs(id,company_id,location_id,created_by,document_hash,file_name,mime_type,byte_size,
    idempotency_key,status,provider,model,prompt_version)
    values($1,$2,$3,$4,$5,'qa-external.pdf','application/pdf',1,$1::uuid::text,'completed','qa','qa','qa')`,
  [externalRunId, companyId, locationId, actorId, digest(externalRunId)]);
  await query(`insert into inventory_receipts(id,company_id,location_id,invoice_run_id,created_by,idempotency_key,provider,
    provider_marker,provider_picking_external_id,status,confirmed_at)
    values($1,$2,$3,$4,$5,$1::uuid::text,'odoo','QA-ODOO-TIRE','1','confirmed',now())`,
  [externalReceiptId, companyId, locationId, externalRunId, actorId]);
  const externalLineId = randomUUID();
  await query(`insert into inventory_receipt_lines(id,company_id,receipt_id,line_index,catalog_part_id,product_external_id,
    part_number,description,quantity,uom_code,tracking_mode)
    values($1,$2,$3,0,$4,'1',$5,'QA external tire',1,'ea','serial')`,
  [externalLineId, companyId, externalReceiptId, catalogPartId, partNumber]);
  await query(`insert into inventory_serialized_units(id,company_id,location_id,receipt_id,receipt_line_id,unit_ordinal,serial_number,
    status,condition_code,custody_holder_type,custody_location_id)
    values($1,$2,$3,$4,$5,1,'QA-ODOO-TIRE','in_stock','new','inventory_location',$3)`,
  [externalUnitId, companyId, locationId, externalReceiptId, externalLineId]);
  await assert.rejects(issueSerializedUnitForWorkorder(workorderId, { ...issueInput, unitId: externalUnitId }, context), {
    code: "INVENTORY_UNIT_PROVIDER_NOT_LOCAL",
  });

  const unclassifiedReceiptId = randomUUID(), unclassifiedLineId = randomUUID(), unclassifiedUnitId = randomUUID();
  await query(`insert into inventory_receipts(id,company_id,location_id,created_by,idempotency_key,provider,provider_marker,status,confirmed_at)
    values($1,$2,$3,$4,$1::uuid::text,'local_direct','QA-UNCLASSIFIED','confirmed',now())`,
  [unclassifiedReceiptId, companyId, locationId, actorId]);
  await query(`insert into inventory_receipt_lines(id,company_id,receipt_id,line_index,catalog_part_id,product_external_id,
    part_number,description,quantity,uom_code,tracking_mode)
    values($1,$2,$3,0,$4,$4::uuid::text,$5,'QA unclassified tire without a PO',1,'ea','serial')`,
  [unclassifiedLineId, companyId, unclassifiedReceiptId, catalogPartId, partNumber]);
  await query(`insert into inventory_serialized_units(id,company_id,location_id,receipt_id,receipt_line_id,unit_ordinal,serial_number,
    status,condition_code,custody_holder_type,custody_location_id)
    values($1,$2,$3,$4,$5,1,'QA-UNCLASSIFIED','in_stock','unknown','inventory_location',$3)`,
  [unclassifiedUnitId, companyId, locationId, unclassifiedReceiptId, unclassifiedLineId]);
  const unknownResolution = await resolveSerializedUnitForWorkorder(
    workorderId, { code: createInventoryQrToken(unclassifiedUnitId, qrOptions) }, context, { qrOptions },
  );
  assert.equal(unknownResolution.eligibility.code, "INVENTORY_UNIT_NOT_AVAILABLE");
  await assert.rejects(issueSerializedUnitForWorkorder(workorderId, { ...issueInput, unitId: unclassifiedUnitId }, context), {
    code: "INVENTORY_UNIT_NOT_AVAILABLE",
  });

  await t.test("Create scanner lookup includes only the exact eligible PO unit", async () => {
    const list = (unitId, actor = context) => readAvailableSerializedUnitsForCreate({ locationId, catalogPartId, unitId }, actor);
    assert.deepEqual((await list(second.id)).units.map(({ id }) => id), [second.id]);
    for (const blockedId of [held.id, externalUnitId, unclassifiedUnitId, randomUUID()]) {
      assert.deepEqual((await list(blockedId)).units, []);
    }
    await assert.rejects(list(second.id, outside), { statusCode: 404 });
  });

  await t.test("existing workorder picker and signed QR return the exact received tires", async () => {
    const available = await readAvailableSerializedUnitsForWorkorder(workorderId, { catalogPartId }, context);
    assert.deepEqual(available.units.map(({ id }) => id), [first.id, second.id]);
    const code = createInventoryQrToken(first.id, qrOptions);
    const result = await resolveSerializedUnitForWorkorder(workorderId, { code }, context, { qrOptions });
    assert.equal(result.unit.id, first.id);
    assert.equal(result.unit.conditionCode, "unknown");
    assert.equal(result.eligibility.canIssue, true);
  });

  await t.test("issue and install are replay-safe and retain the exact receipt cost", async () => {
    const issued = await Promise.all(Array.from({ length: 2 }, () => issueSerializedUnitForWorkorder(workorderId, issueInput, context)));
    assert.deepEqual(issued.map(({ replayed }) => replayed).sort(), [false, true]);
    const { usage } = issued[0];
    assert.equal(usage.id, issued[1].usage.id);
    assert.equal(usage.status, "reserved");
    assert.equal(usage.unitId, first.id);
    assert.equal(usage.assetId, assetId);
    await assert.rejects(issueSerializedUnitForWorkorder(workorderId, { ...issueInput, unitId: second.id }, context), {
      code: "INVENTORY_UNIT_REPLAY_CONFLICT",
    });
    const pricing = await previewWorkorderPartPricing(workorderId, { usageKind: "serialized", usageId: usage.id }, context);
    assert.equal(pricing.options.batch_cost.price.unitPrice, "237.5000");
    assert.equal(pricing.options.batch_cost.price.receiptLineId, first.receipt_line_id);
    await selectWorkorderPartPrice(workorderId, {
      usageKind: "serialized", usageId: usage.id, selection: "batch_cost", expectedFingerprint: pricing.fingerprint,
      idempotencyKey: randomUUID(), reason: "QA purchase receipt cost",
    }, context);
    const install = { disposition: "installed", idempotencyKey: randomUUID() };
    const installed = await finalizeSerializedUnitForWorkorder(workorderId, usage.id, install, context);
    assert.equal(installed.usage.status, "installed_pending_approval");
    assert.equal((await finalizeSerializedUnitForWorkorder(workorderId, usage.id, install, context)).replayed, true);
    await query(`insert into local_labor_products(id,company_id,name,normalized_name,code,normalized_code,created_by_user_id,uom_code)
      values($1,$2,'QA tire installation','qa tire installation','QA-TIRE-LABOR','qa-tire-labor',$3,'hr')`,
    [laborProductId, companyId, actorId]);
    await query("update operational_workorders set status='mechanic_done', form_data=$2::jsonb where id=$1",
      [workorderId, JSON.stringify({ laborHours: "1", laborProduct: { productId: laborProductId, uomCode: "hr" } })]);
    const laborRate = await appendLaborRateVersion({
      companyId, locationId, productId: laborProductId, priceKind: "internal_cost", expectedVersion: 0,
      amount: "25.0000", currency: "USD", reason: "QA tire installation", actorId,
      idempotencyKey: randomUUID(), requestHash: digest(workorderId),
    });
    assert.equal((await saveWorkorderLaborPriceSnapshot({
      workorderId, actorId, companyIds: [companyId], locationIds: [locationId], isAdmin: true, selection: "internal_cost",
      expectedRateVersionId: laborRate.rate.id, reason: "QA tire installation",
      idempotencyKey: randomUUID(), requestHash: digest(workorderId),
    })).kind, "saved");
    await closeOperationalWorkorder(workorderId, actorId, "QA installation approved");
    assert.equal((await listWorkorderInstalledSerializedParts({ workorderId, companyId, locationId }))[0].serialNumber, first.serial_number);
    const saved = (await query(`select unit.status,unit.custody_asset_id,price.receipt_line_id,price.unit_price,price.currency,
        item.quantity_on_hand,item.quantity_reserved,
        (select count(*)::integer from inventory_stock_movements where company_id=$1 and unit_id=$2 and movement_type='issue') issue_count
      from inventory_serialized_units unit
      join workorder_part_price_snapshots price on price.company_id=unit.company_id and price.serialized_usage_id=$3
      join inventory_items item on item.company_id=unit.company_id and item.location_id=$4 and item.catalog_part_id=$5
      where unit.company_id=$1 and unit.id=$2`, [companyId, first.id, usage.id, locationId, catalogPartId])).rows[0];
    assert.deepEqual(saved, {
      status: "installed", custody_asset_id: assetId, receipt_line_id: first.receipt_line_id, unit_price: "237.5000",
      currency: "USD", quantity_on_hand: "1.000", quantity_reserved: "0.000", issue_count: 1,
    });
  });

  await t.test("Create picker, price preview and reservation agree on the remaining PO tire", async () => {
    const available = await readAvailableSerializedUnitsForCreate({ locationId, catalogPartId }, context);
    assert.deepEqual(available.units.map(({ id }) => id), [second.id]);
    assert.equal(available.units[0].pricing.options.batch_cost.price.unitPrice, "237.5000");
    const createInput = {
      companyId, locationId, assetId, createdByUserId: actorId, createdByRole: "admin", concern: "Replace another tire",
      formData: { parts: [{ catalogPartId, partNo: partNumber, qty: "1", uomCode: "ea", repairOrder: "Replace tire" }] },
      inventoryUnitSelections: [{ partIndex: 0, catalogPartId, unitIds: [second.id] }],
      inventoryPositionSelections: [],
      pricing: { parts: [{ partIndex: 0, selection: "batch_cost" }] },
    };
    const preview = await readCreatePricing(createInput);
    const created = await createOperationalWorkorder({
      ...createInput, pricing: { ...createInput.pricing, expectedFingerprint: preview.fingerprint },
    });
    const result = await listWorkorderSerializedUnitUsages({ workorderId: created.id, companyId, locationId, actorId, actorRole: "admin", limit: 10 });
    assert.deepEqual(result.map(({ unitId, status }) => ({ unitId, status })), [{ unitId: second.id, status: "reserved" }]);
  });
  assert.deepEqual(await readReceiptUnits(), received);
});
