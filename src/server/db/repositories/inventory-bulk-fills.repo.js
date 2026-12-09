import { createHash } from "node:crypto";
import { getPool } from "../pool.js";
import { InventoryError, inventoryNotFound } from "../../modules/inventory/inventory.errors.js";
import { debitAggregatePositionCost } from "./inventory-position-cost-debit.repo.js";

const hash = (input) => createHash("sha256").update(JSON.stringify(input)).digest("hex");
const conflict = (message, code = "INVENTORY_FILL_CONFLICT") => new InventoryError(message, { code, statusCode: 409 });
const reconcile = () => conflict("This stock needs position and batch reconciliation before recording the fill.", "INVENTORY_FILL_RECONCILIATION_REQUIRED");

function evidence(row) {
  return {
    id: row.id, companyId: row.company_id, locationId: row.location_id, locationName: row.location_name,
    catalogPartId: row.catalog_part_id, partNumber: row.part_number, assetId: row.asset_id,
    vehicle: row.vehicle, sourcePositionId: row.source_position_id, sourcePosition: row.source_position,
    quantity: row.quantity, uomCode: row.uom_code, occurredAt: row.occurred_at,
    createdAt: row.created_at, actorId: row.actor_id, stockIssueId: row.stock_issue_id,
    source: row.source_kind, evidenceStatus: row.evidence_status,
    ...(row.workorder_id ? { workorderId: row.workorder_id, workorderSerial: row.workorder_serial } : {}),
    ...(row.evidence_status === "needs_review" ? { retiredAt: row.retired_at, retiredReason: row.retired_reason } : {}),
    ...(row.evidence_status === "voided" ? {
      voidedAt: row.retired_at, voidReason: row.retired_reason, stockReturnId: row.stock_return_id,
    } : {}),
  };
}

const fillEvidence = `select e.*,location.name as location_name,p.part_number,
  coalesce(nullif(a.unit_no,''),nullif(a.name,''),a.id::text) as vehicle,
  position.name as source_position,w.serial as workorder_serial
  from inventory_bulk_fill_evidence e
  join locations location on location.company_id=e.company_id and location.id=e.location_id
  join parts_catalog p on p.company_id=e.company_id and p.id=e.catalog_part_id
  join assets a on a.company_id=e.company_id and a.id=e.asset_id
  left join inventory_positions position on position.company_id=e.company_id and position.id=e.source_position_id
  left join operational_workorders w on w.company_id=e.company_id and w.id=e.workorder_id and w.location_id=e.location_id`;

export async function readBulkFillEvidence(client, companyId, id, source = "standalone") {
  const result = await client.query(`${fillEvidence} where e.company_id=$1 and e.id=$2 and e.source_kind=$3`, [companyId, id, source]);
  if (!result.rows[0]) throw new Error("Fill stock evidence is missing.");
  return evidence(result.rows[0]);
}

export async function withBulkFillTransaction(command) {
  const client = await getPool().connect();
  try {
    await client.query("begin");
    await client.query("set local lock_timeout = '5s'");
    const result = await command(client);
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback").catch(() => {});
    if (["55P03", "40P01", "40001"].includes(error.code)) {
      throw new InventoryError("Stock is changing. Retry this same fill request.", {
        code: "INVENTORY_FILL_RETRY", statusCode: 503, retryable: true,
      });
    }
    throw error;
  } finally {
    client.release();
  }
}

const eligibleVehicle = "a.company_id=$1 and a.location_id=$2 and a.customer_account_id is null and lower(a.unit_type) in ('truck','tractor','vehicle','trailer','equipment')";

async function validatePart(client, input, lock = false) {
  const { companyId, locationId, catalogPartId } = input;
  const part = (await client.query(`select p.tracking_mode,p.uom_code,u.category,u.decimal_scale
    from parts_catalog p join units_of_measure u on u.code=p.uom_code
    join locations location on location.company_id=p.company_id and location.id=$2 and location.active
    where p.company_id=$1 and p.id=$3 and u.active
    ${lock ? "for no key update of p nowait for share of location,u" : ""}`,
  [companyId, locationId, catalogPartId])).rows[0];
  if (!part) throw inventoryNotFound();
  if (part.tracking_mode !== "measured_bulk" || part.category !== "liquid_volume"
    || part.uom_code !== input.uomCode || (input.quantity.split(".")[1] || "").length > part.decimal_scale) {
    throw new InventoryError("Use a measured liquid part and its canonical stock unit.", { code: "INVENTORY_FILL_UNIT_INVALID", statusCode: 422 });
  }
}
async function lockVehicle(client, { companyId, locationId, assetId }) {
  const vehicle = (await client.query(`select a.id from assets a where ${eligibleVehicle} and a.id=$3 for share`,
  [companyId, locationId, assetId])).rows[0];
  if (!vehicle) throw inventoryNotFound();
}

async function lockStock(client, { companyId, locationId, catalogPartId, sourcePositionId, uomCode }) {
  const items = await client.query(`select id from inventory_items where company_id=$1 and location_id=$2
    and catalog_part_id=$3 and uom_code=$4 and source_provider='local' for update`,
  [companyId, locationId, catalogPartId, uomCode]);
  if (items.rowCount !== 1) throw reconcile();
  const itemId = items.rows[0].id;
  const blocked = await client.query(`select 1 where exists(
    select 1 from inventory_position_reconciliation_exceptions
    where company_id=$1 and inventory_item_id=$2 and status='open'
  ) or exists(
    select 1 from part_allocations where inventory_item_id=$2 and status in ('reserved','issued')
  )`, [companyId, itemId]);
  if (blocked.rowCount) throw reconcile();
  const positions = await client.query(`select id from inventory_positions
    where company_id=$1 and location_id=$2 and id=$3 and is_active and can_store and is_pickable for update`,
  [companyId, locationId, sourcePositionId]);
  if (!positions.rowCount) throw inventoryNotFound();
  return itemId;
}

async function moveStock(client, fill, actorId, reason, itemId, direction, requestHash) {
  const outbound = direction === "issue";
  const delta = outbound ? `-${fill.quantity}` : fill.quantity;
  const item = await client.query(`update inventory_items set quantity_on_hand=quantity_on_hand+$3::numeric,updated_at=now()
    where company_id=$1 and id=$2 and quantity_on_hand+$3::numeric>=quantity_reserved returning id`,
  [fill.company_id, itemId, delta]);
  const balance = await client.query(`update inventory_position_balances set quantity=quantity+$4::numeric,version=version+1,updated_at=now()
    where company_id=$1 and position_id=$2 and inventory_item_id=$3 and quantity+$4::numeric>=quantity_reserved returning position_id`,
  [fill.company_id, fill.source_position_id, itemId, delta]);
  if (item.rowCount !== 1 || balance.rowCount !== 1) {
    throw conflict("The selected stock position has insufficient available quantity.", "INVENTORY_FILL_INSUFFICIENT_STOCK");
  }

  const movementKey = `bulk-fill:${fill.id}:${direction}`;
  await client.query(`insert into inventory_stock_movements(
    company_id,location_id,catalog_part_id,movement_type,quantity_delta,uom_code,actor_id,reason,idempotency_key,fill_event_id,asset_id)
    values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
  [fill.company_id, fill.location_id, fill.catalog_part_id, direction, delta, fill.uom_code,
    actorId, reason, movementKey, fill.id, fill.asset_id]);
  const operation = (await client.query(`insert into inventory_position_operations(
    company_id,location_id,actor_id,command_type,idempotency_key,request_hash,reason,fill_event_id)
    values($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
  [fill.company_id, fill.location_id, actorId, `fill_${direction}`, movementKey, requestHash, reason, fill.id])).rows[0];
  await client.query(`insert into inventory_position_movements(
    company_id,operation_id,location_id,catalog_part_id,uom_code,quantity,from_position_id,to_position_id)
    values($1,$2,$3,$4,$5,$6,$7,$8)`,
  [fill.company_id, operation.id, fill.location_id, fill.catalog_part_id, fill.uom_code, fill.quantity,
    outbound ? fill.source_position_id : null, outbound ? null : fill.source_position_id]);
}

async function storeCostDebits(client, fill) {
  const allocations = await debitAggregatePositionCost(client, {
    companyId: fill.company_id, locationId: fill.location_id, catalogPartId: fill.catalog_part_id,
    uomCode: fill.uom_code, positionId: fill.source_position_id, quantity: fill.quantity,
  });
  if (!allocations?.length) throw reconcile();
  for (const allocation of allocations) {
    await client.query(`insert into inventory_bulk_fill_cost_allocations(
      company_id,fill_event_id,cost_layer_id,cost_revision_id,quantity,unit_cost,currency,cost_source)
      values($1,$2,$3,$4,$5,$6,$7,$8)`,
    [fill.company_id, fill.id, allocation.cost_layer_id, allocation.revision_id, allocation.quantity,
      allocation.unit_cost, allocation.currency, allocation.cost_source || "unknown"]);
  }
}

async function restoreCostDebits(client, fill) {
  const allocations = await client.query(`select allocation.* from inventory_bulk_fill_cost_allocations allocation
    join inventory_aggregate_cost_layers layer
      on layer.company_id=allocation.company_id and layer.id=allocation.cost_layer_id
    where allocation.company_id=$1 and allocation.fill_event_id=$2
    order by layer.received_at,layer.id for update of layer`, [fill.company_id, fill.id]);
  if ((await client.query(`select coalesce(sum(quantity),0)=$3::numeric as complete
    from inventory_bulk_fill_cost_allocations where company_id=$1 and fill_event_id=$2`,
  [fill.company_id, fill.id, fill.quantity])).rows[0]?.complete !== true) throw reconcile();
  for (const allocation of allocations.rows) {
    const layer = await client.query(`update inventory_aggregate_cost_layers
      set quantity_on_hand=quantity_on_hand+$3::numeric,version=version+1,updated_at=now()
      where company_id=$1 and id=$2 and location_id=$4 and catalog_part_id=$5 and uom_code=$6 returning id`,
    [fill.company_id, allocation.cost_layer_id, allocation.quantity, fill.location_id, fill.catalog_part_id, fill.uom_code]);
    if (layer.rowCount !== 1) throw reconcile();
    await client.query(`insert into inventory_aggregate_cost_layer_positions(
      company_id,cost_layer_id,location_id,position_id,quantity_on_hand)
      values($1,$2,$3,$4,$5)
      on conflict(company_id,cost_layer_id,position_id) do update set
      quantity_on_hand=inventory_aggregate_cost_layer_positions.quantity_on_hand+excluded.quantity_on_hand,
      version=inventory_aggregate_cost_layer_positions.version+1,updated_at=now()`,
    [fill.company_id, allocation.cost_layer_id, fill.location_id, fill.source_position_id, allocation.quantity]);
  }
}

export function createBulkFill(input) {
  const { companyId, locationId, catalogPartId, assetId, sourcePositionId, quantity, uomCode, occurredAt, actorId, idempotencyKey } = input;
  const requestHash = hash([locationId, catalogPartId, assetId, sourcePositionId, quantity, uomCode, occurredAt]);
  return withBulkFillTransaction(async (client) => {
    await client.query("select pg_advisory_xact_lock(hashtextextended($1,0))", [`bulk-fill:${companyId}:${actorId}:${idempotencyKey}`]);
    const prior = (await client.query(`select id,request_hash from inventory_bulk_fill_events
      where company_id=$1 and actor_id=$2 and idempotency_key=$3`, [companyId, actorId, idempotencyKey])).rows[0];
    if (prior) {
      if (prior.request_hash !== requestHash) throw conflict("This fill request key was already used with different details.", "INVENTORY_FILL_REPLAY_CONFLICT");
      return { event: await readBulkFillEvidence(client, companyId, prior.id), replayed: true };
    }
    await validatePart(client, input);
    const itemId = await lockStock(client, input);
    // Stock movements update the catalog UOM lock. Take that lock once
    // before posting and fail promptly if a catalog-first command holds it.
    await validatePart(client, input, true);
    await lockVehicle(client, input);
    const fill = (await client.query(`insert into inventory_bulk_fill_events(
      company_id,location_id,catalog_part_id,asset_id,source_position_id,quantity,uom_code,occurred_at,actor_id,idempotency_key,request_hash)
      values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning *`,
    [companyId, locationId, catalogPartId, assetId, sourcePositionId, quantity, uomCode, occurredAt, actorId, idempotencyKey, requestHash])).rows[0];
    await moveStock(client, fill, actorId, "Standalone bulk liquid fill", itemId, "issue", requestHash);
    await storeCostDebits(client, fill);
    return { event: await readBulkFillEvidence(client, companyId, fill.id), replayed: false };
  });
}

export function voidBulkFill(input) {
  const { companyId, locationId, catalogPartId, fillEventId, actorId, idempotencyKey, reason } = input;
  const requestHash = hash([locationId, catalogPartId, fillEventId, reason]);
  return withBulkFillTransaction(async (client) => {
    await client.query("select pg_advisory_xact_lock(hashtextextended($1,0))", [`bulk-fill-void:${companyId}:${actorId}:${idempotencyKey}`]);
    const fill = (await client.query(`select * from inventory_bulk_fill_events
      where company_id=$1 and location_id=$2 and catalog_part_id=$3 and id=$4 for update`,
    [companyId, locationId, catalogPartId, fillEventId])).rows[0];
    if (!fill) throw inventoryNotFound();
    const usedKey = (await client.query(`select request_hash from inventory_bulk_fill_voids
      where company_id=$1 and actor_id=$2 and idempotency_key=$3`, [companyId, actorId, idempotencyKey])).rows[0];
    if (usedKey) {
      if (usedKey.request_hash !== requestHash) throw conflict("This correction request key was already used with different details.", "INVENTORY_FILL_REPLAY_CONFLICT");
      return { event: await readBulkFillEvidence(client, companyId, fill.id), replayed: true };
    }
    const prior = await client.query("select 1 from inventory_bulk_fill_voids where company_id=$1 and fill_event_id=$2", [companyId, fill.id]);
    if (prior.rowCount) throw conflict("This fill is already voided.", "INVENTORY_FILL_ALREADY_VOIDED");
    await client.query(`insert into inventory_bulk_fill_voids(company_id,fill_event_id,actor_id,idempotency_key,request_hash,reason)
      values($1,$2,$3,$4,$5,$6)`, [companyId, fill.id, actorId, idempotencyKey, requestHash, reason]);
    const itemId = await lockStock(client, {
      companyId, locationId, catalogPartId, sourcePositionId: fill.source_position_id, uomCode: fill.uom_code,
    });
    const currentScope = await client.query(`select p.id from parts_catalog p
      join locations location on location.company_id=p.company_id and location.id=$3 and location.active
      where p.company_id=$1 and p.id=$2 for no key update of p nowait for share of location`,
    [companyId, catalogPartId, locationId]);
    if (!currentScope.rowCount) throw inventoryNotFound();
    await moveStock(client, fill, actorId, reason, itemId, "return", requestHash);
    await restoreCostDebits(client, fill);
    return { event: await readBulkFillEvidence(client, companyId, fill.id), replayed: false };
  });
}

export async function listBulkFills(input) {
  const { companyId, locationId, catalogPartId, fillEventId, assetId, from, to, timezone, page,
    activeOnly, uomCode, includeWorkorder = false, source } = input;
  const result = await getPool().query(`with scoped as not materialized (
    ${fillEvidence}
    where e.company_id=$1 and e.location_id=$2 and ($3::uuid is null or e.catalog_part_id=$3)
      and ($4::uuid is null or e.id=$4) and ($5::uuid is null or e.asset_id=$5)
      and ($6::date is null or e.occurred_at>=($6::date::timestamp at time zone $8))
      and ($7::date is null or e.occurred_at<(($7::date+1)::timestamp at time zone $8))
      and ($11::text is null or e.uom_code=$11)
      and ($12::boolean or e.source_kind='standalone')
      and ($13::text is null or e.source_kind=$13)
  ), page_rows as (
    select * from scoped where not $10::boolean or evidence_status='confirmed'
    order by occurred_at desc,id desc,source_kind limit 26 offset $9
  )
  select page_rows.*,review.needs_review from
    (select exists(select 1 from scoped where evidence_status='needs_review') needs_review) review
    left join page_rows on true
  order by occurred_at desc,id desc,source_kind`,
  [companyId, locationId, catalogPartId || null, fillEventId || null, assetId || null, from || null,
    to || null, timezone, (page-1)*25, Boolean(activeOnly), uomCode || null, includeWorkorder, source || null]);
  const rows = result.rows.filter((row) => row.id);
  return { items: rows.slice(0,25).map(evidence), page, hasMore: rows.length === 26, needsReview: Boolean(result.rows[0]?.needs_review) };
}

export async function readBulkFillOptions({ companyId, locationId, catalogPartId, search }) {
  const parts = await getPool().query(`select p.uom_code from parts_catalog p join units_of_measure u on u.code=p.uom_code
    where p.company_id=$1 and p.id=$2 and p.tracking_mode='measured_bulk' and u.category='liquid_volume' and u.active`,
  [companyId, catalogPartId]);
  if (!parts.rowCount) throw inventoryNotFound();
  const uomCode = parts.rows[0].uom_code;
  const [positions, vehicles] = await Promise.all([
    getPool().query(`select position.id,position.name,position.code,b.quantity-b.quantity_reserved as available
      from inventory_position_balances b join inventory_positions position
        on position.company_id=b.company_id and position.id=b.position_id
      join inventory_items item on item.company_id=b.company_id and item.id=b.inventory_item_id and item.source_provider='local'
      where b.company_id=$1 and b.location_id=$2 and b.catalog_part_id=$3 and b.uom_code=$4 and b.quantity>b.quantity_reserved
        and position.is_active and position.can_store and position.is_pickable
      order by position.name,position.id`, [companyId, locationId, catalogPartId, uomCode]),
    getPool().query(`select a.id,coalesce(nullif(a.unit_no,''),nullif(a.name,''),a.id::text) label,a.vin
      from assets a where ${eligibleVehicle}
        and (position(lower($3) in lower(coalesce(a.unit_no,'')))>0
          or position(lower($3) in lower(coalesce(a.name,'')))>0
          or position(lower($3) in lower(coalesce(a.vin,'')))>0 or $3='')
      order by a.unit_no,a.name,a.id limit 50`, [companyId, locationId, search]),
  ]);
  return { uomCode, positions: positions.rows, vehicles: vehicles.rows };
}
