const quantity=(value)=>Number(Number(value||0).toFixed(3));

// The caller holds the inventory item and physical position locks and must roll
// back its transaction when exact positioned batch quantity cannot be debited.
export async function debitAggregatePositionCost(client,{companyId,locationId,catalogPartId,uomCode,positionId,quantity:requested}){
  let remaining=quantity(requested);
  const allocations=[];
  const rows=(await client.query(`select placement.cost_layer_id,placement.quantity_on_hand placement_quantity,
      placement.quantity_reserved placement_reserved,layer.quantity_on_hand layer_quantity,
      layer.quantity_reserved layer_reserved,layer.received_at,
      revision.id revision_id,coalesce(revision.unit_cost,line.unit_cost,layer.unit_cost) unit_cost,
      coalesce(revision.currency,line.currency,layer.currency) currency,
      case when revision.id is not null then 'manual_correction' else coalesce(line.cost_source,layer.cost_source) end cost_source
    from inventory_aggregate_cost_layer_positions placement
    join inventory_aggregate_cost_layers layer on layer.company_id=placement.company_id and layer.id=placement.cost_layer_id
    left join inventory_receipt_lines line on line.company_id=layer.company_id and line.id=layer.receipt_line_id
    left join lateral (select correction.* from inventory_aggregate_cost_layer_revisions correction
      where correction.company_id=layer.company_id and correction.cost_layer_id=layer.id
      order by correction.version desc limit 1) revision on true
    where placement.company_id=$1 and placement.location_id=$2 and placement.position_id=$3
      and layer.location_id=$2 and layer.catalog_part_id=$4 and layer.uom_code=$5
      and placement.quantity_on_hand>placement.quantity_reserved
    order by layer.received_at,layer.id for update of placement,layer`,
   [companyId,locationId,positionId,catalogPartId,uomCode])).rows;
  for(const row of rows){
   const available=Math.min(quantity(row.placement_quantity)-quantity(row.placement_reserved),quantity(row.layer_quantity)-quantity(row.layer_reserved));
   const take=quantity(Math.min(available,remaining));if(take<=0)continue;
   const layer=await client.query(`update inventory_aggregate_cost_layers set quantity_on_hand=quantity_on_hand-$3,
      version=version+1,updated_at=now() where company_id=$1 and id=$2 and quantity_on_hand-quantity_reserved >= $3 returning id`,
    [companyId,row.cost_layer_id,take]);
   const placement=await client.query(`update inventory_aggregate_cost_layer_positions set quantity_on_hand=quantity_on_hand-$4,
      version=version+1,updated_at=now() where company_id=$1 and cost_layer_id=$2 and position_id=$3
      and quantity_on_hand-quantity_reserved >= $4 returning cost_layer_id`,
    [companyId,row.cost_layer_id,positionId,take]);
   if(!layer.rows[0]||!placement.rows[0])return null;
   allocations.push({...row,quantity:take});
   remaining=quantity(remaining-take);
   if(remaining<=0)break;
  }
  return remaining===0 ? allocations : null;
}
