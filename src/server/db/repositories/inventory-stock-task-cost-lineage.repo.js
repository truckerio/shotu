import { InventoryError } from '../../modules/inventory/inventory.errors.js';

const quantity=(value)=>Number(Number(value||0).toFixed(3));
const reconciliationRequired=(message='This stock task has no exact batch-cost lineage. Reconcile its batch placement before continuing.')=>
  new InventoryError(message,{code:'INVENTORY_TASK_COST_RECONCILIATION_REQUIRED',statusCode:409});

export async function allocateAggregateStockTaskCost(client,{task,removals}){
 let ordinal=0;const snapshots=[];
 for(const removal of removals){
  let remaining=quantity(removal.quantity);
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
   [task.company_id,task.location_id,removal.positionId,task.catalog_part_id,task.uom_code])).rows;
  for(const row of rows){
   const available=Math.min(quantity(row.placement_quantity)-quantity(row.placement_reserved),quantity(row.layer_quantity)-quantity(row.layer_reserved));
   const take=quantity(Math.min(available,remaining));if(take<=0)continue;
   const layer=await client.query(`update inventory_aggregate_cost_layers set quantity_on_hand=quantity_on_hand-$3,
      version=version+1,updated_at=now() where company_id=$1 and id=$2 and quantity_on_hand-quantity_reserved >= $3 returning id`,
    [task.company_id,row.cost_layer_id,take]);
   const placement=await client.query(`update inventory_aggregate_cost_layer_positions set quantity_on_hand=quantity_on_hand-$4,
      version=version+1,updated_at=now() where company_id=$1 and cost_layer_id=$2 and position_id=$3
      and quantity_on_hand-quantity_reserved >= $4 returning cost_layer_id`,
    [task.company_id,row.cost_layer_id,removal.positionId,take]);
   if(!layer.rows[0]||!placement.rows[0])throw reconciliationRequired('Batch cost changed while this stock task was starting. Refresh and reconcile before retrying.');
   ordinal+=1;
   const held=task.kind==='damage';
   const allocation=(await client.query(`insert into inventory_stock_task_cost_allocations(
      company_id,task_id,allocation_ordinal,source_cost_layer_id,source_cost_revision_id,source_position_id,
      source_received_at,dispatched_quantity,pending_quantity,held_quantity,unit_cost,currency,cost_source)
      values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) returning id`,
    [task.company_id,task.id,ordinal,row.cost_layer_id,row.revision_id,removal.positionId,row.received_at,take,
     held?0:take,held?take:0,row.unit_cost,row.currency,row.cost_source||'unknown'])).rows[0];
   if(held)await client.query(`insert into inventory_stock_task_cost_holds(company_id,allocation_id,held_task_id,quantity)
     values($1,$2,$3,$4)`,[task.company_id,allocation.id,task.id,take]);
   snapshots.push({allocationId:allocation.id,costLayerId:row.cost_layer_id,costRevisionId:row.revision_id||null,
    sourcePositionId:removal.positionId,quantity:String(take),unitCost:row.unit_cost===null?null:String(row.unit_cost),
    currency:row.currency||null,costSource:row.cost_source||'unknown',receivedAt:row.received_at});
   remaining=quantity(remaining-take);if(remaining<=0)break;
  }
  if(remaining>0)throw reconciliationRequired('Exact batch placement is lower than the selected stock quantity. Reconcile batch placement before starting this task.');
 }
 return snapshots;
}

async function createDerivedLayer(client,{allocation,locationId,positionId,take,disposition}){
 const layer=(await client.query(`insert into inventory_aggregate_cost_layers(
    company_id,location_id,catalog_part_id,source_kind,received_quantity,quantity_on_hand,uom_code,
    unit_cost,currency,cost_source,received_at)
   select allocation.company_id,$2,task.catalog_part_id,'stock_task',$3,$3,task.uom_code,
     allocation.unit_cost,allocation.currency,allocation.cost_source,allocation.source_received_at
   from inventory_stock_task_cost_allocations allocation
   join inventory_stock_tasks task on task.company_id=allocation.company_id and task.id=allocation.task_id
   where allocation.company_id=$1 and allocation.id=$4 returning id`,
  [allocation.company_id,locationId,take,allocation.id])).rows[0];
 if(!layer)throw reconciliationRequired();
 await client.query(`insert into inventory_aggregate_cost_layer_positions(
   company_id,cost_layer_id,location_id,position_id,quantity_on_hand) values($1,$2,$3,$4,$5)`,
  [allocation.company_id,layer.id,locationId,positionId,take]);
 await client.query(`insert into inventory_stock_task_cost_receipts(company_id,allocation_id,cost_layer_id,position_id,disposition,quantity)
   values($1,$2,$3,$4,$5,$6)`,[allocation.company_id,allocation.id,layer.id,positionId,disposition,take]);
}

async function lockedAllocations(client,companyId,taskId,held=false){
 if(held)return (await client.query(`select allocation.*,hold.quantity hold_task_quantity
   from inventory_stock_task_cost_holds hold join inventory_stock_task_cost_allocations allocation
     on allocation.company_id=hold.company_id and allocation.id=hold.allocation_id
   where hold.company_id=$1 and hold.held_task_id=$2 and hold.quantity>0
   order by allocation.allocation_ordinal,allocation.id for update of hold,allocation`,[companyId,taskId])).rows;
 return (await client.query(`select allocation.* from inventory_stock_task_cost_allocations allocation
   where allocation.company_id=$1 and allocation.task_id=$2 and allocation.pending_quantity>0
   order by allocation.allocation_ordinal,allocation.id for update`,[companyId,taskId])).rows;
}

export async function settleAggregateTransferCost(client,{task,quantity:requested,locationId,positionId,disposition,heldTaskId=null}){
 const allocations=await lockedAllocations(client,task.company_id,task.id,false);
 if(!allocations.length)throw reconciliationRequired();
 let remaining=quantity(requested);
 for(const allocation of allocations){
  const take=quantity(Math.min(quantity(allocation.pending_quantity),remaining));if(take<=0)continue;
  const column=disposition==='received'?'available_quantity':disposition==='returned'?'returned_quantity':disposition==='damaged'?'held_quantity':'lost_quantity';
  await client.query(`update inventory_stock_task_cost_allocations set pending_quantity=pending_quantity-$3,
    ${column}=${column}+$3,updated_at=now() where company_id=$1 and id=$2`,[task.company_id,allocation.id,take]);
  if(disposition==='damaged')await client.query(`insert into inventory_stock_task_cost_holds(company_id,allocation_id,held_task_id,quantity)
    values($1,$2,$3,$4) on conflict(company_id,allocation_id,held_task_id) do update set
      quantity=inventory_stock_task_cost_holds.quantity+excluded.quantity,updated_at=now()`,
   [task.company_id,allocation.id,heldTaskId,take]);
  if(disposition==='received'||disposition==='returned')await createDerivedLayer(client,{allocation,locationId,positionId,take,disposition});
  remaining=quantity(remaining-take);if(remaining<=0)break;
 }
 if(remaining>0)throw reconciliationRequired('Recorded in-transit batch cost is lower than the quantity being completed. Reconcile this transfer before continuing.');
}

export async function settleAggregateDamageCost(client,{task,quantity:requested,locationId,positionId,disposition}){
 const allocations=await lockedAllocations(client,task.company_id,task.id,true);
 if(!allocations.length)throw reconciliationRequired();
 let remaining=quantity(requested);
 for(const allocation of allocations){
  const take=quantity(Math.min(quantity(allocation.hold_task_quantity),remaining));if(take<=0)continue;
  const column=disposition==='released'?'available_quantity':'scrapped_quantity';
  await client.query(`update inventory_stock_task_cost_allocations set held_quantity=held_quantity-$3,
    ${column}=${column}+$3,updated_at=now() where company_id=$1 and id=$2`,[task.company_id,allocation.id,take]);
  await client.query(`update inventory_stock_task_cost_holds set quantity=quantity-$4,updated_at=now()
    where company_id=$1 and allocation_id=$2 and held_task_id=$3 and quantity >= $4`,[task.company_id,allocation.id,task.id,take]);
  if(disposition==='released')await createDerivedLayer(client,{allocation,locationId,positionId,take,disposition});
  remaining=quantity(remaining-take);if(remaining<=0)break;
 }
 if(remaining>0)throw reconciliationRequired('Held batch cost is lower than the damage quantity. Reconcile this task before disposition.');
}
