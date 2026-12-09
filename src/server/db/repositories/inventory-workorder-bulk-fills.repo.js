import { createHash } from "node:crypto";
import { getPool } from "../pool.js";
import { InventoryError, inventoryNotFound } from "../../modules/inventory/inventory.errors.js";
import { readBulkFillEvidence, withBulkFillTransaction } from "./inventory-bulk-fills.repo.js";

const hash = (input) => createHash("sha256").update(JSON.stringify(input)).digest("hex");
const conflict = (message, code) => new InventoryError(message, { code, statusCode: 409 });
const replayConflict = () => conflict("This fill request key was already used with different details.", "INVENTORY_FILL_REPLAY_CONFLICT");

export async function createWorkorderBulkFill({ companyId, locationId, catalogPartId, actorId,
  aggregateUsageId, uomCode, quantity, occurredAt, idempotencyKey }) {
  const requestHash = hash([locationId, catalogPartId, aggregateUsageId, quantity, uomCode, occurredAt]);
  try {
    return await withBulkFillTransaction(async (client) => {
      await client.query("select pg_advisory_xact_lock(hashtextextended($1,0))",
        [`workorder-fill:${companyId}:${actorId}:${idempotencyKey}`]);
      const prior = (await client.query(`select id,request_hash from inventory_workorder_bulk_fill_events
        where company_id=$1 and actor_id=$2 and idempotency_key=$3`, [companyId, actorId, idempotencyKey])).rows[0];
      if (prior) {
        if (prior.request_hash !== requestHash) throw replayConflict();
        return { event: await readBulkFillEvidence(client, companyId, prior.id, "workorder"), replayed: true };
      }
      const source = (await client.query(`select * from inventory_workorder_bulk_fill_sources
        where company_id=$1 and location_id=$2 and catalog_part_id=$3 and aggregate_usage_id=$4`,
      [companyId, locationId, catalogPartId, aggregateUsageId])).rows[0];
      if (!source) throw inventoryNotFound();
      if (source.uom_code !== uomCode) {
        throw new InventoryError("Use the approved Workorder usage unit.", { code: "INVENTORY_FILL_UNIT_INVALID", statusCode: 422 });
      }
      // The source trigger locks and rechecks the Workorder, usage, identity,
      // occurrence window and remaining capacity in this same transaction.
      const created = (await client.query(`insert into inventory_workorder_bulk_fill_events(
        company_id,location_id,catalog_part_id,asset_id,workorder_id,aggregate_usage_id,stock_issue_id,
        quantity,uom_code,occurred_at,actor_id,idempotency_key,request_hash)
        values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) returning id`,
      [companyId, locationId, catalogPartId, source.asset_id, source.workorder_id, aggregateUsageId,
        source.stock_issue_id, quantity, uomCode, occurredAt, actorId, idempotencyKey, requestHash])).rows[0];
      return { event: await readBulkFillEvidence(client, companyId, created.id, "workorder"), replayed: false };
    });
  } catch (error) {
    if (error.constraint === "inventory_workorder_bulk_fill_capacity") {
      throw conflict("The amount exceeds the remaining approved Workorder usage.", "INVENTORY_FILL_WORKORDER_CAPACITY");
    }
    if (error.constraint === "inventory_workorder_bulk_fill_source") {
      throw conflict("Choose approved usage and a fill time between opening and approval of the Workorder.", "INVENTORY_FILL_WORKORDER_SOURCE");
    }
    throw error;
  }
}

export function voidWorkorderBulkFill({ companyId, locationId, catalogPartId, fillEventId, actorId, reason, idempotencyKey }) {
  const requestHash = hash([locationId, catalogPartId, fillEventId, reason]);
  return withBulkFillTransaction(async (client) => {
    await client.query("select pg_advisory_xact_lock(hashtextextended($1,0))",
      [`workorder-fill-void:${companyId}:${actorId}:${idempotencyKey}`]);
    const fill = (await client.query(`select aggregate_usage_id from inventory_workorder_bulk_fill_events
      where company_id=$1 and location_id=$2 and catalog_part_id=$3 and id=$4`,
    [companyId, locationId, catalogPartId, fillEventId])).rows[0];
    if (!fill) throw inventoryNotFound();
    // Serialize release of annotation capacity with new annotations and corrections.
    await client.query(`select id from workorder_aggregate_part_usages
      where company_id=$1 and id=$2 for update nowait`, [companyId, fill.aggregate_usage_id]);
    const prior = (await client.query(`select request_hash from inventory_workorder_bulk_fill_retirements
      where company_id=$1 and actor_id=$2 and idempotency_key=$3`, [companyId, actorId, idempotencyKey])).rows[0];
    if (prior) {
      if (prior.request_hash !== requestHash) throw replayConflict();
      return { event: await readBulkFillEvidence(client, companyId, fillEventId, "workorder"), replayed: true };
    }
    const inserted = await client.query(`insert into inventory_workorder_bulk_fill_retirements(
      company_id,fill_event_id,kind,reason,actor_id,idempotency_key,request_hash)
      values($1,$2,'manual_void',$3,$4,$5,$6) on conflict(company_id,fill_event_id) do nothing returning fill_event_id`,
    [companyId, fillEventId, reason, actorId, idempotencyKey, requestHash]);
    if (!inserted.rowCount) throw conflict("This fill entry has already been removed from confirmed totals.", "INVENTORY_FILL_ALREADY_VOIDED");
    return { event: await readBulkFillEvidence(client, companyId, fillEventId, "workorder"), replayed: false };
  });
}

export async function readWorkorderBulkFillOptions({ companyId, locationId, catalogPartId, search }) {
  const result = await getPool().query(`select source.aggregate_usage_id,source.workorder_id,source.workorder_serial,
    coalesce(nullif(asset.unit_no,''),nullif(asset.name,''),asset.id::text) vehicle,
    source.uom_code,source.workorder_created_at,source.consumed_at,
    source.net_quantity-coalesce(annotated.quantity,0) remaining
    from inventory_workorder_bulk_fill_sources source
    join assets asset on asset.company_id=source.company_id and asset.id=source.asset_id
    left join lateral (
      select sum(e.quantity) quantity from inventory_workorder_bulk_fill_events e
      where e.company_id=source.company_id and e.aggregate_usage_id=source.aggregate_usage_id
        and not exists(select 1 from inventory_workorder_bulk_fill_retirements r where r.company_id=e.company_id and r.fill_event_id=e.id)
    ) annotated on true
    where source.company_id=$1 and source.location_id=$2 and source.catalog_part_id=$3
      and source.net_quantity>coalesce(annotated.quantity,0)
      and ($4='' or strpos(lower(source.workorder_serial),lower($4))>0
        or strpos(lower(coalesce(asset.unit_no,'')),lower($4))>0
        or strpos(lower(coalesce(asset.name,'')),lower($4))>0)
    order by source.consumed_at desc,source.aggregate_usage_id limit 50`,
  [companyId, locationId, catalogPartId, search]);
  return { usages: result.rows.map((row) => ({
    id: row.aggregate_usage_id, workorderId: row.workorder_id, workorderSerial: row.workorder_serial,
    vehicle: row.vehicle, uomCode: row.uom_code, workorderCreatedAt: row.workorder_created_at,
    consumedAt: row.consumed_at, remaining: row.remaining,
  })) };
}
