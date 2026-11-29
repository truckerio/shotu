import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after,test } from "node:test";
import { closePool,getPool,query } from "../../db/pool.js";
import { applyPositionCountCorrection,createPositionCount,getPositionCount,savePositionCountObservation,submitPositionCountObservations } from "../../db/repositories/inventory-positions.repo.js";
import { getInventorySellingPolicy } from "../../db/repositories/inventory-selling-policies.repo.js";
import { consumeAggregateUsagesForApproval,markAggregateUsagesPending,reserveAggregateWorkorderUsage } from "../../db/repositories/inventory-aggregate-workorder-usage.repo.js";
import { getStockTaskSnapshot,postStockTask } from "./inventory-stock-tasks.service.js";

const run=process.env.RUN_DIRECT_RECEIPT_INTEGRATION==="1";
if(run){const database=new URL(process.env.DATABASE_URL);assert.ok(["localhost","127.0.0.1","[::1]"].includes(database.hostname)&&/^\/receipt_test_[a-f0-9]+$/.test(database.pathname));}
after(async()=>{if(run)await closePool();});

async function scenario({label,quantity=5,uomCode='ea',trackingMode='quantity',layers=[{quantity:5,cost:10}]}){
 const companyId=randomUUID(),source=randomUUID(),destination=randomUUID(),actorId=randomUUID(),partId=randomUUID();
 const sourceBin=randomUUID(),destinationBin=randomUUID();
 await query("insert into companies(id,slug,name) values($1,$2,$3)",[companyId,`count-cost-${label}-${companyId}`,`Count cost ${label}`]);
 await query("insert into locations(id,company_id,name) values($1,$3,'Source'),($2,$3,'Destination')",[source,destination,companyId]);
 await query("insert into user_profiles(id,display_name) values($1,$2)",[actorId,`Count cost ${label} actor`]);
 await query(`insert into parts_catalog(id,company_id,normalized_part_number,part_number,description,uom_code,tracking_mode)
   values($1,$2,$3,$4,$5,$6,$7)`,[partId,companyId,`COUNTCOST${label}${partId}`,`COUNT-${label}`,`Count ${label} part`,uomCode,trackingMode]);
 await query(`insert into inventory_positions(id,company_id,location_id,code,name,kind,usage,can_store,is_pickable,created_by) values
   ($1,$3,$4,$5,$5,'bin','storage',true,true,$6),($2,$3,$7,$8,$8,'bin','storage',true,true,$6)`,
  [sourceBin,destinationBin,companyId,source,`SRC-${label}`,actorId,destination,`DST-${label}`]);
 const item=(await query(`insert into inventory_items(company_id,location_id,catalog_part_id,normalized_part_number,part_number,description,
   quantity_on_hand,quantity_reserved,uom_code,source_provider,external_id) values($1,$2,$3,$4,$5,$6,$7,0,$8,'local',$9) returning id`,
  [companyId,source,partId,`COUNTCOST${label}${partId}`,`COUNT-${label}`,`Count ${label} part`,quantity,uomCode,`count:${label}:${partId}`])).rows[0];
 await query(`insert into inventory_position_balances(company_id,location_id,position_id,inventory_item_id,catalog_part_id,uom_code,quantity)
   values($1,$2,$3,$4,$5,$6,$7)`,[companyId,source,sourceBin,item.id,partId,uomCode,quantity]);
 for(let index=0;index<layers.length;index+=1){const layer=layers[index];const id=(await query(`insert into inventory_aggregate_cost_layers(
   company_id,location_id,catalog_part_id,source_kind,received_quantity,quantity_on_hand,uom_code,unit_cost,currency,cost_source,received_at)
   values($1,$2,$3,'reconciliation',$4,$4,$5,$6,'USD','fixture',$7) returning id`,
  [companyId,source,partId,layer.quantity,uomCode,layer.cost,`2026-01-${String(index+1).padStart(2,'0')}T00:00:00Z`])).rows[0].id;
  await query(`insert into inventory_aggregate_cost_layer_positions(company_id,cost_layer_id,location_id,position_id,quantity_on_hand)
    values($1,$2,$3,$4,$5)`,[companyId,id,source,sourceBin,layer.quantity]);}
 return{companyId,source,destination,actorId,partId,sourceBin,destinationBin,itemId:item.id,uomCode,
  scope:{actorId,companyIds:[companyId],locationIds:[source,destination],isAdmin:false,locationId:source},
  context:{actor:{id:actorId,role:'office'},companyIds:new Set([companyId]),locationIds:new Set([source,destination])}};
}

async function readyCount(f,observed,key){
 const started=await createPositionCount({...f.scope,positionId:f.sourceBin,idempotencyKey:`${key}:start`});const line=started.count.lines[0];
 await savePositionCountObservation({...f.scope,countId:started.count.id,lineId:line.id,expectedVersion:line.version,observedQuantity:observed,idempotencyKey:`${key}:observe`});
 let count=await getPositionCount({...f.scope,countId:started.count.id});
 assert.equal((await submitPositionCountObservations({...f.scope,countId:count.id,expectedVersion:count.version,idempotencyKey:`${key}:submit`})).kind,'ready');
 count=await getPositionCount({...f.scope,countId:count.id});
 return{count,line:count.lines[0],input:{...f.scope,isAdmin:true,countId:count.id,expectedVersion:count.version,idempotencyKey:`${key}:apply`}};
}

async function totals(f){return(await query(`select item.quantity_on_hand physical,balance.quantity positioned,
 (select coalesce(sum(quantity_on_hand),0) from inventory_aggregate_cost_layers where company_id=$1 and location_id=$2 and catalog_part_id=$3) cost,
 (select coalesce(sum(p.quantity_on_hand),0) from inventory_aggregate_cost_layer_positions p join inventory_aggregate_cost_layers l on l.company_id=p.company_id and l.id=p.cost_layer_id where p.company_id=$1 and p.location_id=$2 and p.position_id=$4 and l.catalog_part_id=$3) cost_position
 from inventory_items item join inventory_position_balances balance on balance.company_id=item.company_id and balance.inventory_item_id=item.id and balance.position_id=$4
 where item.company_id=$1 and item.id=$5`,[f.companyId,f.source,f.partId,f.sourceBin,f.itemId])).rows[0];}

test("position count cost corrections conserve positive and negative stock through transfer and Workorder use",{skip:!run},async()=>{
 const positive=await scenario({label:'positive'});const ready=await readyCount(positive,7,'positive');
 const denied=await applyPositionCountCorrection({...ready.input,companyIds:[randomUUID()],locationIds:[positive.source]});
 assert.equal(denied.kind,'not_found');assert.deepEqual(await totals(positive),{physical:'5.000',positioned:'5.000',cost:'5.000',cost_position:'5.000'});
 const concurrent=await Promise.all([applyPositionCountCorrection(ready.input),applyPositionCountCorrection(ready.input)]);
 assert.deepEqual(concurrent.map(result=>result.kind).sort(),['applied','replay']);
 assert.deepEqual(await totals(positive),{physical:'7.000',positioned:'7.000',cost:'7.000',cost_position:'7.000'});
 const layers=(await query(`select source_kind,quantity_on_hand,unit_cost,currency from inventory_aggregate_cost_layers
   where company_id=$1 and catalog_part_id=$2 order by received_at,id`,[positive.companyId,positive.partId])).rows;
 assert.deepEqual(layers,[
  {source_kind:'reconciliation',quantity_on_hand:'5.000',unit_cost:'10.0000',currency:'USD'},
  {source_kind:'position_count',quantity_on_hand:'2.000',unit_cost:null,currency:null},
 ]);
 const positiveAudit=(await query(`select allocation.quantity_delta,allocation.unit_cost,allocation.currency,operation.count_session_id
   from inventory_position_count_cost_allocations allocation join inventory_position_operations operation
    on operation.company_id=allocation.company_id and operation.id=allocation.operation_id
   where allocation.company_id=$1 and allocation.count_line_id=$2`,[positive.companyId,ready.line.id])).rows;
 assert.deepEqual(positiveAudit,[{quantity_delta:'2.000',unit_cost:null,currency:null,count_session_id:ready.count.id}]);
 const snapshot=await getStockTaskSnapshot(new URLSearchParams({locationId:positive.source,catalogPartId:positive.partId}),positive.context);
 let transfer=(await postStockTask({action:'transfer',locationId:positive.source,catalogPartId:positive.partId,quantity:7,
  sourceAllocations:[{positionId:positive.sourceBin,quantity:7}],expectedBalanceRevision:snapshot.revision,reason:'Counted stock transfer',holder:'Carrier',destinationId:positive.destination,idempotencyKey:randomUUID()},positive.context)).task;
 transfer=(await postStockTask({action:'receive_transfer',locationId:positive.destination,taskId:transfer.id,expectedVersion:transfer.version,quantity:7,
  targetPositionId:positive.destinationBin,reason:'Counted stock receipt',holder:'Receiver',idempotencyKey:randomUUID()},positive.context)).task;
 assert.equal(transfer.status,'received');
 const pricing=await getInventorySellingPolicy({catalogPartId:positive.partId,companyIds:[positive.companyId],locationIds:[positive.destination],locationId:positive.destination,isAdmin:false});
 assert.deepEqual(pricing.availableBatches.map(batch=>({quantity:batch.availableQuantity,cost:batch.unitCost,position:batch.placementStatus})),[
  {quantity:'5',cost:'10.0000',position:'exact'},{quantity:'2',cost:null,position:'exact'},
 ]);
 const assetId=randomUUID(),workorderId=randomUUID();
 await query("insert into assets(id,company_id,location_id,provider,name,unit_no) values($1,$2,$3,'manual','Count truck','COUNT-1')",[assetId,positive.companyId,positive.destination]);
 await query(`insert into operational_workorders(id,company_id,serial,asset_id,location_id,created_by_user_id,concern,status)
   values($1,$2,$3,$4,$5,$6,'Use counted stock','in_progress')`,[workorderId,positive.companyId,`WO-${workorderId}`,assetId,positive.destination,positive.actorId]);
 const usage=await reserveAggregateWorkorderUsage({workorderId,catalogPartId:positive.partId,sourcePositionId:positive.destinationBin,
  companyIds:[positive.companyId],locationIds:[positive.destination],isAdmin:false,actorId:positive.actorId,quantity:7,uomCode:'ea',repairOrder:'Install counted stock',idempotencyKey:randomUUID(),requestHash:'a'.repeat(64)});
 assert.equal(usage.kind,'reserved');const client=await getPool().connect();try{await client.query('begin');
  await markAggregateUsagesPending(client,{workorderId,companyId:positive.companyId,actorId:positive.actorId,includeQuantity:true});
  await consumeAggregateUsagesForApproval(client,{workorderId,companyId:positive.companyId,actorId:positive.actorId});await client.query('commit');
 }catch(error){await client.query('rollback');throw error;}finally{client.release();}
 const consumed=(await query(`select item.quantity_on_hand physical,balance.quantity positioned,
  (select coalesce(sum(quantity_on_hand),0) from inventory_aggregate_cost_layers where company_id=$1 and location_id=$2 and catalog_part_id=$3) cost
  from inventory_items item join inventory_position_balances balance on balance.company_id=item.company_id and balance.inventory_item_id=item.id and balance.position_id=$4
  where item.company_id=$1 and item.location_id=$2 and item.catalog_part_id=$3`,[positive.companyId,positive.destination,positive.partId,positive.destinationBin])).rows[0];
 assert.deepEqual(consumed,{physical:'0.000',positioned:'0.000',cost:'0.000'});

 const negative=await scenario({label:'negative',layers:[{quantity:2,cost:10},{quantity:3,cost:20}]});
 const oldestLayer=(await query("select id from inventory_aggregate_cost_layers where company_id=$1 and catalog_part_id=$2 order by received_at,id limit 1",[negative.companyId,negative.partId])).rows[0];
 const activeRevision=(await query(`insert into inventory_aggregate_cost_layer_revisions(
   company_id,cost_layer_id,version,unit_cost,currency,reason,created_by,idempotency_key,request_hash)
   values($1,$2,1,11,'USD','Count-time correction',$3,$4,$5) returning id`,
  [negative.companyId,oldestLayer.id,negative.actorId,randomUUID(),'b'.repeat(64)])).rows[0];
 const negativeReady=await readyCount(negative,2,'negative');
 assert.equal((await applyPositionCountCorrection(negativeReady.input)).kind,'applied');
 assert.deepEqual(await totals(negative),{physical:'2.000',positioned:'2.000',cost:'2.000',cost_position:'2.000'});
 const negativeLayers=(await query(`select quantity_on_hand,unit_cost from inventory_aggregate_cost_layers where company_id=$1 and catalog_part_id=$2 order by received_at,id`,[negative.companyId,negative.partId])).rows;
 assert.deepEqual(negativeLayers,[{quantity_on_hand:'0.000',unit_cost:'10.0000'},{quantity_on_hand:'2.000',unit_cost:'20.0000'}]);
 const negativeAudit=(await query(`select quantity_delta,unit_cost,cost_revision_id from inventory_position_count_cost_allocations
   where company_id=$1 and count_line_id=$2 order by allocation_ordinal`,[negative.companyId,negativeReady.line.id])).rows;
 assert.deepEqual(negativeAudit,[{quantity_delta:'-2.000',unit_cost:'11.0000',cost_revision_id:activeRevision.id},{quantity_delta:'-1.000',unit_cost:'20.0000',cost_revision_id:null}]);
 await query(`insert into inventory_aggregate_cost_layer_revisions(
   company_id,cost_layer_id,version,unit_cost,currency,reason,previous_revision_id,created_by,idempotency_key,request_hash)
   values($1,$2,2,12,'USD','Later correction',$3,$4,$5,$6)`,
  [negative.companyId,oldestLayer.id,activeRevision.id,negative.actorId,randomUUID(),'c'.repeat(64)]);
 assert.deepEqual((await query(`select unit_cost,cost_revision_id from inventory_position_count_cost_allocations
   where company_id=$1 and count_line_id=$2 and allocation_ordinal=1`,[negative.companyId,negativeReady.line.id])).rows[0],
  {unit_cost:'11.0000',cost_revision_id:activeRevision.id});
 const negativeSnapshot=await getStockTaskSnapshot(new URLSearchParams({locationId:negative.source,catalogPartId:negative.partId}),negative.context);
 const negativeTransfer=(await postStockTask({action:'transfer',locationId:negative.source,catalogPartId:negative.partId,quantity:2,
  sourceAllocations:[{positionId:negative.sourceBin,quantity:2}],expectedBalanceRevision:negativeSnapshot.revision,reason:'Negative count transfer',holder:'Carrier',destinationId:negative.destination,idempotencyKey:randomUUID()},negative.context)).task;
 await postStockTask({action:'receive_transfer',locationId:negative.destination,taskId:negativeTransfer.id,expectedVersion:negativeTransfer.version,quantity:2,
  targetPositionId:negative.destinationBin,reason:'Negative count receipt',holder:'Receiver',idempotencyKey:randomUUID()},negative.context);
 assert.deepEqual((await query(`select
  (select quantity_on_hand from inventory_items where company_id=$1 and location_id=$2 and catalog_part_id=$3) physical,
  (select coalesce(sum(quantity_on_hand),0) from inventory_aggregate_cost_layers where company_id=$1 and location_id=$2 and catalog_part_id=$3) cost`,[negative.companyId,negative.source,negative.partId])).rows[0],{physical:'0.000',cost:'0.000'});
});

test("position count cost correction fails closed and preserves measured precision",{skip:!run},async()=>{
 const inconsistent=await scenario({label:'inconsistent',quantity:5,layers:[{quantity:2,cost:10}]});const blocked=await readyCount(inconsistent,1,'inconsistent');
 assert.equal((await applyPositionCountCorrection(blocked.input)).kind,'reconciliation_required');
 assert.deepEqual(await totals(inconsistent),{physical:'5.000',positioned:'5.000',cost:'2.000',cost_position:'2.000'});
 assert.equal((await getPositionCount({...inconsistent.scope,countId:blocked.count.id})).status,'ready');
 assert.equal((await query("select count(*)::int count from inventory_position_count_cost_allocations where company_id=$1",[inconsistent.companyId])).rows[0].count,0);

 const missingPositive=await scenario({label:'missing-positive',quantity:5,layers:[]});const missingPositiveReady=await readyCount(missingPositive,7,'missing-positive');
 assert.equal((await applyPositionCountCorrection(missingPositiveReady.input)).kind,'reconciliation_required');
 assert.deepEqual(await totals(missingPositive),{physical:'5.000',positioned:'5.000',cost:'0',cost_position:'0'});
 assert.equal((await query("select count(*)::int count from inventory_position_count_cost_allocations where company_id=$1",[missingPositive.companyId])).rows[0].count,0);

 const overstated=await scenario({label:'overstated'});
 await query("update inventory_aggregate_cost_layer_positions set quantity_on_hand=6 where company_id=$1 and position_id=$2",[overstated.companyId,overstated.sourceBin]);
 const overstatedReady=await readyCount(overstated,3,'overstated');
 assert.equal((await applyPositionCountCorrection(overstatedReady.input)).kind,'reconciliation_required');
 assert.deepEqual(await totals(overstated),{physical:'5.000',positioned:'5.000',cost:'5.000',cost_position:'6.000'});
 assert.equal((await query("select count(*)::int count from inventory_position_count_cost_allocations where company_id=$1",[overstated.companyId])).rows[0].count,0);

 const reserved=await scenario({label:'reserved'});
 await query("update inventory_aggregate_cost_layers set quantity_reserved=4 where company_id=$1 and catalog_part_id=$2",[reserved.companyId,reserved.partId]);
 await query("update inventory_aggregate_cost_layer_positions set quantity_reserved=4 where company_id=$1 and position_id=$2",[reserved.companyId,reserved.sourceBin]);
 const reservedReady=await readyCount(reserved,1,'reserved');
 assert.equal((await applyPositionCountCorrection(reservedReady.input)).kind,'reconciliation_required');
 assert.deepEqual(await totals(reserved),{physical:'5.000',positioned:'5.000',cost:'5.000',cost_position:'5.000'});
 assert.equal((await query("select count(*)::int count from inventory_position_count_cost_allocations where company_id=$1",[reserved.companyId])).rows[0].count,0);

 const measured=await scenario({label:'measured',quantity:1.5,uomCode:'gal',trackingMode:'measured_bulk',layers:[{quantity:1.5,cost:4}]});
 const measuredReady=await readyCount(measured,1.125,'measured');assert.equal((await applyPositionCountCorrection(measuredReady.input)).kind,'applied');
 assert.deepEqual(await totals(measured),{physical:'1.125',positioned:'1.125',cost:'1.125',cost_position:'1.125'});
 assert.equal((await query("select quantity_delta from inventory_position_count_cost_allocations where company_id=$1",[measured.companyId])).rows[0].quantity_delta,'-0.375');
});
