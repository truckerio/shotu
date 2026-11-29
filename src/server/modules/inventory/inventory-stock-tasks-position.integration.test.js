import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after,test } from "node:test";
import { closePool,getPool,query } from "../../db/pool.js";
import { receiveDirectInventory } from "./direct-inventory-receipt.service.js";
import { getInventoryReports } from "./inventory-reports.service.js";
import { getStockTask,getStockTaskSnapshot,postStockTask } from "./inventory-stock-tasks.service.js";
import { getInventorySellingPolicy } from "../../db/repositories/inventory-selling-policies.repo.js";
import { appendInventorySellingPolicy } from "../../db/repositories/inventory-selling-policies.repo.js";
import { readCreatePricing } from "../../db/repositories/workorder-create-pricing.repo.js";
import { consumeAggregateUsagesForApproval,markAggregateUsagesPending,reserveAggregateWorkorderUsage } from "../../db/repositories/inventory-aggregate-workorder-usage.repo.js";
import { receivePurchaseOrder,savePurchase } from "./inventory-purchasing.service.js";

const run=process.env.RUN_DIRECT_RECEIPT_INTEGRATION==="1";
if(run){
 const database=new URL(process.env.DATABASE_URL);
 assert.ok(["localhost","127.0.0.1","[::1]"].includes(database.hostname)&&/^\/receipt_test_[a-f0-9]+$/.test(database.pathname),"Use scripts/qa/run-direct-receipt-integration.js with its disposable database.");
}
after(async()=>{if(run)await closePool();});

test("stock-task transfers reconcile accounting and physical positions for aggregate and exact stock",{skip:!run},async()=>{
 const companyId=randomUUID(),source=randomUUID(),destination=randomUUID(),actorId=randomUUID();
 const aggregatePartId=randomUUID(),exactPartId=randomUUID(),destinationPositionId=randomUUID();
 const context={actor:{id:actorId,role:"office"},companyIds:new Set([companyId]),locationIds:new Set([source,destination])};
 await query("insert into companies(id,slug,name) values($1,$2,'Stock task position test')",[companyId,`stock-task-${companyId}`]);
 await query("insert into locations(id,company_id,name) values($1,$3,'Source'),($2,$3,'Destination')",[source,destination,companyId]);
 await query("insert into user_profiles(id,display_name) values($1,'Stock task position operator')",[actorId]);
  await query("insert into inventory_positions(id,company_id,location_id,code,name,kind,usage,can_store,is_pickable,created_by) values($1,$2,$3,'DEST-A-01','Destination A-01','bin','storage',true,true,$4)",[destinationPositionId,companyId,destination,actorId]);
 await query(`insert into parts_catalog(id,company_id,part_number,normalized_part_number,description,uom_code,tracking_mode) values
  ($1,$3,'TASK-BULK','TASKBULK','Task aggregate','ea','quantity'),($2,$3,'TASK-EXACT','TASKEXACT','Task exact','ea','serialized')`,[aggregatePartId,exactPartId,companyId]);
 const receive=(catalogPartId,trackingMode,changes={})=>receiveDirectInventory({locationId:source,catalogPartId,expectedPartVersion:1,trackingMode,uomCode:"ea",quantity:trackingMode==="serialized"?1:5,
  serialNumbers:trackingMode==="serialized"?["TASK-SERIAL-1"]:undefined,idempotencyKey:randomUUID(),confirmation:"new_company_stock_received",noPurchaseOrderReason:"Starting stock fixture",...changes},context);
 await receive(aggregatePartId,"quantity");
 await receive(exactPartId,"serialized");
 const sourceCostLayer=(await query("select id,receipt_line_id from inventory_aggregate_cost_layers where company_id=$1 and location_id=$2 and catalog_part_id=$3",[companyId,source,aggregatePartId])).rows[0];
 await query("update inventory_aggregate_cost_layers set unit_cost=10,currency='USD',cost_source='direct_fixture' where company_id=$1 and id=$2",[companyId,sourceCostLayer.id]);
 const dispatchRevision=(await query(`insert into inventory_aggregate_cost_layer_revisions(
   company_id,cost_layer_id,version,unit_cost,currency,reason,created_by,idempotency_key,request_hash)
   values($1,$2,1,22,'USD','Correct before dispatch',$3,$4,$5) returning id`,
  [companyId,sourceCostLayer.id,actorId,randomUUID(),"a".repeat(64)])).rows[0];
 const send=(body)=>postStockTask({locationId:source,reason:"Verified physical transfer",idempotencyKey:randomUUID(),...body},context);
 const aggregateSnapshot=await getStockTaskSnapshot(new URLSearchParams({locationId:source,catalogPartId:aggregatePartId}),context);
 let aggregate=(await send({action:"transfer",catalogPartId:aggregatePartId,quantity:2,sourceAllocations:[{positionId:aggregateSnapshot.positions[0].positionId,quantity:2}],expectedBalanceRevision:aggregateSnapshot.revision,holder:"Driver",destinationId:destination})).task;
 await query(`insert into inventory_aggregate_cost_layer_revisions(
   company_id,cost_layer_id,version,unit_cost,currency,reason,previous_revision_id,created_by,idempotency_key,request_hash)
   values($1,$2,2,30,'USD','Correct after dispatch',$3,$4,$5,$6)`,
  [companyId,sourceCostLayer.id,dispatchRevision.id,actorId,randomUUID(),"b".repeat(64)]);
 await assert.rejects(send({action:"receive_transfer",locationId:destination,taskId:aggregate.id,expectedVersion:aggregate.version,quantity:2,holder:"Receiving"}));
 await assert.rejects(send({action:"receive_transfer",locationId:destination,taskId:aggregate.id,expectedVersion:aggregate.version,quantity:2,holder:"Receiving",targetPositionId:randomUUID()}),(error)=>error.code==="INVENTORY_RECEIPT_POSITION_INVALID"&&error.statusCode===422);
 const failedReceiptState=await query(`select
   (select count(*)::int from inventory_items where company_id=$1 and location_id=$2 and catalog_part_id=$3) items,
   (select count(*)::int from inventory_position_movements where company_id=$1 and location_id=$2 and catalog_part_id=$3) movements`,[companyId,destination,aggregatePartId]);
 assert.deepEqual(failedReceiptState.rows[0],{items:0,movements:0});
 aggregate=(await send({action:"receive_transfer",locationId:destination,taskId:aggregate.id,expectedVersion:aggregate.version,quantity:2,holder:"Receiving",targetPositionId:destinationPositionId})).task;
 assert.equal(aggregate.status,"received");
 const exactSnapshot=await getStockTaskSnapshot(new URLSearchParams({locationId:source,catalogPartId:exactPartId}),context);
 let exact=(await send({action:"transfer",catalogPartId:exactPartId,quantity:1,expectedBalanceRevision:exactSnapshot.revision,serialNumbers:["TASK-SERIAL-1"],holder:"Driver",destinationId:destination})).task;
 assert.equal(exact.source_provenance.status,'exact_units');assert.equal(exact.source_provenance.receiptLines.length,1);
 const originalUnit=(await query("select custody_version from inventory_serialized_units where company_id=$1 and serial_number='TASK-SERIAL-1'",[companyId])).rows[0];
 await query("update inventory_serialized_units set custody_version=custody_version+1 where company_id=$1 and serial_number='TASK-SERIAL-1'",[companyId]);
 await assert.rejects(send({action:'receive_transfer',locationId:destination,taskId:exact.id,expectedVersion:exact.version,quantity:1,serialNumbers:['TASK-SERIAL-1'],holder:'Receiving',targetPositionId:destinationPositionId}),error=>error.code==='INVENTORY_TASK_CONFLICT');
 await query("update inventory_serialized_units set custody_version=$2 where company_id=$1 and serial_number='TASK-SERIAL-1'",[companyId,originalUnit.custody_version]);
 exact=(await send({action:"receive_transfer",locationId:destination,taskId:exact.id,expectedVersion:exact.version,quantity:1,serialNumbers:["TASK-SERIAL-1"],holder:"Receiving",targetPositionId:destinationPositionId})).task;
 assert.equal(exact.status,"received");
 const accounting=await query(`select location_id,catalog_part_id,quantity_on_hand from inventory_items where company_id=$1 and catalog_part_id=any($2::uuid[]) order by catalog_part_id,location_id`,[companyId,[aggregatePartId,exactPartId]]);
 const quantity=(part,location)=>Number(accounting.rows.find(row=>row.catalog_part_id===part&&row.location_id===location)?.quantity_on_hand||0);
 assert.equal(quantity(aggregatePartId,source),3);assert.equal(quantity(aggregatePartId,destination),2);
 assert.equal(quantity(exactPartId,source),0);assert.equal(quantity(exactPartId,destination),1);
 const positioned=await query(`select catalog_part_id,location_id,sum(quantity)::text quantity from (
   select catalog_part_id,location_id,quantity from inventory_position_balances where company_id=$1
   union all select line.catalog_part_id,unit.location_id,1::numeric from inventory_serialized_units unit join inventory_receipt_lines line
     on line.company_id=unit.company_id and line.id=unit.receipt_line_id where unit.company_id=$1 and unit.current_position_id is not null
  ) stock group by catalog_part_id,location_id`,[companyId]);
 const physical=(part,location)=>Number(positioned.rows.find(row=>row.catalog_part_id===part&&row.location_id===location)?.quantity||0);
 assert.equal(physical(aggregatePartId,source),3);assert.equal(physical(aggregatePartId,destination),2);
 assert.equal(physical(exactPartId,source),0);assert.equal(physical(exactPartId,destination),1);
 const aggregateCost=await query(`select location_id,sum(quantity_on_hand)::text quantity,
     array_agg(unit_cost order by created_at) unit_costs,array_agg(source_kind order by created_at) source_kinds
   from inventory_aggregate_cost_layers where company_id=$1 and catalog_part_id=$2
   group by location_id order by location_id`,[companyId,aggregatePartId]);
 const costAt=(location)=>Number(aggregateCost.rows.find(row=>row.location_id===location)?.quantity||0);
 assert.equal(costAt(source),3,"dispatch removes the exact source batch cost quantity");
 assert.equal(costAt(destination),2,"receipt places the transferred batch cost at destination");
 const destinationCost=aggregateCost.rows.find(row=>row.location_id===destination);
 assert.deepEqual(destinationCost.unit_costs,[22],"receipt preserves the revision active at dispatch");
 assert.deepEqual(destinationCost.source_kinds,["stock_task"]);
 const lineage=(await query(`select source_cost_layer_id,source_cost_revision_id,dispatched_quantity,
   pending_quantity,available_quantity from inventory_stock_task_cost_allocations where company_id=$1 and task_id=$2`,[companyId,aggregate.id])).rows[0];
 assert.equal(lineage.source_cost_layer_id,sourceCostLayer.id);assert.equal(lineage.source_cost_revision_id,dispatchRevision.id);
 assert.equal(lineage.dispatched_quantity,"2.000");assert.equal(lineage.pending_quantity,"0.000");assert.equal(lineage.available_quantity,"2.000");
 assert.equal((await query("select unit_cost from inventory_receipt_lines where company_id=$1 and id=$2",[companyId,sourceCostLayer.receipt_line_id])).rows[0].unit_cost,null,"receipt evidence stays immutable");
 const destinationPricing=await getInventorySellingPolicy({catalogPartId:aggregatePartId,companyIds:[companyId],locationIds:[destination],locationId:destination,isAdmin:false});
 assert.deepEqual(destinationPricing.availableBatches.map(batch=>({sourceKind:batch.sourceKind,unitCost:batch.unitCost,
  availableQuantity:batch.availableQuantity,placementStatus:batch.placementStatus})),[
   {sourceKind:'stock_task',unitCost:'22.0000',availableQuantity:'2',placementStatus:'exact'},
 ]);
 const assetId=randomUUID(),workorderId=randomUUID();
 await query("insert into assets(id,company_id,location_id,provider,name,unit_no) values($1,$2,$3,'manual','Transfer truck','TRANSFER-1')",[assetId,companyId,destination]);
 await query(`insert into operational_workorders(id,company_id,serial,asset_id,location_id,created_by_user_id,concern,status)
   values($1,$2,$3,$4,$5,$6,'Use transferred batch','in_progress')`,[workorderId,companyId,`WO-${workorderId}`,assetId,destination,actorId]);
 const usage=await reserveAggregateWorkorderUsage({workorderId,catalogPartId:aggregatePartId,sourcePositionId:destinationPositionId,
  companyIds:[companyId],locationIds:[destination],isAdmin:false,actorId,quantity:1,uomCode:'ea',repairOrder:'Install transferred stock',
  idempotencyKey:randomUUID(),requestHash:"c".repeat(64)});
 assert.equal(usage.kind,'reserved');
 const pricedAllocation=(await query(`select layer.source_kind,layer.unit_cost,allocation.quantity,allocation.position_id
   from inventory_aggregate_usage_cost_allocations allocation join inventory_aggregate_cost_layers layer
    on layer.company_id=allocation.company_id and layer.id=allocation.cost_layer_id
   where allocation.company_id=$1 and allocation.usage_id=$2`,[companyId,usage.usage.id])).rows[0];
 assert.deepEqual(pricedAllocation,{source_kind:'stock_task',unit_cost:'22.0000',quantity:'1.000',position_id:destinationPositionId});
 const consumeClient=await getPool().connect();
 try{await consumeClient.query('begin');await markAggregateUsagesPending(consumeClient,{workorderId,companyId,actorId,includeQuantity:true});
  await consumeAggregateUsagesForApproval(consumeClient,{workorderId,companyId,actorId});await consumeClient.query('commit');}
 catch(error){await consumeClient.query('rollback');throw error;}finally{consumeClient.release();}
 const consumedTransfer=await query(`select item.quantity_on_hand physical_quantity,layer.quantity_on_hand cost_quantity,allocation.status
   from inventory_items item join inventory_aggregate_usage_cost_allocations allocation on allocation.company_id=item.company_id and allocation.usage_id=$4
   join inventory_aggregate_cost_layers layer on layer.company_id=allocation.company_id and layer.id=allocation.cost_layer_id
   where item.company_id=$1 and item.location_id=$2 and item.catalog_part_id=$3`,[companyId,destination,aggregatePartId,usage.usage.id]);
 assert.deepEqual(consumedTransfer.rows[0],{physical_quantity:'1.000',cost_quantity:'1.000',status:'consumed'});
 const exactUnit=(await query("select location_id,current_position_id,status,custody_holder_type from inventory_serialized_units where company_id=$1 and serial_number='TASK-SERIAL-1'",[companyId])).rows[0];
 assert.equal(exactUnit.location_id,destination);assert.equal(exactUnit.current_position_id,destinationPositionId);assert.equal(exactUnit.status,"in_stock");assert.equal(exactUnit.custody_holder_type,"inventory_location");
 const evidence=await query(`select operation.command_type,movement.location_id,movement.from_position_id,movement.to_position_id,movement.unit_id
   from inventory_position_operations operation join inventory_position_movements movement on movement.company_id=operation.company_id and movement.operation_id=operation.id
   where operation.company_id=$1 and operation.reason like 'Stock task %' order by movement.event_ordinal`,[companyId]);
 assert.ok(evidence.rows.some(row=>row.location_id===source&&row.from_position_id));
 assert.ok(evidence.rows.some(row=>row.location_id===destination&&row.to_position_id===destinationPositionId));
 assert.ok(evidence.rows.some(row=>row.unit_id&&row.location_id===source&&row.from_position_id));
 assert.ok(evidence.rows.some(row=>row.unit_id&&row.location_id===destination&&row.to_position_id));
});

test("unknown-price PO stock keeps currency provenance through transfer and fixed selling remains priceable",{skip:!run},async()=>{
 const companyId=randomUUID(),source=randomUUID(),destination=randomUUID(),actorId=randomUUID(),supplierId=randomUUID();
 const sourceBin=randomUUID(),destinationBin=randomUUID();
 const context={actor:{id:actorId,role:"office"},companyIds:new Set([companyId]),locationIds:new Set([source,destination])};
 await query("insert into companies(id,slug,name) values($1,$2,'Unknown-price transfer')",[companyId,`unknown-transfer-${companyId}`]);
 await query("insert into locations(id,company_id,name) values($1,$3,'Source'),($2,$3,'Destination')",[source,destination,companyId]);
 await query("insert into user_profiles(id,display_name) values($1,'Unknown-price transfer operator')",[actorId]);
 await query("insert into inventory_suppliers(id,company_id,name) values($1,$2,'Unknown-price supplier')",[supplierId,companyId]);
 await query(`insert into inventory_positions(id,company_id,location_id,code,name,kind,usage,can_store,is_pickable,created_by) values
   ($1,$3,$4,'UNKNOWN-SOURCE','Unknown source bin','bin','storage',true,true,$5),
   ($2,$3,$6,'UNKNOWN-DEST','Unknown destination bin','bin','storage',true,true,$5)`,
  [sourceBin,destinationBin,companyId,source,actorId,destination]);
 const created=(await savePurchase({action:'create',locationId:source,supplierId,currency:'USD',notes:'',expectedDeliveryDate:null,
   placeOrder:false,idempotencyKey:randomUUID(),lines:[{partNumber:'UNKNOWN-COST',description:'Unknown-cost transfer part',uomCode:'ea',trackingMode:'quantity',quantity:3,unitPrice:null}]},context)).order;
 await query("update inventory_purchase_orders set status='ordered' where company_id=$1 and id=$2",[companyId,created.id]);
 await receivePurchaseOrder(created.id,{locationId:source,expectedVersion:created.version,idempotencyKey:randomUUID(),reference:'Unknown-price packing slip',lines:[{
   purchaseLineId:created.lines[0].id,acceptedQuantity:3,heldQuantity:0,rejectedQuantity:0,notReceivedQuantity:0,
   targetPositionId:sourceBin,outcome:'accepted',notes:'',holdLocation:'',serialNumbers:[],
  }]},context);
 const partId=(await query("select catalog_part_id from inventory_purchase_lines where company_id=$1 and id=$2",[companyId,created.lines[0].id])).rows[0].catalog_part_id;
 const receiptCost=(await query(`select line.unit_cost line_cost,line.currency line_currency,layer.unit_cost layer_cost,
     layer.currency layer_currency,layer.cost_source
   from inventory_receipt_lines line join inventory_aggregate_cost_layers layer
     on layer.company_id=line.company_id and layer.receipt_line_id=line.id
   where line.company_id=$1 and line.catalog_part_id=$2`,[companyId,partId])).rows[0];
 assert.deepEqual(receiptCost,{line_cost:null,line_currency:'USD',layer_cost:null,layer_currency:null,cost_source:'unknown'});
 const snapshot=await getStockTaskSnapshot(new URLSearchParams({locationId:source,catalogPartId:partId}),context);
 let transfer=(await postStockTask({action:'transfer',locationId:source,catalogPartId:partId,quantity:1,sourceAllocations:[{positionId:sourceBin,quantity:1}],
   expectedBalanceRevision:snapshot.revision,reason:'Unknown cost must retain known currency',holder:'Carrier',destinationId:destination,idempotencyKey:randomUUID()},context)).task;
 transfer=(await postStockTask({action:'receive_transfer',locationId:destination,taskId:transfer.id,expectedVersion:transfer.version,quantity:1,
   targetPositionId:destinationBin,reason:'Receive unknown-cost transfer',holder:'Receiver',idempotencyKey:randomUUID()},context)).task;
 assert.equal(transfer.status,'received');
 const balances=(await query(`select item.location_id,item.quantity_on_hand physical_quantity,
     coalesce(sum(layer.quantity_on_hand),0) cost_quantity
   from inventory_items item left join inventory_aggregate_cost_layers layer
     on layer.company_id=item.company_id and layer.location_id=item.location_id and layer.catalog_part_id=item.catalog_part_id
   where item.company_id=$1 and item.catalog_part_id=$2 group by item.location_id,item.quantity_on_hand`,[companyId,partId])).rows;
 const byLocation=Object.fromEntries(balances.map(row=>[row.location_id,{physical:Number(row.physical_quantity),cost:Number(row.cost_quantity)}]));
 assert.deepEqual(byLocation[source],{physical:2,cost:2});assert.deepEqual(byLocation[destination],{physical:1,cost:1});
 const positioned=(await query(`select location_id,sum(quantity)::text quantity from inventory_position_balances
   where company_id=$1 and catalog_part_id=$2 group by location_id`,[companyId,partId])).rows;
 const positionedByLocation=Object.fromEntries(positioned.map(row=>[row.location_id,Number(row.quantity)]));
 assert.equal(positionedByLocation[source],2);assert.equal(positionedByLocation[destination],1);
 const derived=(await query(`select allocation.unit_cost allocation_cost,allocation.currency allocation_currency,
     layer.id layer_id,layer.unit_cost layer_cost,layer.currency layer_currency,layer.cost_source
   from inventory_stock_task_cost_allocations allocation
   join inventory_stock_task_cost_receipts receipt on receipt.company_id=allocation.company_id and receipt.allocation_id=allocation.id
   join inventory_aggregate_cost_layers layer on layer.company_id=receipt.company_id and layer.id=receipt.cost_layer_id
   where allocation.company_id=$1 and allocation.task_id=$2`,[companyId,transfer.id])).rows[0];
 const {layer_id:derivedLayerId,...derivedCost}=derived;
 assert.ok(derivedLayerId);
 assert.deepEqual(derivedCost,{allocation_cost:null,allocation_currency:'USD',layer_cost:null,layer_currency:'USD',cost_source:'unknown'});
 await assert.rejects(query("update inventory_aggregate_cost_layers set unit_cost=5,currency=null where company_id=$1 and id=$2",[companyId,derivedLayerId]),{code:'23514'});
 await assert.rejects(query("update inventory_stock_task_cost_allocations set unit_cost=5,currency=null where company_id=$1 and task_id=$2",[companyId,transfer.id]),{code:'23514'});
 const policy=await appendInventorySellingPolicy({catalogPartId:partId,companyIds:[companyId],locationIds:[destination],isAdmin:false,locationId:destination,
   expectedVersion:0,method:'fixed',value:'75',currency:'USD',reason:'Fixed selling survives unknown batch cost',actorId,
   idempotencyKey:randomUUID(),requestHash:'f'.repeat(64)});
 assert.equal(policy.kind,'saved');
 const preview=(await readCreatePricing({companyId,locationId:destination,
   formData:{parts:[{catalogPartId:partId,qty:1,uomCode:'ea'}],laborHours:0,laborProduct:null},
   inventoryUnitSelections:[],inventoryPositionSelections:[{partIndex:0,positionId:destinationBin}],pricing:{parts:[]}})).parts[0];
 assert.equal(preview.options.batch_cost.status,'incomplete');
 assert.equal(preview.options.batch_cost.price,null);
 assert.equal(preview.options.selling_price.status,'known');
 assert.deepEqual({unitPrice:preview.options.selling_price.price.unitPrice,currency:preview.options.selling_price.price.currency},
  {unitPrice:'75.0000',currency:'USD'});
});

test("stock-task destination rejects replay drift and every ineligible position without mutation",{skip:!run},async()=>{
 const companyId=randomUUID(),source=randomUUID(),destination=randomUUID(),other=randomUUID(),actorId=randomUUID();
 const aggregatePartId=randomUUID(),serialPartId=randomUUID();
 const ids={sourceStorage:randomUUID(),destinationStorage:randomUUID(),alternateStorage:randomUUID(),inactive:randomUUID(),receiving:randomUUID(),notStorable:randomUUID(),notPickable:randomUUID(),wrongShop:randomUUID(),sourceReceiving:randomUUID(),sourceUnassigned:randomUUID(),sourceInactive:randomUUID(),sourceNotStorable:randomUUID(),sourceNotPickable:randomUUID()};
 const context={actor:{id:actorId,role:"office"},companyIds:new Set([companyId]),locationIds:new Set([source,destination,other])};
 const admin={...context,actor:{id:actorId,role:"admin"}};
 await query("insert into companies(id,slug,name) values($1,$2,'Stock task target guards')",[companyId,`stock-target-${companyId}`]);
 await query("insert into locations(id,company_id,name) values($1,$4,'Source'),($2,$4,'Destination'),($3,$4,'Other')",[source,destination,other,companyId]);
 await query("insert into user_profiles(id,display_name) values($1,'Stock task target operator')",[actorId]);
 const position=(id,location,code,usage,canStore,isPickable,isActive=true,systemKey=null)=>query(`insert into inventory_positions(id,company_id,location_id,code,name,kind,usage,can_store,is_pickable,is_active,system_key,created_by)
   values($1,$2,$3,$4,$4,'bin',$5,$6,$7,$8,$9,$10)`,[id,companyId,location,code,usage,canStore,isPickable,isActive,systemKey,actorId]);
 await position(ids.sourceStorage,source,"SOURCE-STORAGE","storage",true,true);
 await position(ids.destinationStorage,destination,"DEST-STORAGE","storage",true,true);
 await position(ids.alternateStorage,destination,"DEST-ALT","storage",true,true);
 await position(ids.inactive,destination,"DEST-INACTIVE","storage",true,true,false);
 await position(ids.receiving,destination,"SYS-RECEIVING","receiving",true,true,true,"receiving");
 await position(ids.notStorable,destination,"DEST-NO-STORE",null,false,false);
 await position(ids.notPickable,destination,"DEST-NO-PICK","storage",true,false);
 await position(ids.wrongShop,other,"OTHER-STORAGE","storage",true,true);
 await position(ids.sourceReceiving,source,"SYS-RECEIVING","receiving",true,true,true,"receiving");
 await position(ids.sourceUnassigned,source,"SYS-UNASSIGNED","unassigned",true,true,true,"unassigned");
 await position(ids.sourceInactive,source,"SOURCE-INACTIVE","storage",true,true,false);
 await position(ids.sourceNotStorable,source,"SOURCE-NO-STORE",null,false,false);
 await position(ids.sourceNotPickable,source,"SOURCE-NO-PICK","storage",true,false);
 await query(`insert into parts_catalog(id,company_id,part_number,normalized_part_number,description,uom_code,tracking_mode) values
   ($1,$3,'TARGET-BULK','TARGETBULK','Target aggregate','ea','quantity'),($2,$3,'TARGET-SERIAL','TARGETSERIAL','Target serial','ea','serialized')`,[aggregatePartId,serialPartId,companyId]);
 const receive=(catalogPartId,trackingMode,extra={})=>receiveDirectInventory({locationId:source,catalogPartId,expectedPartVersion:1,trackingMode,uomCode:"ea",quantity:trackingMode==="serialized"?1:4,serialNumbers:trackingMode==="serialized"?["TARGET-SERIAL-1"]:undefined,idempotencyKey:randomUUID(),confirmation:"new_company_stock_received",noPurchaseOrderReason:"Starting stock fixture",...extra},context);
 await receive(aggregatePartId,"quantity");await receive(serialPartId,"serialized");
 const send=(body,requestContext=context)=>postStockTask({locationId:source,reason:"Physical target guard",idempotencyKey:randomUUID(),...body},requestContext);
 const destinationState=async(taskId,partId)=> (await query(`select
   (select json_build_object('status',status,'version',version,'completed',completed_quantity) from inventory_stock_tasks where company_id=$1 and id=$2) task,
   (select count(*)::int from inventory_items where company_id=$1 and location_id=$3 and catalog_part_id=$4) items,
   (select count(*)::int from inventory_position_movements where company_id=$1 and location_id=$3 and catalog_part_id=$4) movements`,[companyId,taskId,destination,partId])).rows[0];
 const aggregateSnapshot=await getStockTaskSnapshot(new URLSearchParams({locationId:source,catalogPartId:aggregatePartId}),context);
 let transfer=(await send({action:"transfer",catalogPartId:aggregatePartId,quantity:3,sourceAllocations:[{positionId:aggregateSnapshot.positions[0].positionId,quantity:3}],expectedBalanceRevision:aggregateSnapshot.revision,holder:"Carrier",destinationId:destination})).task;
 const beforeInvalid=await destinationState(transfer.id,aggregatePartId);
 const invalidTargets=[ids.inactive,ids.notStorable,ids.notPickable,ids.wrongShop,randomUUID()];
 for(const targetPositionId of invalidTargets){
   await assert.rejects(send({action:"receive_transfer",locationId:destination,taskId:transfer.id,expectedVersion:transfer.version,quantity:2,holder:"Destination rack",targetPositionId}),(error)=>error.code==="INVENTORY_RECEIPT_POSITION_INVALID"&&error.statusCode===422);
   assert.deepEqual(await destinationState(transfer.id,aggregatePartId),beforeInvalid);
 }
 await assert.rejects(send({action:"receive_transfer",locationId:destination,taskId:transfer.id,expectedVersion:transfer.version,quantity:2,holder:"Destination rack"}));
 assert.deepEqual(await destinationState(transfer.id,aggregatePartId),beforeInvalid);
 transfer=(await send({action:"receive_transfer",locationId:destination,taskId:transfer.id,expectedVersion:transfer.version,quantity:1,holder:"Receiving area",targetPositionId:ids.receiving})).task;
 assert.equal(transfer.status,"in_transit");
 assert.equal((await query("select quantity from inventory_position_balances where company_id=$1 and location_id=$2 and position_id=$3 and catalog_part_id=$4",[companyId,destination,ids.receiving,aggregatePartId])).rows[0].quantity,"1.000");
 const replayKey=randomUUID();
 const receipt={action:"receive_transfer",locationId:destination,taskId:transfer.id,expectedVersion:transfer.version,quantity:2,holder:"Destination rack",targetPositionId:ids.destinationStorage,idempotencyKey:replayKey};
 const first=(await send(receipt)); const afterFirst=await destinationState(transfer.id,aggregatePartId);
 const replay=(await send(receipt));
 assert.equal(replay.replayed,true);assert.equal(replay.task.id,first.task.id);assert.deepEqual(await destinationState(transfer.id,aggregatePartId),afterFirst);
 await assert.rejects(send({...receipt,targetPositionId:ids.alternateStorage}),(error)=>error.code==="INVENTORY_TASK_CONFLICT");
 await assert.rejects(send({...receipt,quantity:1}),(error)=>error.code==="INVENTORY_TASK_CONFLICT");
 assert.deepEqual(await destinationState(transfer.id,aggregatePartId),afterFirst);
 const aggregateReleaseSnapshot=await getStockTaskSnapshot(new URLSearchParams({locationId:source,catalogPartId:aggregatePartId}),context);
 let aggregateDamage=(await send({action:"damage",catalogPartId:aggregatePartId,quantity:1,expectedBalanceRevision:aggregateReleaseSnapshot.revision,holder:"Hold"})).task;
 await query("insert into inventory_reuse_capability_grants(company_id,location_id,user_id,capability,granted_by_user_id) select $1,$2,$3,cap,$3 from unnest(array['release']) cap",[companyId,source,actorId]);
 await query("insert into inventory_reuse_catalog_policies(company_id,location_id,catalog_part_id,reuse_allowed,repair_allowed,scrap_allowed,evidence,updated_by_user_id) values($1,$2,$3,true,false,false,'Target guard',$4)",[companyId,source,aggregatePartId,actorId]);
 const releaseState=async()=> (await query(`select
   (select json_build_object('status',status,'version',version) from inventory_stock_tasks where company_id=$1 and id=$2) task,
   (select count(*)::int from inventory_position_movements where company_id=$1 and location_id=$3 and catalog_part_id=$4) movements`,[companyId,aggregateDamage.id,source,aggregatePartId])).rows[0];
 const beforeRelease=await releaseState();
 for(const targetPositionId of [ids.sourceReceiving,ids.sourceUnassigned,ids.sourceInactive,ids.sourceNotStorable,ids.sourceNotPickable,ids.wrongShop,randomUUID()]){
   await assert.rejects(send({action:"release",taskId:aggregateDamage.id,expectedVersion:aggregateDamage.version,holder:"Inspected shelf",targetPositionId},admin),(error)=>error.code==="INVENTORY_RECEIPT_POSITION_INVALID"&&error.statusCode===422);
   assert.deepEqual(await releaseState(),beforeRelease);
 }
 await assert.rejects(send({action:"release",taskId:aggregateDamage.id,expectedVersion:aggregateDamage.version,holder:"Inspected shelf"},admin));
 aggregateDamage=(await send({action:"release",taskId:aggregateDamage.id,expectedVersion:aggregateDamage.version,holder:"Inspected shelf",targetPositionId:ids.sourceStorage},admin)).task;
 assert.equal(aggregateDamage.status,"released");
 const scrapSnapshot=await getStockTaskSnapshot(new URLSearchParams({locationId:source,catalogPartId:aggregatePartId}),context);
 let aggregateScrap=(await send({action:"damage",catalogPartId:aggregatePartId,quantity:1,expectedBalanceRevision:scrapSnapshot.revision,holder:"Scrap hold"})).task;
 await query("insert into inventory_reuse_capability_grants(company_id,location_id,user_id,capability,granted_by_user_id) values($1,$2,$3,'disposition',$3)",[companyId,source,actorId]);
 await query("update inventory_reuse_catalog_policies set scrap_allowed=true where company_id=$1 and location_id=$2 and catalog_part_id=$3",[companyId,source,aggregatePartId]);
 aggregateScrap=(await send({action:"scrap",taskId:aggregateScrap.id,expectedVersion:aggregateScrap.version,holder:"Disposed with manifest"},admin)).task;
 assert.equal(aggregateScrap.status,"scrapped");
 const scrappedCost=(await query(`select
   (select coalesce(sum(quantity_on_hand),0) from inventory_aggregate_cost_layers where company_id=$1 and location_id=$2 and catalog_part_id=$3) available,
   (select sum(allocation.scrapped_quantity) from inventory_stock_task_cost_allocations allocation
      join inventory_stock_task_cost_holds hold on hold.company_id=allocation.company_id and hold.allocation_id=allocation.id
      where allocation.company_id=$1 and hold.held_task_id=$4) scrapped`,[companyId,source,aggregatePartId,aggregateScrap.id])).rows[0];
 assert.equal(scrappedCost.available,"0.000");assert.equal(scrappedCost.scrapped,"1.000");
 const serialSnapshot=await getStockTaskSnapshot(new URLSearchParams({locationId:source,catalogPartId:serialPartId}),context);
 let serialDamage=(await send({action:"damage",catalogPartId:serialPartId,quantity:1,expectedBalanceRevision:serialSnapshot.revision,holder:"Hold",serialNumbers:["TARGET-SERIAL-1"]})).task;
 await query("insert into inventory_reuse_capability_grants(company_id,location_id,user_id,capability,granted_by_user_id) values($1,$2,$3,'release',$3) on conflict do nothing",[companyId,source,actorId]);
 await query("insert into inventory_reuse_catalog_policies(company_id,location_id,catalog_part_id,reuse_allowed,repair_allowed,scrap_allowed,evidence,updated_by_user_id) values($1,$2,$3,true,false,false,'Target guard',$4)",[companyId,source,serialPartId,actorId]);
 serialDamage=(await send({action:"release",taskId:serialDamage.id,expectedVersion:serialDamage.version,holder:"Inspected shelf",serialNumbers:["TARGET-SERIAL-1"],targetPositionId:ids.sourceStorage},admin)).task;
 const unit=(await query("select current_position_id,status from inventory_serialized_units where company_id=$1 and serial_number='TARGET-SERIAL-1'",[companyId])).rows[0];
 assert.equal(serialDamage.status,"released");assert.equal(unit.current_position_id,ids.sourceStorage);assert.equal(unit.status,"in_stock");
});

test("measured transfer cost lineage preserves fractional partial receipt and return",{skip:!run},async()=>{
 const companyId=randomUUID(),source=randomUUID(),destination=randomUUID(),actorId=randomUUID(),partId=randomUUID();
 const sourceBin=randomUUID(),destinationBin=randomUUID();
 const context={actor:{id:actorId,role:"office"},companyIds:new Set([companyId]),locationIds:new Set([source,destination])};
 await query("insert into companies(id,slug,name) values($1,$2,'Fractional transfer')",[companyId,`fractional-${companyId}`]);
 await query("insert into locations(id,company_id,name) values($1,$3,'Source'),($2,$3,'Destination')",[source,destination,companyId]);
 await query("insert into user_profiles(id,display_name) values($1,'Fractional operator')",[actorId]);
 await query("insert into parts_catalog(id,company_id,part_number,normalized_part_number,description,uom_code,tracking_mode) values($1,$2,'BULK-X','BULKX','Bulk fluid','gal','measured_bulk')",[partId,companyId]);
 for(const [id,location,code] of [[sourceBin,source,'SOURCE'],[destinationBin,destination,'DEST']])await query("insert into inventory_positions(id,company_id,location_id,code,name,kind,usage,can_store,is_pickable,created_by) values($1,$2,$3,$4,$4,'bin','storage',true,true,$5)",[id,companyId,location,code,actorId]);
 await receiveDirectInventory({locationId:source,catalogPartId:partId,expectedPartVersion:1,trackingMode:'measured_bulk',uomCode:'gal',quantity:2.5,idempotencyKey:randomUUID(),confirmation:'new_company_stock_received',noPurchaseOrderReason:'Fractional fixture',targetPositionId:sourceBin},context);
 await query("update inventory_aggregate_cost_layers set unit_cost=15,currency='USD',cost_source='direct_fixture' where company_id=$1 and location_id=$2 and catalog_part_id=$3",[companyId,source,partId]);
 const send=(body)=>postStockTask({locationId:source,reason:'Fractional transfer evidence',holder:'Carrier',idempotencyKey:randomUUID(),...body},context);
 const snapshot=await getStockTaskSnapshot(new URLSearchParams({locationId:source,catalogPartId:partId}),context);
 let task=(await send({action:'transfer',catalogPartId:partId,quantity:1.125,sourceAllocations:[{positionId:sourceBin,quantity:1.125}],expectedBalanceRevision:snapshot.revision,destinationId:destination})).task;
 task=(await send({action:'receive_transfer',locationId:destination,taskId:task.id,expectedVersion:task.version,quantity:.5,targetPositionId:destinationBin})).task;
 task=(await send({action:'request_transfer_return',taskId:task.id,expectedVersion:task.version,locationId:source})).task;
 task=(await send({action:'receive_transfer_return',taskId:task.id,expectedVersion:task.version,locationId:source,quantity:.625,targetPositionId:sourceBin})).task;
 assert.equal(task.transfer_state,'completed');
 const totals=(await query(`select location_id,sum(quantity_on_hand)::text quantity from inventory_aggregate_cost_layers
   where company_id=$1 and catalog_part_id=$2 group by location_id`,[companyId,partId])).rows;
 assert.equal(totals.find(row=>row.location_id===source).quantity,'2.000');
 assert.equal(totals.find(row=>row.location_id===destination).quantity,'0.500');
 const returnedPricing=await getInventorySellingPolicy({catalogPartId:partId,companyIds:[companyId],locationIds:[source],locationId:source,isAdmin:false});
 const returnedBatch=returnedPricing.availableBatches.find(batch=>batch.sourceKind==='stock_task');
 assert.deepEqual({unitCost:returnedBatch.unitCost,availableQuantity:returnedBatch.availableQuantity,
  placementStatus:returnedBatch.placementStatus},{unitCost:'15.0000',availableQuantity:'0.625',placementStatus:'exact'});
 assert.equal(returnedPricing.availableBatches.reduce((sum,batch)=>sum+Number(batch.availableQuantity),0),2);
 const allocation=(await query(`select dispatched_quantity,pending_quantity,available_quantity,returned_quantity
   from inventory_stock_task_cost_allocations where company_id=$1 and task_id=$2`,[companyId,task.id])).rows[0];
 assert.deepEqual(allocation,{dispatched_quantity:'1.125',pending_quantity:'0.000',available_quantity:'0.500',returned_quantity:'0.625'});
});

test("legacy aggregate transfer without exact cost ledger fails closed",{skip:!run},async()=>{
 const companyId=randomUUID(),source=randomUUID(),destination=randomUUID(),actorId=randomUUID(),partId=randomUUID();
 const sourceBin=randomUUID(),destinationBin=randomUUID();
 const context={actor:{id:actorId,role:"office"},companyIds:new Set([companyId]),locationIds:new Set([source,destination])};
 await query("insert into companies(id,slug,name) values($1,$2,'Legacy transfer')",[companyId,`legacy-transfer-${companyId}`]);
 await query("insert into locations(id,company_id,name) values($1,$3,'Source'),($2,$3,'Destination')",[source,destination,companyId]);
 await query("insert into user_profiles(id,display_name) values($1,'Legacy operator')",[actorId]);
 await query("insert into parts_catalog(id,company_id,part_number,normalized_part_number,description,uom_code,tracking_mode) values($1,$2,'LEGACY-X','LEGACYX','Legacy part','ea','quantity')",[partId,companyId]);
 for(const [id,location,code] of [[sourceBin,source,'SOURCE'],[destinationBin,destination,'DEST']])await query("insert into inventory_positions(id,company_id,location_id,code,name,kind,usage,can_store,is_pickable,created_by) values($1,$2,$3,$4,$4,'bin','storage',true,true,$5)",[id,companyId,location,code,actorId]);
 await receiveDirectInventory({locationId:source,catalogPartId:partId,expectedPartVersion:1,trackingMode:'quantity',uomCode:'ea',quantity:2,idempotencyKey:randomUUID(),confirmation:'new_company_stock_received',noPurchaseOrderReason:'Legacy fixture',targetPositionId:sourceBin},context);
 const destinationItem=(await query(`insert into inventory_items(company_id,location_id,catalog_part_id,normalized_part_number,part_number,description,
   quantity_on_hand,quantity_reserved,uom_code,source_provider,external_id) values($1,$2,$3,'LEGACYX','LEGACY-X','Legacy part',1,0,'ea','local',$4) returning id`,
  [companyId,destination,partId,`local:${destination}:${partId}`])).rows[0];
 await query(`insert into inventory_position_balances(company_id,location_id,position_id,inventory_item_id,catalog_part_id,uom_code,quantity)
   values($1,$2,$3,$4,$5,'ea',1)`,[companyId,destination,destinationBin,destinationItem.id,partId]);
 const exception=(await query(`insert into inventory_position_reconciliation_exceptions(company_id,location_id,inventory_item_id,catalog_part_id,exception_code,details)
   values($1,$2,$3,$4,'stock_task_cost_lineage_mismatch','{"physicalQuantity":"1","costQuantity":"0"}') returning id`,
  [companyId,destination,destinationItem.id,partId])).rows[0];
 const send=(body)=>postStockTask({locationId:source,reason:'Legacy reconciliation evidence',holder:'Carrier',idempotencyKey:randomUUID(),...body},context);
 const snapshot=await getStockTaskSnapshot(new URLSearchParams({locationId:source,catalogPartId:partId}),context);
 let task=(await send({action:'transfer',catalogPartId:partId,quantity:1,sourceAllocations:[{positionId:sourceBin,quantity:1}],expectedBalanceRevision:snapshot.revision,destinationId:destination})).task;
 const destinationBefore=(await query(`select item.quantity_on_hand,
   (select quantity from inventory_position_balances where company_id=$1 and inventory_item_id=item.id and position_id=$3) positioned,
   (select count(*)::int from inventory_aggregate_cost_layers where company_id=$1 and location_id=$2 and catalog_part_id=$4) cost_layers,
   (select count(*)::int from inventory_stock_movements where company_id=$1 and stock_task_id=$5 and location_id=$2) movements
   from inventory_items item where item.company_id=$1 and item.id=$6`,[companyId,destination,destinationBin,partId,task.id,destinationItem.id])).rows[0];
 await assert.rejects(send({action:'receive_transfer',locationId:destination,taskId:task.id,expectedVersion:task.version,quantity:1,targetPositionId:destinationBin}),
  error=>error.code==='INVENTORY_TASK_POSITION_REQUIRED'&&error.statusCode===409);
 const destinationAfter=(await query(`select item.quantity_on_hand,
   (select quantity from inventory_position_balances where company_id=$1 and inventory_item_id=item.id and position_id=$3) positioned,
   (select count(*)::int from inventory_aggregate_cost_layers where company_id=$1 and location_id=$2 and catalog_part_id=$4) cost_layers,
   (select count(*)::int from inventory_stock_movements where company_id=$1 and stock_task_id=$5 and location_id=$2) movements
   from inventory_items item where item.company_id=$1 and item.id=$6`,[companyId,destination,destinationBin,partId,task.id,destinationItem.id])).rows[0];
 assert.deepEqual(destinationAfter,destinationBefore,'mismatched destination rejects receipt without physical, cost, or movement side effects');
 await query("update inventory_position_reconciliation_exceptions set status='resolved',resolved_at=now() where company_id=$1 and id=$2",[companyId,exception.id]);
 await query("delete from inventory_stock_task_cost_allocations where company_id=$1 and task_id=$2",[companyId,task.id]);
 await assert.rejects(send({action:'receive_transfer',locationId:destination,taskId:task.id,expectedVersion:task.version,quantity:1,targetPositionId:destinationBin}),
  error=>error.code==='INVENTORY_TASK_COST_RECONCILIATION_REQUIRED'&&error.statusCode===409);
 assert.deepEqual((await query("select quantity_on_hand from inventory_items where company_id=$1 and id=$2",[companyId,destinationItem.id])).rows[0],{quantity_on_hand:'1.000'});
});

test("transfer full cycle records held arrivals, short loss, extras and physical source return without double stock",{skip:!run},async()=>{
 const companyId=randomUUID(),source=randomUUID(),destination=randomUUID(),actorId=randomUUID(),partId=randomUUID();
 const sourceBin=randomUUID(),destinationBin=randomUUID(),hold=randomUUID();
 const context={actor:{id:actorId,role:"office"},companyIds:new Set([companyId]),locationIds:new Set([source,destination])};
 const admin={...context,actor:{id:actorId,role:"admin"}};
 await query("insert into companies(id,slug,name) values($1,$2,'Full transfer')",[companyId,`transfer-${companyId}`]);
 await query("insert into locations(id,company_id,name) values($1,$3,'Source'),($2,$3,'Destination')",[source,destination,companyId]);
 await query("insert into user_profiles(id,display_name) values($1,'Transfer receiver')",[actorId]);
 await query("insert into parts_catalog(id,company_id,part_number,normalized_part_number,description,uom_code,tracking_mode) values($1,$2,'CYCLE','CYCLE','Cycle part','ea','quantity')",[partId,companyId]);
 for(const [id,location,code,pickable] of [[sourceBin,source,'SOURCE',true],[destinationBin,destination,'DEST',true],[hold,destination,'HOLD',false]])await query("insert into inventory_positions(id,company_id,location_id,code,name,kind,usage,can_store,is_pickable,created_by) values($1,$2,$3,$4,$4,'bin','storage',true,$5,$6)",[id,companyId,location,code,pickable,actorId]);
 await receiveDirectInventory({locationId:source,catalogPartId:partId,expectedPartVersion:1,trackingMode:'quantity',uomCode:'ea',quantity:10,idempotencyKey:randomUUID(),confirmation:'new_company_stock_received',noPurchaseOrderReason:'Starting fixture',targetPositionId:sourceBin},context);
 const send=(body,ctx=context)=>postStockTask({locationId:source,reason:'Physical transfer evidence',idempotencyKey:randomUUID(),holder:'Driver',...body},ctx);
 const snapshot=await getStockTaskSnapshot(new URLSearchParams({locationId:source,catalogPartId:partId}),context);
 await assert.rejects(send({action:'transfer',catalogPartId:partId,quantity:6,expectedBalanceRevision:snapshot.revision,destinationId:destination}),error=>error.code==='INVENTORY_TASK_POSITION_REQUIRED');
 let task=(await send({action:'transfer',catalogPartId:partId,quantity:7,expectedBalanceRevision:snapshot.revision,destinationId:destination,sourceAllocations:[{positionId:sourceBin,quantity:7}],blindReceiving:true})).task;
 assert.equal(task.source_provenance.status,'exact_cost_allocations');
 const act=async(action,extra={},ctx=context)=>{task=(await send({action,locationId:destination,taskId:task.id,expectedVersion:task.version,...extra},ctx)).task;return task;};
 await assert.rejects(act('report_transfer_discrepancy',{locationId:source,quantity:1,discrepancyType:'short'}),error=>error.code==='INVENTORY_TASK_CONFLICT');
 await assert.rejects(act('receive_transfer',{quantity:1,targetPositionId:destinationBin,disposition:'damaged'}),error=>error.code==='INVENTORY_TASK_POSITION_REQUIRED');
 await act('receive_transfer',{quantity:2,targetPositionId:destinationBin});
 assert.equal(task.blind_details_hidden,true);assert.deepEqual(task.source_allocations,[]);assert.ok(task.events.every(event=>Object.keys(event.details).length===0));
 await act('receive_transfer',{quantity:1,targetPositionId:hold,disposition:'damaged'});
 await act('receive_transfer',{quantity:1,targetPositionId:hold,disposition:'damaged'});
 const damages=(await query("select * from inventory_stock_tasks where company_id=$1 and parent_transfer_id=$2 order by created_at,id",[companyId,task.id])).rows;
 assert.equal(damages.length,2);assert.ok(damages.every(damage=>damage.status==='inspection'&&damage.hold_position_id===hold));
 await act('report_transfer_discrepancy',{quantity:1,discrepancyType:'short'});
 const shortage=task.exceptions.find(item=>item.kind==='short');
 await assert.rejects(act('resolve_transfer_discrepancy',{discrepancyId:shortage.id,resolutionType:'lost_in_transit',resolutionReference:'Carrier investigation',quantity:1}),error=>error.code==='INVENTORY_TASK_CONFLICT');
 await act('resolve_transfer_discrepancy',{discrepancyId:shortage.id,resolutionType:'lost_in_transit',resolutionReference:'Carrier investigation',quantity:1},admin);
 assert.equal(Number(task.lost_quantity),1);
 await act('report_transfer_discrepancy',{quantity:1,discrepancyType:'extra',targetPositionId:hold});
 const extra=task.exceptions.find(item=>item.kind==='extra');
 await act('resolve_transfer_discrepancy',{discrepancyId:extra.id,resolutionType:'extra_returned',resolutionReference:'Returned unknown extra to carrier'},admin);
 await act('request_transfer_return',{locationId:source});
 assert.equal(task.transfer_state,'returning');
 const before=(await query('select quantity_on_hand from inventory_items where company_id=$1 and location_id=$2 and catalog_part_id=$3',[companyId,source,partId])).rows[0];assert.equal(Number(before.quantity_on_hand),3);
 const command={action:'receive_transfer_return',locationId:source,taskId:task.id,expectedVersion:task.version,quantity:2,targetPositionId:sourceBin,idempotencyKey:randomUUID()};
 const race=await Promise.allSettled([send(command),send({...command,idempotencyKey:randomUUID()})]);
 assert.equal(race.filter(result=>result.status==='fulfilled').length,1);assert.equal(race.filter(result=>result.status==='rejected').length,1);
 task=race.find(result=>result.status==='fulfilled').value.task;
 if(race[0].status==='fulfilled'){const replay=await send(command);assert.equal(replay.replayed,true);}
 assert.equal(task.transfer_state,'completed');assert.equal(Number(task.returned_quantity),2);assert.equal(Number(task.completed_quantity),7);
 const balances=(await query('select location_id,quantity_on_hand from inventory_items where company_id=$1 and catalog_part_id=$2',[companyId,partId])).rows;
 assert.equal(Number(balances.find(row=>row.location_id===source).quantity_on_hand),5);assert.equal(Number(balances.find(row=>row.location_id===destination).quantity_on_hand),2);
 const movements=(await query('select sum(quantity_delta) delta from inventory_stock_movements where company_id=$1 and stock_task_id=$2',[companyId,task.id])).rows[0];assert.equal(Number(movements.delta),-3);
 const sourceReport=await getInventoryReports(new URLSearchParams({locationId:source}),context);
 const destinationReport=await getInventoryReports(new URLSearchParams({locationId:destination}),context);
 for(const report of [sourceReport,destinationReport]){
  const transfer=report.transfers.find(row=>row.id===task.id);assert.ok(transfer);
  assert.equal(transfer.outcome,'completed_with_loss');assert.equal(Number(transfer.received_quantity),2);
  assert.equal(Number(transfer.damaged_quantity),2);assert.equal(Number(transfer.lost_quantity),1);
  assert.equal(Number(transfer.returned_quantity),2);assert.equal(Number(transfer.in_transit_quantity),0);assert.equal(transfer.open_discrepancies,0);
 }
 const heldLineage=(await query(`select sum(pending_quantity)::text pending,sum(available_quantity)::text available,
   sum(returned_quantity)::text returned,sum(held_quantity)::text held,sum(lost_quantity)::text lost,
   sum(scrapped_quantity)::text scrapped from inventory_stock_task_cost_allocations where company_id=$1 and task_id=$2`,[companyId,task.id])).rows[0];
 assert.deepEqual(heldLineage,{pending:"0.000",available:"2.000",returned:"2.000",held:"2.000",lost:"1.000",scrapped:"0.000"});
 await query("insert into inventory_reuse_capability_grants(company_id,location_id,user_id,capability,granted_by_user_id) values($1,$2,$3,'release',$3)",[companyId,destination,actorId]);
 await query("insert into inventory_reuse_catalog_policies(company_id,location_id,catalog_part_id,reuse_allowed,repair_allowed,scrap_allowed,evidence,updated_by_user_id) values($1,$2,$3,true,false,true,'Transfer damage disposition',$4)",[companyId,destination,partId,actorId]);
 const firstReleased=(await send({action:'release',locationId:destination,taskId:damages[0].id,expectedVersion:damages[0].version,holder:'Released first receipt',targetPositionId:destinationBin},admin)).task;
 assert.equal(firstReleased.status,'released');
 const separatedHolds=(await query(`select held_task_id,quantity from inventory_stock_task_cost_holds
   where company_id=$1 and held_task_id=any($2::uuid[]) order by held_task_id`,[companyId,damages.map(row=>row.id)])).rows;
 assert.deepEqual(separatedHolds.map(row=>Number(row.quantity)).sort(),[0,1],"each partial damaged receipt owns only its held cost quantity");
 const secondReleased=(await send({action:'release',locationId:destination,taskId:damages[1].id,expectedVersion:damages[1].version,holder:'Released second receipt',targetPositionId:destinationBin},admin)).task;
 assert.equal(secondReleased.status,'released');
 const finalLineage=(await query(`select sum(available_quantity)::text available,sum(held_quantity)::text held
   from inventory_stock_task_cost_allocations where company_id=$1 and task_id=$2`,[companyId,task.id])).rows[0];
 assert.deepEqual(finalLineage,{available:"4.000",held:"0.000"});
 const finalDestination=(await query(`select
   (select quantity_on_hand from inventory_items where company_id=$1 and location_id=$2 and catalog_part_id=$3) physical,
   (select sum(quantity_on_hand) from inventory_aggregate_cost_layers where company_id=$1 and location_id=$2 and catalog_part_id=$3) cost`,[companyId,destination,partId])).rows[0];
 assert.equal(finalDestination.physical,"4.000");assert.equal(finalDestination.cost,"4.000");
});

for(const trackingMode of ['quantity','serialized'])test(`shortage recovery and partial loss conserve ${trackingMode} stock and blind identities`,{skip:!run},async()=>{
 const companyId=randomUUID(),source=randomUUID(),destination=randomUUID(),actorId=randomUUID(),partId=randomUUID(),sourceBin=randomUUID(),destinationBin=randomUUID();
 const context={actor:{id:actorId,role:'admin'},companyIds:new Set([companyId]),locationIds:new Set([source,destination])};
 const serials=Array.from({length:7},(_,i)=>`SHORT-${randomUUID()}-${i}`);
 await query("insert into companies(id,slug,name) values($1,$2,'Shortage recovery')",[companyId,`short-${companyId}`]);
 await query("insert into locations(id,company_id,name) values($1,$3,'Source'),($2,$3,'Destination')",[source,destination,companyId]);
 await query("insert into user_profiles(id,display_name) values($1,'Shortage reviewer')",[actorId]);
 await query("insert into parts_catalog(id,company_id,part_number,normalized_part_number,description,uom_code,tracking_mode) values($1,$2,'SHORT','SHORT','Shortage part','ea',$3)",[partId,companyId,trackingMode]);
 for(const [id,location,code] of [[sourceBin,source,'SOURCE'],[destinationBin,destination,'DEST']])await query("insert into inventory_positions(id,company_id,location_id,code,name,kind,usage,can_store,is_pickable,created_by) values($1,$2,$3,$4,$4,'bin','storage',true,true,$5)",[id,companyId,location,code,actorId]);
 await receiveDirectInventory({locationId:source,catalogPartId:partId,expectedPartVersion:1,trackingMode,uomCode:'ea',quantity:7,serialNumbers:trackingMode==='serialized'?serials:undefined,idempotencyKey:randomUUID(),confirmation:'new_company_stock_received',noPurchaseOrderReason:'Starting fixture',targetPositionId:sourceBin},context);
 const send=body=>postStockTask({locationId:source,reason:'Shortage physical evidence',idempotencyKey:randomUUID(),holder:'Carrier',...body},context);
 const dispatch=async(quantity,numbers)=>{const snapshot=await getStockTaskSnapshot(new URLSearchParams({locationId:source,catalogPartId:partId}),context);return (await send({action:'transfer',catalogPartId:partId,quantity,expectedBalanceRevision:snapshot.revision,destinationId:destination,blindReceiving:true,...(trackingMode==='serialized'?{serialNumbers:numbers}:{sourceAllocations:[{positionId:sourceBin,quantity}]})})).task;};
 let task=await dispatch(5,serials.slice(0,5));
 const read=async()=> (await getStockTask(task.id,new URLSearchParams({locationId:destination,kind:'transfer'}),context)).task;
 const act=async(action,extra={})=>{task=(await send({action,taskId:task.id,expectedVersion:task.version,locationId:destination,...extra})).task;return task;};
 assert.deepEqual((await read()).units,[]);
  await act('report_transfer_discrepancy',{quantity:3,discrepancyType:'short'});const discrepancyId=task.exceptions[0].id;
  await act('receive_transfer',{quantity:2,targetPositionId:destinationBin,serialNumbers:trackingMode==='serialized'?serials.slice(0,2):[]});
  let discrepancy=task.exceptions[0];assert.equal(Number(discrepancy.quantity),3);assert.equal(discrepancy.recovered_quantity,0);assert.equal(discrepancy.remaining_quantity,3);
  await act('receive_transfer',{quantity:1,targetPositionId:destinationBin,serialNumbers:trackingMode==='serialized'?[serials[2]]:[]});
  discrepancy=task.exceptions[0];assert.equal(discrepancy.recovered_quantity,1);assert.equal(discrepancy.remaining_quantity,2);
 const stockBefore=(await query('select location_id,quantity_on_hand from inventory_items where company_id=$1 order by location_id',[companyId])).rows;
  await assert.rejects(act('resolve_transfer_discrepancy',{discrepancyId,resolutionType:'lost_in_transit',resolutionReference:'Carrier confirmed',quantity:3,serialNumbers:trackingMode==='serialized'?serials.slice(2,5):[]}),error=>error.code==='INVENTORY_TASK_CONFLICT');
 if(trackingMode==='serialized')await assert.rejects(act('resolve_transfer_discrepancy',{discrepancyId,resolutionType:'lost_in_transit',resolutionReference:'Carrier confirmed',quantity:1,serialNumbers:[serials[0]]}),error=>error.code==='INVENTORY_TASK_CONFLICT');
  const partial={action:'resolve_transfer_discrepancy',locationId:destination,taskId:task.id,expectedVersion:task.version,discrepancyId,resolutionType:'lost_in_transit',resolutionReference:'First confirmed loss',quantity:1,serialNumbers:trackingMode==='serialized'?[serials[3]]:[],idempotencyKey:randomUUID()};
 task=(await send(partial)).task;const replay=await send(partial);assert.equal(replay.replayed,true);
 assert.equal(task.exceptions[0].status,'open');assert.equal(task.exceptions[0].remaining_quantity,1);assert.equal(task.exceptions[0].resolved_lost_quantity,1);
  await act('resolve_transfer_discrepancy',{discrepancyId,resolutionType:'lost_in_transit',resolutionReference:'Remaining confirmed loss',quantity:1,serialNumbers:trackingMode==='serialized'?[serials[4]]:[]});
  discrepancy=task.exceptions[0];assert.equal(discrepancy.status,'resolved');assert.equal(discrepancy.remaining_quantity,0);assert.equal(discrepancy.recovered_quantity,1);assert.equal(discrepancy.resolved_lost_quantity,2);
  assert.equal(Number(task.lost_quantity),2);assert.equal(Number(task.completed_quantity),5);
 await assert.rejects(act('resolve_transfer_discrepancy',{discrepancyId,resolutionType:'lost_in_transit',resolutionReference:'Duplicate loss',quantity:1,serialNumbers:[]}),error=>error.code==='INVENTORY_TASK_CONFLICT');
 assert.deepEqual((await query('select location_id,quantity_on_hand from inventory_items where company_id=$1 order by location_id',[companyId])).rows,stockBefore,'loss never writes usable stock');
  let blind=await read();assert.deepEqual(blind.units.map(unit=>unit.serial_number).sort(),trackingMode==='serialized'?serials.slice(0,3).sort():[]);
  for(const serial of serials.slice(3,5))assert.equal(JSON.stringify(blind).includes(serial),false,'loss identity stays hidden');
 task=await dispatch(2,serials.slice(5));
 await act('report_transfer_discrepancy',{quantity:2,discrepancyType:'short'});const returnShortage=task.exceptions[0].id;
 await act('request_transfer_return',{locationId:source});
 await act('receive_transfer_return',{locationId:source,quantity:1,targetPositionId:sourceBin,serialNumbers:trackingMode==='serialized'?[serials[5]]:[]});
 blind=await read();assert.deepEqual(blind.units,[]);assert.equal(blind.exceptions[0].remaining_quantity,1);
 await act('resolve_transfer_discrepancy',{discrepancyId:returnShortage,resolutionType:'lost_in_transit',resolutionReference:'One recovered, one lost',quantity:1,serialNumbers:trackingMode==='serialized'?[serials[6]]:[]});
 blind=await read();assert.deepEqual(blind.units,[]);assert.equal(blind.exceptions[0].status,'resolved');
 for(const serial of serials.slice(5))assert.equal(JSON.stringify(blind).includes(serial),false,'source-returned and lost identities stay hidden');
 const balances=(await query('select location_id,quantity_on_hand from inventory_items where company_id=$1',[companyId])).rows;
  assert.equal(Number(balances.find(row=>row.location_id===source).quantity_on_hand),1);assert.equal(Number(balances.find(row=>row.location_id===destination).quantity_on_hand),3);
});
