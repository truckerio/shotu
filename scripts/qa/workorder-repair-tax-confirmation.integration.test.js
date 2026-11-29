import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { closePool, getPool } from "../../src/server/db/pool.js";
import { PERMISSION, permissionsForRole } from "../../src/server/auth/permissions.js";
import { reserveCreatedQuotationWorkorder } from "../../src/server/db/repositories/quotation-workorders.repo.js";
import { protectedWorkorderDetail, protectedWorkorderModule } from "../../src/server/modules/workorders/workorder-module-runtime.service.js";
import { seedInspectionMaintenanceBase } from "./inspection-maintenance-fixture.js";

const enabled = process.env.RUN_INSPECTION_MAINTENANCE_INTEGRATION === "1";
if (enabled) {
  const url = new URL(process.env.DATABASE_URL);
  assert.match(url.protocol, /^postgres(?:ql)?:$/);
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(url.hostname));
  assert.match(url.pathname, /^\/inspection_maintenance_test_[a-f0-9]{32}$/);
}
after(async () => { if (enabled) await closePool(); });

const confirmation = { laborTaxKind: "ordinary_repair", partsTaxKind: "replacement_parts", repairTaxConfirmed: true };
const invalidated = { laborTaxKind: "ordinary_repair" };
const digest = value => createHash("sha256").update(value).digest("hex");
const confirmationKeys = new Set(Object.keys(confirmation));

async function setup(trackingMode, form = confirmation) {
  const pool = getPool();
  const f = await seedInspectionMaintenanceBase(pool);
  const catalogPartId = randomUUID();
  await pool.query(
    `insert into parts_catalog(id,company_id,normalized_part_number,part_number,description,uom_code,tracking_mode)
      values($1,$2,'TAXPART','TAX-PART','Tax test part','ea',$3)`,
    [catalogPartId, f.companyId, trackingMode],
  );

  async function createWorkorder(formData = form, assetId = f.assetId) {
    const workorderId = randomUUID();
    await pool.query(
      `insert into operational_workorders
        (id,company_id,serial,asset_id,location_id,created_by_user_id,status,concern,form_data)
       values($1,$2,$3,$4,$5,$6,'accepted','Repair tax test',$7::jsonb)`,
      [workorderId, f.companyId, `WO-TAX-${workorderId}`, assetId, f.locationId, f.officeId, JSON.stringify(formData)],
    );
    return workorderId;
  }

  async function confirm(workorderId) {
    await pool.query("update operational_workorders set form_data=form_data || $2::jsonb where id=$1", [workorderId, JSON.stringify(confirmation)]);
  }

  async function check(workorderId, expected) {
    const { rows: [row] } = await pool.query("select form_data,progress_version from operational_workorders where id=$1", [workorderId]);
    const classified = Object.fromEntries(Object.entries(row.form_data).filter(([key]) => confirmationKeys.has(key)));
    assert.deepEqual(classified, expected);
    return Number(row.progress_version);
  }

  async function addAggregate(workorderId) {
    const usageId = randomUUID();
    await pool.query(
      `insert into workorder_aggregate_part_usages
        (id,company_id,workorder_id,location_id,catalog_part_id,quantity,uom_code,tracking_mode,repair_order,created_by_user_id,idempotency_key,request_hash)
       values($1,$2,$3,$4,$5,2,'ea','quantity','Replace the part',$6,$7,$8)`,
      [usageId, f.companyId, workorderId, f.locationId, catalogPartId, f.officeId, randomUUID(), digest(usageId)],
    );
    return usageId;
  }

  return { ...f, pool, catalogPartId, createWorkorder, confirm, check, addAggregate };
}

test("aggregate installation and consumption preserve tax while added, moved, released and adjusted usages invalidate it", { skip: !enabled }, async () => {
  const f = await setup("quantity");
  const id = await f.createWorkorder();
  const usage = await f.addAggregate(id);
  await f.check(id, invalidated);
  await f.confirm(id);
  const before = await f.check(id, confirmation);
  await f.pool.query(
    "update workorder_aggregate_part_usages set status='installed_pending_approval', pending_at=now() where id=$1", [usage],
  );
  assert.equal(await f.check(id, confirmation), before);
  await f.pool.query(
    "update workorder_aggregate_part_usages set status='consumed', consumed_at=now() where id=$1", [usage],
  );
  assert.equal(await f.check(id, confirmation), before);
  await f.pool.query("update workorder_aggregate_part_usages set adjustment_total=1 where id=$1", [usage]);
  assert.equal(await f.check(id, invalidated), before + 1);
  await f.confirm(id);
  await f.pool.query(
    "update workorder_aggregate_part_usages set status='reversed', reversed_at=now() where id=$1", [usage],
  );
  await f.check(id, invalidated);

  const next = await f.addAggregate(id);
  await f.confirm(id);
  const other = await f.createWorkorder(confirmation, null);
  const unrelated = await f.createWorkorder(confirmation, null);
  await f.pool.query("update workorder_aggregate_part_usages set workorder_id=$2 where id=$1", [next, other]);
  await f.check(id, invalidated);
  await f.check(other, invalidated);
  await f.check(unrelated, confirmation);
  await f.confirm(other);
  await f.pool.query(
    "update workorder_aggregate_part_usages set status='released',released_at=now() where id=$1", [next],
  );
  await f.check(other, invalidated);
});

async function seedSerialized(f) {
  const runId = randomUUID();
  const receiptId = randomUUID();
  const lineId = randomUUID();
  const unitId = randomUUID();
  const { pool, companyId, locationId, catalogPartId, officeId } = f;
  await pool.query(
    `insert into invoice_extraction_runs
      (id,company_id,location_id,created_by,reviewed_by,document_hash,file_name,mime_type,byte_size,idempotency_key,
       status,provider,model,prompt_version,reviewed_draft,reviewed_at)
      values($1,$2,$3,$4,$4,$5,'tax.pdf','application/pdf',1,$1::uuid::text,'reviewed','qa','qa','qa-v1','{}',now())`,
    [runId, companyId, locationId, officeId, digest(runId)],
  );
  await pool.query(
    `insert into inventory_receipts
      (id,company_id,location_id,invoice_run_id,created_by,idempotency_key,provider,provider_marker,provider_picking_name,status,confirmed_at)
      values($1,$2,$3,$4,$5,$1::uuid::text,'local',$1::uuid::text,'Tax test receipt','confirmed',now())`,
    [receiptId, companyId, locationId, runId, officeId],
  );
  await pool.query(
    `insert into inventory_receipt_lines
      (id,company_id,receipt_id,line_index,catalog_part_id,product_external_id,part_number,description,quantity,uom_code,tracking_mode)
      values($1,$2,$3,0,$4,$5,'TAX-PART','Tax test part',1,'ea','serial')`,
    [lineId, companyId, receiptId, catalogPartId, `local:${catalogPartId}`],
  );
  await pool.query(
    `insert into inventory_serialized_units
      (id,company_id,location_id,receipt_id,receipt_line_id,unit_ordinal,serial_number,status,condition_code,custody_holder_type,custody_location_id)
      values($1,$2,$3,$4,$5,1,'TAX-1','in_stock','new','inventory_location',$3)`,
    [unitId, companyId, locationId, receiptId, lineId],
  );
  return unitId;
}

test("serialized installation preserves tax while changing repair details or removing the unit invalidates it", { skip: !enabled }, async () => {
  const f = await setup("serialized");
  const workorderId = await f.createWorkorder();
  const unitId = await seedSerialized(f);
  const usage = randomUUID();
  await f.pool.query(
    `insert into workorder_serialized_part_usages
      (id,company_id,workorder_id,asset_id,location_id,unit_id,catalog_part_id,uom_code,status,repair_order,issued_by_user_id,issue_idempotency_key,issue_request_hash)
      values($1,$2,$3,$4,$5,$6,$7,'ea','reserved','Replace the part',$8,$9,$10)`,
    [usage, f.companyId, workorderId, f.assetId, f.locationId, unitId, f.catalogPartId, f.officeId, randomUUID(), digest(usage)],
  );
  await f.check(workorderId, invalidated);
  await f.confirm(workorderId);
  const before = await f.check(workorderId, confirmation);
  await f.pool.query(
    `update workorder_serialized_part_usages set status='installed_pending_approval',finalized_at=now(),
       finalized_by_user_id=$2,finalize_idempotency_key=$3,finalize_request_hash=$4 where id=$1`,
    [usage, f.officeId, randomUUID(), digest(randomUUID())],
  );
  assert.equal(await f.check(workorderId, confirmation), before);
  await f.pool.query("update workorder_serialized_part_usages set status='installed' where id=$1", [usage]);
  assert.equal(await f.check(workorderId, confirmation), before);
  await f.pool.query("update workorder_serialized_part_usages set repair_order='New repair details' where id=$1", [usage]);
  await f.check(workorderId, invalidated);
  await f.confirm(workorderId);
  await f.pool.query("update workorder_serialized_part_usages set status='removed' where id=$1", [usage]);
  await f.check(workorderId, invalidated);
});

async function stockPosition(f, quantity) {
  const { pool, companyId, locationId, catalogPartId, officeId } = f;
  const positionId = randomUUID();
  const itemId = randomUUID();
  await pool.query(
    `insert into inventory_items
      (id,company_id,location_id,catalog_part_id,normalized_part_number,part_number,description,quantity_on_hand,quantity_reserved,uom_code,source_provider,external_id)
     values($1,$2,$3,$4,'TAXPART','TAX-PART','Tax test part',$5,0,'ea','local',$6)`,
    [itemId, companyId, locationId, catalogPartId, quantity, `local:${catalogPartId}`],
  );
  await pool.query(
    `insert into inventory_positions(id,company_id,location_id,code,name,kind,usage,can_store,is_pickable,created_by)
     values($1,$2,$3,'TAX-BIN','Tax test bin','bin','storage',true,true,$4)`,
    [positionId, companyId, locationId, officeId],
  );
  await pool.query(
    `insert into inventory_position_balances(company_id,location_id,position_id,inventory_item_id,catalog_part_id,uom_code,quantity)
     values($1,$2,$3,$4,$5,'ea',$6)`,
    [companyId, locationId, positionId, itemId, catalogPartId, quantity],
  );
}

async function quoteFixture(f, frozenSource) {
  const revisionId = randomUUID();
  const repairOrder = "Replace the part";
  const part = {
    catalogPartId: f.catalogPartId, partNo: "TAX-PART", qty: "2", uomCode: "ea",
    trackingMode: "quantity", repairOrder,
  };
  return f.createWorkorder({
    ...confirmation,
    customerQuote: {
      version: 1, revisionId, plannedParts: [part],
      snapshot: {
        sourceEvidence: { kind: "draft" },
        lines: [{
          id: "part:0", type: "part", description: repairOrder, quantity: "2", unit: "ea",
          source: {
            kind: "inventory_part", id: f.catalogPartId, partsTaxKind: "replacement_parts",
            repairTaxConfirmed: true, taxPolicyVersion: "repair-tax-test", ...frozenSource,
          },
        }],
      },
    },
  });
}

async function reserveQuote(f, workorderId) {
  const client = await f.pool.connect();
  try {
    await client.query("begin");
    await reserveCreatedQuotationWorkorder(client, { companyId: f.companyId, workorderId, actorId: f.officeId });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

test("a stored Workorder Estimate exposes scoped frozen rates through protected detail and Parts reads", { skip: !enabled }, async () => {
  const f = await setup("quantity");
  const revisionId = randomUUID();
  const { catalogPartId } = f;
  const workorderId = await f.createWorkorder({
    parts: [{ partNo: "TAX-PART", catalogPartId, qty: "2", uomCode: "ea", quoteLineId: "part:0" }],
    customerQuote: {
      version: 1, revisionId,
      plannedParts: [{ catalogPartId, receiptLineId: "PRIVATE-RECEIPT" }],
      snapshot: {
        customer: { address: "PRIVATE-ADDRESS" },
        lines: [{ id: "part:0", type: "part", quantity: "2", unit: "ea", unitPrice: "40.0012", gross: "80.00",
          source: { kind: "inventory_part", id: catalogPartId, priceVersionId: "PRIVATE-VERSION" } }],
        totals: { currency: "USD" },
      },
    },
  });
  const context = { ...f.officeContext, permissions: permissionsForRole("office") };
  const frozen = {
    revisionId, currency: "USD",
    lines: [{ lineId: "part:0", type: "part", catalogPartId, quantity: "2", unit: "ea", unitPrice: "40.0012" }],
  };
  const readProtectedState = async () => (await f.pool.query(
    `select form_data, progress_version, updated_at,
      (select count(*) from customer_document_revisions where company_id=$2) as document_revisions,
      (select count(*) from workorder_part_price_snapshots where company_id=$2) as part_prices,
      (select count(*) from workorder_labor_price_snapshots where company_id=$2) as labor_prices,
      (select count(*) from workorder_aggregate_part_usages where company_id=$2) as aggregate_usages,
      (select count(*) from workorder_serialized_part_usages where company_id=$2) as serialized_usages,
      (select count(*) from inventory_items where company_id=$2) as stock_items
     from operational_workorders where id=$1 and company_id=$2`,
    [workorderId, f.companyId],
  )).rows;
  const before = await readProtectedState();
  const detail = await protectedWorkorderDetail(context, workorderId);
  assert.deepEqual(detail.quotedPrices, frozen);
  assert.doesNotMatch(JSON.stringify(detail), /PRIVATE-|customerQuote/);
  const parts = await protectedWorkorderModule(context, workorderId, "parts");
  assert.deepEqual(parts.quotedPrices, frozen);
  assert.deepEqual(parts.modules.parts.data.quotedPrices, frozen);
  await assert.rejects(protectedWorkorderDetail(f.otherTenantContext, workorderId), (error) => error.statusCode === 404);
  await assert.rejects(protectedWorkorderModule(f.otherTenantContext, workorderId, "parts"), (error) => error.statusCode === 404);
  const restrictedOffice = { ...context, permissions: new Set(context.permissions) };
  restrictedOffice.permissions.delete(PERMISSION.CUSTOMER_DOCUMENT_READ);
  assert.equal((await protectedWorkorderDetail(restrictedOffice, workorderId)).quotedPrices, undefined);
  assert.deepEqual(await readProtectedState(), before);
});

test("a quoted Workorder with unusable frozen rates exposes only their unavailable status", { skip: !enabled }, async () => {
  const f = await setup("quantity");
  const workorderId = await f.createWorkorder({
    customerQuote: { version: 1, revisionId: randomUUID(), snapshot: { customer: "PRIVATE-CUSTOMER", lines: [] } },
  });
  const context = { ...f.officeContext, permissions: permissionsForRole("office") };
  const parts = await protectedWorkorderModule(context, workorderId, "parts");
  assert.deepEqual(parts.modules.parts.data.quotedPrices, { status: "unavailable" });
  assert.deepEqual(parts.quotedPrices, parts.modules.parts.data.quotedPrices);
  assert.doesNotMatch(JSON.stringify(parts), /quotationVersion|PRIVATE-|customerQuote/);
  context.permissions.delete(PERMISSION.CUSTOMER_DOCUMENT_READ);
  assert.equal((await protectedWorkorderModule(context, workorderId, "parts")).quotedPrices, undefined);
});

for (const [label, { outsideUsage, frozenSource, available, expected }] of Object.entries({
  "exact stock with confirmed automatic Estimate": { available: 2, expected: confirmation },
  "completely unavailable stock": { available: 0, expected: invalidated },
  "partially available stock": { available: 1, expected: invalidated },
  "additional actual usage": { available: 2, outsideUsage: true, expected: invalidated },
  "unconfirmed Estimate": { available: 2, frozenSource: { repairTaxConfirmed: false }, expected: invalidated },
  "manual Estimate lacking automatic policy evidence": { available: 2, frozenSource: { taxPolicyVersion: undefined }, expected: invalidated },
  "changed frozen catalog part identity": { available: 2, frozenSource: { id: randomUUID() }, expected: invalidated },
})) {
  test(`quotation repair tax confirmation with ${label}`, { skip: !enabled }, async () => {
    const f = await setup("quantity");
    if (available) await stockPosition(f, available);
    const workorderId = await quoteFixture(f, frozenSource);
    if (outsideUsage) {
      await f.addAggregate(workorderId);
      await f.confirm(workorderId);
    }
    await reserveQuote(f, workorderId);
    await f.check(workorderId, expected);
    const demand = await f.pool.query(
      "select approval_status,quantity from workorder_part_requests where workorder_id=$1", [workorderId],
    );
    assert.deepEqual(demand.rows, available < 2 ? [{ approval_status: "approved", quantity: `${2 - available}.000` }] : []);
    const usages = await f.pool.query(
      "select quantity::text from workorder_aggregate_part_usages where workorder_id=$1", [workorderId],
    );
    assert.equal(usages.rowCount, Number(Boolean(available)) + Number(Boolean(outsideUsage)));
    assert.equal(usages.rows.reduce((sum, row) => sum + Number(row.quantity), 0), available + (outsideUsage ? 2 : 0));
  });
}
