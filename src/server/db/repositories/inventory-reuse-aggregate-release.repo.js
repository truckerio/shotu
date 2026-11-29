import { createHash, randomUUID } from "node:crypto";

const digest = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export async function returnAggregateTakeoffToPosition(client, input) {
  const part = await client.query(`select normalized_part_number,part_number,description,tracking_mode,uom_code
    from parts_catalog where company_id=$1 and id=$2 for share`,[input.companyId,input.catalogPartId]);
  const catalog = part.rows[0];
  if (!catalog || !["quantity","measured_bulk"].includes(catalog.tracking_mode) || catalog.uom_code !== input.uomCode) {
    const error = new Error("The take-off catalog identity changed before release.");
    error.code = "INVENTORY_REUSE_TRACKING_CHANGED";
    throw error;
  }
  let item = await client.query(`select id from inventory_items where company_id=$1 and location_id=$2
    and catalog_part_id=$3 and uom_code=$4 and source_provider='local' order by updated_at desc,id limit 1 for update`,
  [input.companyId,input.locationId,input.catalogPartId,input.uomCode]);
  if (!item.rows[0]) {
    await client.query(`insert into inventory_items(company_id,location_id,catalog_part_id,normalized_part_number,part_number,description,quantity_on_hand,quantity_reserved,uom_code,source_provider,external_id,last_seen_at,updated_at)
      values($1,$2,$3,$4,$5,$6,0,0,$7,'local',$8,now(),now()) on conflict do nothing`,
    [input.companyId,input.locationId,input.catalogPartId,catalog.normalized_part_number,catalog.part_number,catalog.description,input.uomCode,`reuse-return:${input.catalogPartId}:${input.locationId}:${input.uomCode}`]);
    item = await client.query(`select id from inventory_items where company_id=$1 and location_id=$2
      and catalog_part_id=$3 and uom_code=$4 and source_provider='local' order by updated_at desc,id limit 1 for update`,
    [input.companyId,input.locationId,input.catalogPartId,input.uomCode]);
  }
  if (!item.rows[0]) throw new Error("Matching local stock balance is missing for aggregate take-off release.");
  const target = await client.query(`select id from inventory_positions where company_id=$1 and location_id=$2 and id=$3
    and is_active and usage='storage' and can_store and is_pickable and system_key is null for update`,
  [input.companyId,input.locationId,input.targetPositionId]);
  if (!target.rows[0]) {
    const error = new Error("Reuse release target position is not eligible.");
    error.code = "INVENTORY_REUSE_POSITION_INVALID";
    throw error;
  }
  await client.query(`update inventory_items set quantity_on_hand=quantity_on_hand+$2,updated_at=now() where id=$1`,[item.rows[0].id,input.quantity]);
  await client.query(`insert into inventory_stock_movements(company_id,location_id,catalog_part_id,movement_type,quantity_delta,uom_code,actor_id,reason,idempotency_key,workorder_id,asset_id,takeoff_item_id,unit_id,usage_id)
    values($1,$2,$3,'return',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
  [input.companyId,input.locationId,input.catalogPartId,input.quantity,input.uomCode,input.actorId,input.reason,`reuse-release:${input.caseId}`,input.workorderId,input.assetId,input.takeoffItemId,input.unitId,input.usageId]);
  const operationId = randomUUID();
  await client.query(`insert into inventory_position_operations(id,company_id,location_id,actor_id,command_type,idempotency_key,request_hash,reason,workorder_id)
    values($1,$2,$3,$4,'reuse_release',$5,$6,$7,$8)`,
  [operationId,input.companyId,input.locationId,input.actorId,`position:reuse-release:${input.caseId}`,digest({caseId:input.caseId,takeoffItemId:input.takeoffItemId,targetPositionId:input.targetPositionId,quantity:input.quantity}),input.reason,input.workorderId]);
  await client.query(`insert into inventory_position_balances(company_id,location_id,position_id,inventory_item_id,catalog_part_id,uom_code,quantity)
    values($1,$2,$3,$4,$5,$6,$7)
    on conflict(company_id,position_id,inventory_item_id) do update set quantity=inventory_position_balances.quantity+excluded.quantity,version=inventory_position_balances.version+1,updated_at=now()`,
  [input.companyId,input.locationId,input.targetPositionId,item.rows[0].id,input.catalogPartId,input.uomCode,input.quantity]);
  await client.query(`insert into inventory_position_movements(operation_id,company_id,location_id,catalog_part_id,uom_code,quantity,to_position_id)
    values($1,$2,$3,$4,$5,$6,$7)`,[operationId,input.companyId,input.locationId,input.catalogPartId,input.uomCode,input.quantity,input.targetPositionId]);
  const layer=await client.query(`insert into inventory_aggregate_cost_layers(company_id,location_id,catalog_part_id,source_kind,received_quantity,quantity_on_hand,uom_code,unit_cost,currency,cost_source,received_at)
    values($1,$2,$3,'reuse_return',$4,$4,$5,null,null,'unknown',now()) returning id`,
  [input.companyId,input.locationId,input.catalogPartId,input.quantity,input.uomCode]);
  await client.query(`insert into inventory_aggregate_cost_layer_positions(company_id,cost_layer_id,location_id,position_id,quantity_on_hand)
    values($1,$2,$3,$4,$5)`,[input.companyId,layer.rows[0].id,input.locationId,input.targetPositionId,input.quantity]);
  return operationId;
}
