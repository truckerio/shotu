const quantity=(value)=>Number(Number(value||0).toFixed(3));

async function recordAllocation(client,{companyId,operationId,countLineId,ordinal,costLayerId,costRevisionId=null,quantityDelta,unitCost,currency,costSource}){
 await client.query(`insert into inventory_position_count_cost_allocations(
   company_id,operation_id,count_line_id,allocation_ordinal,cost_layer_id,cost_revision_id,quantity_delta,
   unit_cost,currency,cost_source) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
 [companyId,operationId,countLineId,ordinal,costLayerId,costRevisionId,quantityDelta,unitCost,currency,costSource]);
}

export async function applyPositionCountCostCorrection(client,{companyId,locationId,positionId,countLineId,
 inventoryItemId,catalogPartId,uomCode,expectedQuantity,delta,operationId}){
 const adjustment=quantity(delta);if(adjustment===0)return{kind:'unchanged'};
 const state=(await client.query(`select item.quantity_on_hand,
   (select coalesce(sum(layer.quantity_on_hand),0) from inventory_aggregate_cost_layers layer
     where layer.company_id=item.company_id and layer.location_id=item.location_id
       and layer.catalog_part_id=item.catalog_part_id and layer.uom_code=item.uom_code) cost_quantity,
   (select coalesce(sum(placement.quantity_on_hand),0)
     from inventory_aggregate_cost_layer_positions placement
     join inventory_aggregate_cost_layers layer
       on layer.company_id=placement.company_id and layer.id=placement.cost_layer_id
     where placement.company_id=item.company_id and placement.location_id=item.location_id
       and placement.position_id=$3 and layer.catalog_part_id=item.catalog_part_id
       and layer.uom_code=item.uom_code) positioned_cost_quantity
  from inventory_items item where item.company_id=$1 and item.id=$2`,
 [companyId,inventoryItemId,positionId])).rows[0];
 if(!state||quantity(state.quantity_on_hand)!==quantity(state.cost_quantity)
   ||quantity(expectedQuantity)!==quantity(state.positioned_cost_quantity))return{kind:'reconciliation_required'};
 if(adjustment>0){
  const layer=(await client.query(`insert into inventory_aggregate_cost_layers(
    company_id,location_id,catalog_part_id,source_kind,received_quantity,quantity_on_hand,
    uom_code,cost_source,received_at)
   values($1,$2,$3,'position_count',$4,$4,$5,'position_count',now()) returning id`,
  [companyId,locationId,catalogPartId,adjustment,uomCode])).rows[0];
  await client.query(`insert into inventory_aggregate_cost_layer_positions(
    company_id,cost_layer_id,location_id,position_id,quantity_on_hand)
   values($1,$2,$3,$4,$5)`,[companyId,layer.id,locationId,positionId,adjustment]);
  await recordAllocation(client,{companyId,operationId,countLineId,ordinal:1,costLayerId:layer.id,
   quantityDelta:adjustment,unitCost:null,currency:null,costSource:'position_count'});
  return{kind:'adjusted'};
 }
 let remaining=quantity(-adjustment),ordinal=0;
 const layers=(await client.query(`select placement.cost_layer_id,
    placement.quantity_on_hand placement_quantity,placement.quantity_reserved placement_reserved,
    layer.quantity_on_hand layer_quantity,layer.quantity_reserved layer_reserved,
    revision.id revision_id,coalesce(revision.unit_cost,line.unit_cost,layer.unit_cost) unit_cost,
    coalesce(revision.currency,line.currency,layer.currency) currency,
    case when revision.id is not null then 'manual_correction' else coalesce(line.cost_source,layer.cost_source) end cost_source
   from inventory_aggregate_cost_layer_positions placement
   join inventory_aggregate_cost_layers layer
     on layer.company_id=placement.company_id and layer.id=placement.cost_layer_id
   left join inventory_receipt_lines line
     on line.company_id=layer.company_id and line.id=layer.receipt_line_id
   left join lateral(select correction.* from inventory_aggregate_cost_layer_revisions correction
     where correction.company_id=layer.company_id and correction.cost_layer_id=layer.id
     order by correction.version desc limit 1)revision on true
   where placement.company_id=$1 and placement.location_id=$2 and placement.position_id=$3
     and layer.location_id=$2 and layer.catalog_part_id=$4 and layer.uom_code=$5
     and placement.quantity_on_hand>placement.quantity_reserved
   order by layer.received_at,layer.id for update of placement,layer nowait`,
  [companyId,locationId,positionId,catalogPartId,uomCode])).rows;
 for(const layer of layers){
  const available=Math.min(quantity(layer.placement_quantity)-quantity(layer.placement_reserved),
   quantity(layer.layer_quantity)-quantity(layer.layer_reserved));
  const take=quantity(Math.min(Math.max(available,0),remaining));if(take<=0)continue;
  const reducedLayer=await client.query(`update inventory_aggregate_cost_layers
    set quantity_on_hand=quantity_on_hand-$3,version=version+1,updated_at=now()
    where company_id=$1 and id=$2 and quantity_on_hand-quantity_reserved >= $3 returning id`,
   [companyId,layer.cost_layer_id,take]);
  const reducedPlacement=await client.query(`update inventory_aggregate_cost_layer_positions
    set quantity_on_hand=quantity_on_hand-$4,version=version+1,updated_at=now()
    where company_id=$1 and cost_layer_id=$2 and position_id=$3
      and quantity_on_hand-quantity_reserved >= $4 returning cost_layer_id`,
   [companyId,layer.cost_layer_id,positionId,take]);
  if(!reducedLayer.rows[0]||!reducedPlacement.rows[0])return{kind:'reconciliation_required'};
  ordinal+=1;
  await recordAllocation(client,{companyId,operationId,countLineId,ordinal,costLayerId:layer.cost_layer_id,
   costRevisionId:layer.revision_id,quantityDelta:-take,unitCost:layer.unit_cost,currency:layer.currency,costSource:layer.cost_source||'unknown'});
  remaining=quantity(remaining-take);if(remaining<=0)break;
 }
 return remaining>0?{kind:'reconciliation_required'}:{kind:'adjusted'};
}
