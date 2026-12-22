import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {executeAskPlan} from './ask-analytics.service.js';
import {saveNormalizedModulePolicy} from '../../db/repositories/module-access-rules.repo.js';
import {executeAskRepairCostPlan} from './ask-repair-costs.service.js';
import {appendWorkorderRepairCost,readWorkorderRepairCosts} from '../../db/repositories/workorder-repair-costs.repo.js';

const database = process.env.ASK_TEST_DATABASE_URL;

test('recorded cost coverage preserves null, verified zero and known partial subtotals', async () => {
  const authorized = {companyId:'company',company:{name:'company'},locations:[{id:'yard',name:'yard'}]};
  const scope = {metric:'repair_cost_coverage',groupBy:['vehicle'],filters:{},period:{from:'2026-12-01',to:'2026-12-31'},timezone:'UTC',currency:'USD'};
  const records = [
    {asset_id:'a',vehicle:'Truck A',coverage:null},
    {asset_id:'b',vehicle:'Truck B',coverage:{parts:true,labor:true,vendor:true}},
    {asset_id:'c',vehicle:'Truck C',coverage:{parts:true,labor:true,vendor:true},
      parts_amount:'10.25',labor_minutes:'60',labor_amount:'11.75',vendor_incomplete:true},
  ];
  const report = await executeAskRepairCostPlan(scope,authorized,null,{client:{query:async()=>({rows:records})}});
  assert.deepEqual(report.tables[0].rows.map(row=>[row.value,row.knownSubtotal,row.unknownCount,row.laborMinutes]),[
    [null,null,'1',null],['0.00','0.00','0','0'],[null,'22.00','1','60'],
  ]);
});

test('migrated repair evidence is tenant-scoped, versioned, reversed, and queried with complete-cost coverage', {skip:!database}, async () => {
  const candidate = new URL(database);
  assert.ok(['127.0.0.1','localhost','[::1]'].includes(candidate.hostname) && /^\/ask_build_test_[a-f0-9]{32}$/.test(candidate.pathname));
  const pool = new pg.Pool({connectionString:database});
  const companyId = randomUUID(), otherCompanyId = randomUUID(), locationId = randomUUID();
  const otherLocationId = randomUUID(), actorId = randomUUID(), workorderId = randomUUID(), otherWorkorderId = randomUUID();
  const laborId = randomUUID(), revisionId = randomUUID(), currentRevision = randomUUID();
  const scope = {companyId,locationId,workorderId,actorId};
  const authorized = {companyId,company:{name:'Repair QA'},locations:[{id:locationId,name:'QA yard'}]};
  const plan = {metric:'repair_cost_coverage',groupBy:['yard'],filters:{},period:{from:'2026-12-01',to:'2026-12-31'},timezone:'UTC',currency:'USD'};
  const read = async (overrides={}) => (await executeAskRepairCostPlan({...plan,...overrides},authorized,null,{client:pool})).tables[0].rows[0];
  const command = (kind,version,fields) => ({kind,version,requestId:randomUUID(),evidenceReference:'QA evidence',...fields});
  const snapshot = () => readWorkorderRepairCosts(scope,{client:pool});
  const review = async (version,coverage) => command('review',version,{
    coverage,expectedSourceFingerprint:(await snapshot()).sourceFingerprint,
  });
  try {
    await pool.query("insert into user_profiles(id,display_name) values ($1,'Actual repair QA')",[actorId]);
    await pool.query("insert into companies(id,slug,name) values($1,$2,'Repair QA'),($3,$4,'Other QA')",[companyId,`repair-${companyId}`,otherCompanyId,`repair-${otherCompanyId}`]);
    await pool.query("insert into locations(id,company_id,name) values($1,$2,'Cost shop'),($3,$4,'Other cost shop')",[locationId,companyId,otherLocationId,otherCompanyId]);
    await pool.query(`insert into operational_workorders(id,company_id,serial,location_id,created_by_user_id,status,closed_at)
      values($1,$2,$3,$4,$5,'closed','2026-12-03Z'),($6,$7,$8,$9,$5,'closed','2026-12-03Z')`,
    [workorderId,companyId,`COST-${workorderId}`,locationId,actorId,otherWorkorderId,otherCompanyId,`COST-${otherWorkorderId}`,otherLocationId]);
    await pool.query(`insert into workorder_labor_entries(id,company_id,workorder_id,mechanic_user_id,minutes,work_date,created_by_user_id,request_hash,version)
      values($1,$2,$3,$4,90,'2026-12-02',$4,repeat('a',64),2)`,[laborId,companyId,workorderId,actorId]);
    await pool.query(`insert into workorder_labor_entry_revisions(id,company_id,workorder_id,entry_id,version,minutes,work_date,correction_reason,changed_by_user_id)
      values($1,$2,$3,$4,1,60,'2026-12-01','',$5),($6,$2,$3,$4,2,90,'2026-12-02','QA correction',$5)`,
    [revisionId,companyId,workorderId,laborId,actorId,currentRevision]);
    assert.equal((await read()).value,null);
    assert.equal((await read({metric:'actual_labor_minutes'})).value,'90');
    await assert.rejects(()=>appendWorkorderRepairCost(scope,command('labor',0,{amount:'45',currency:'USD',laborRevisionId:revisionId}),{pool}),{code:'REPAIR_COST_LABOR_CHANGED'});
    await assert.rejects(()=>appendWorkorderRepairCost({...scope,companyId:otherCompanyId},command('review',0,{coverage:{parts:true,labor:true,vendor:true},expectedSourceFingerprint:'a'.repeat(64)}),{pool}),{statusCode:404});
    const labor = command('labor',0,{amount:'45',currency:'USD',laborRevisionId:currentRevision});
    assert.equal((await appendWorkorderRepairCost(scope,labor,{pool})).version,1);
    assert.equal((await appendWorkorderRepairCost(scope,labor,{pool})).version,1);
    await assert.rejects(()=>appendWorkorderRepairCost(scope,{...labor,amount:'46'},{pool}),{code:'REPAIR_COST_REPLAY_MISMATCH'});
    const bill = command('vendor_bill',1,{amount:'30',currency:'EUR',vendorName:'Outside QA',billReference:'BILL-QA',billLine:'1',onlyOutsourcedServices:true});
    const posted = await appendWorkorderRepairCost(scope,bill,{pool});
    const billId = posted.events[0].id;
    await assert.rejects(()=>appendWorkorderRepairCost(scope,{...bill,requestId:randomUUID(),version:2},{pool}),{code:'REPAIR_COST_DUPLICATE_BILL'});
    const coverage = {parts:true,labor:true,vendor:true};
    await appendWorkorderRepairCost(scope,await review(2,coverage),{pool});
    const partial = await read();
    assert.deepEqual([partial.value,partial.knownSubtotal,partial.vendorUnknown,partial.jobs],[null,'45.00','1','1']);
    assert.equal((await read({metric:'repair_known_vendor_cost',currency:'EUR'})).value,'30.00');
    const correction = command('vendor_correction',3,{correctsId:billId,amount:'31.25',currency:'EUR'});
    const corrected = await appendWorkorderRepairCost(scope,correction,{pool});
    assert.equal(corrected.events[0].correctsId,billId);
    assert.equal((await appendWorkorderRepairCost(scope,correction,{pool})).version,4);
    await assert.rejects(()=>appendWorkorderRepairCost(scope,{...correction,amount:'31.26'},{pool}),{code:'REPAIR_COST_REPLAY_MISMATCH'});
    await assert.rejects(()=>appendWorkorderRepairCost(scope,command('vendor_correction',4,{correctsId:randomUUID(),amount:'15',currency:'USD'}),{pool}),{code:'REPAIR_COST_BILL_NOT_FOUND'});
    const otherScope={companyId:otherCompanyId,locationId:otherLocationId,workorderId:otherWorkorderId,actorId};
    await assert.rejects(()=>appendWorkorderRepairCost(otherScope,command('vendor_correction',0,{correctsId:billId,amount:'15',currency:'USD'}),{pool}),{code:'REPAIR_COST_BILL_NOT_FOUND'});

    assert.equal((await read({metric:'repair_known_vendor_cost',currency:'EUR'})).value,'31.25','only the latest verified amount remains effective');
    const reversed = await appendWorkorderRepairCost(scope,command('vendor_reversal',4,{reversesId:billId}),{pool});
    assert.deepEqual([reversed.events[0].amount,reversed.events[0].currency],['31.2500','EUR']);
    assert.equal((await read()).value,null,'new evidence invalidates previous review');
    await assert.rejects(()=>appendWorkorderRepairCost(scope,command('vendor_reversal',5,{reversesId:billId}),{pool}),{code:'REPAIR_COST_ALREADY_REVERSED'});
    await assert.rejects(()=>appendWorkorderRepairCost(scope,command('vendor_correction',5,{correctsId:billId,amount:'2',currency:'EUR'}),{pool}),{code:'REPAIR_COST_ALREADY_REVERSED'});
    await appendWorkorderRepairCost(scope,await review(5,coverage),{pool});
    const total = await read({metric:'repair_total_cost'});
    assert.deepEqual([total.value,total.partsAmount,total.laborAmount,total.vendorAmount,total.completeJobs],['45.00','0.00','45.00','0.00','1']);
    const partId=randomUUID(), usageId=randomUUID(), layerId=randomUUID();
    await pool.query("insert into parts_catalog(id,company_id,normalized_part_number,part_number,description,uom_code,tracking_mode) values($1,$2,'QAPART','QA-PART','Tracked part','gal','quantity')",[partId,companyId]);
    await pool.query("update operational_workorders set form_data=jsonb_build_object('parts',jsonb_build_array(jsonb_build_object('catalogPartId',$2::text,'partNo','QA-PART','qty','2','uomCode','gal'))) where id=$1",[workorderId,partId]);
    await pool.query(`insert into workorder_aggregate_part_usages(id,company_id,workorder_id,location_id,catalog_part_id,quantity,uom_code,tracking_mode,status,created_by_user_id,idempotency_key,request_hash,pending_at,consumed_at)
      values($1,$2,$3,$4,$5,2,'gal','quantity','consumed',$6,'qa-part',repeat('a',64),'2026-11-15Z','2026-11-15Z')`,[usageId,companyId,workorderId,locationId,partId,actorId]);
    await pool.query(`insert into inventory_aggregate_cost_layers(id,company_id,location_id,catalog_part_id,source_kind,received_quantity,quantity_on_hand,uom_code,unit_cost,currency,received_at)
      values($1,$2,$3,$4,'reconciliation',2,0,'gal',4,'USD','2026-11-14Z')`,[layerId,companyId,locationId,partId]);
    await pool.query("insert into inventory_aggregate_usage_cost_allocations(company_id,usage_id,cost_layer_id,quantity,status) values($1,$2,$3,2,'consumed')",[companyId,usageId,layerId]);
    const stale = await read({metric:'repair_total_cost'});
    assert.deepEqual([stale.value,stale.knownSubtotal,stale.partsAmount],[null,'53.00','8.00'],'new tracked usage invalidates an earlier review while preserving known amounts');
    await appendWorkorderRepairCost(scope,await review(6,coverage),{pool});
    const tracked = await read({metric:'repair_total_cost'});
    assert.deepEqual([tracked.value,tracked.partsAmount,tracked.partsUnknown],['53.00','8.00','0'],'quote does not duplicate the actual allocation or block completeness');
    const loaded=await snapshot();
    assert.equal(loaded.version,7);
    assert.match(loaded.sourceFingerprint,/^[0-9a-f]{64}$/);
    await pool.query(`insert into inventory_aggregate_cost_layer_revisions(company_id,cost_layer_id,version,unit_cost,currency,reason,created_by,idempotency_key,request_hash)
      values($1,$2,1,5,'USD','QA later source correction',$3,'qa-price-revision',repeat('b',64))`,[companyId,layerId,actorId]);
    const revised=await read();
    assert.deepEqual([revised.value,revised.knownSubtotal,revised.partsAmount],[null,'55.00','10.00']);
    await assert.rejects(()=>appendWorkorderRepairCost(scope,command('review',7,{
      coverage,expectedSourceFingerprint:loaded.sourceFingerprint,
    }),{pool}),{code:'REPAIR_COST_SOURCE_CHANGED',statusCode:409});
    const refreshed=await snapshot();
    assert.equal(refreshed.version,loaded.version,'the other source writer did not edit the repair cost ledger');
    assert.notEqual(refreshed.sourceFingerprint,loaded.sourceFingerprint);
    assert.equal(refreshed.coverageCurrent,false);
    const confirmed=await appendWorkorderRepairCost(scope,await review(refreshed.version,coverage),{pool});
    assert.equal(confirmed.coverageCurrent,true);
    assert.equal((await read()).value,'55.00');



    await pool.query(`insert into workorder_manual_part_evidence(evidence_id,company_id,workorder_id,source_ordinal,original_part,original_hash)
      values($1,$2,$3,0,'{"partNo":"Legacy physical use","qty":"1","uomCode":"ea"}',repeat('a',64))`,[randomUUID(),companyId,workorderId]);
    const manual = await read();
    assert.deepEqual([manual.value,manual.knownSubtotal,manual.partsUnknown],[null,'55.00','1'],'unresolved physical manual evidence remains incomplete');
    const candidateReviews = await Promise.all([review(8,coverage),review(8,{...coverage,parts:false})]);
    const competing = await Promise.allSettled(candidateReviews.map(candidate=>appendWorkorderRepairCost(scope,candidate,{pool})));
    assert.equal(competing.filter(result=>result.status==='fulfilled').length,1);
    assert.equal(competing.find(result=>result.status==='rejected').reason.code,'REPAIR_COST_VERSION_CONFLICT');
    await pool.query("update operational_workorders set closed_at='2027-01-01T08:30:00Z' where id=$1",[workorderId]);
    const calendar={period:{from:'2026-12-01',to:'2027-01-02'},timezone:'America/Los_Angeles',groupBy:['month']};
    const monthlyCost=await executeAskRepairCostPlan({...plan,...calendar,metric:'repair_known_labor_cost'},authorized,null,{client:pool});
    assert.deepEqual(monthlyCost.tables[0].rows.map(row=>[row.month,row.value]),[['2027-01-01','45.00']]);
    const monthlyTime=await executeAskRepairCostPlan({...plan,...calendar,metric:'actual_labor_minutes'},authorized,null,{client:pool});
    assert.deepEqual(monthlyTime.tables[0].rows.map(row=>[row.month,row.value]),[['2026-12-01','90']],'Time keeps work-log dates while cost uses workorder close dates');



  } finally {
    await pool.end();
  }
});

async function receiptBillFixture(pool) {
  const companyId=randomUUID(), locationId=randomUUID(), otherLocationId=randomUUID(), actorId=randomUUID(), workorderId=randomUUID();
  const supplierId=randomUUID(), receiptId=randomUUID(), receiptLineId=randomUUID(), partId=randomUUID();
  await pool.query("insert into user_profiles(id,display_name) values($1,'Repair match QA')",[actorId]);
  await pool.query("insert into companies(id,slug,name) values($1,$2,'Repair match QA')",[companyId,`match-${companyId}`]);
  await pool.query("insert into locations(id,company_id,name) values($1,$2,'First QA yard'),($3,$2,'Second QA yard')",[locationId,companyId,otherLocationId]);
  await pool.query(`insert into operational_workorders(id,company_id,serial,location_id,created_by_user_id,status,closed_at)
    values($1,$2,$3,$4,$5,'closed','2026-12-03Z')`,[workorderId,companyId,`MATCH-${workorderId}`,locationId,actorId]);
  await pool.query("insert into inventory_suppliers(id,company_id,name) values($1,$2,'QA Vendor')",[supplierId,companyId]);
  await pool.query("insert into parts_catalog(id,company_id,normalized_part_number,part_number,description,uom_code,tracking_mode) values($1,$2,'MATCHPART','MATCH-PART','Matched part','gal','quantity')",[partId,companyId]);
  await pool.query(`insert into inventory_receipts(id,company_id,location_id,provider,idempotency_key,provider_marker,created_by,status,confirmed_at)
    values($1,$2,$3,'local_direct','qa-match-receipt',$4,$5,'confirmed','2026-12-02Z')`,[receiptId,companyId,locationId,`match:${receiptId}`,actorId]);
  await pool.query(`insert into inventory_receipt_lines(id,company_id,receipt_id,line_index,catalog_part_id,product_external_id,part_number,quantity,uom_code,tracking_mode)
    values($1,$2,$3,0,$4,'local:match','MATCH-PART',8,'gal','aggregate')`,[receiptLineId,companyId,receiptId,partId]);
  const scope = {companyId,locationId,workorderId,actorId};
  const makeBill = async (reference, matched) => {
    const billId=randomUUID();
    await pool.query(`insert into inventory_supplier_bills(id,company_id,location_id,supplier_id,reference,currency,subtotal,tax,due_date,created_by)
      values($1,$2,$3,$4,$5,'USD',100,0,'2026-12-15',$6)`,[billId,companyId,locationId,supplierId,reference,actorId]);
    if (matched) await matchBill(billId);
    return billId;
  };
  const matchBill = billId => pool.query("insert into inventory_bill_receipt_allocations(company_id,bill_id,receipt_line_id,quantity) values($1,$2,$3,1)",[companyId,billId,receiptLineId]);
  const vendorBill = (version,reference,line='1') => ({kind:'vendor_bill',version,requestId:randomUUID(),evidenceReference:'QA verified service line',
    amount:'25',currency:'USD',vendorName:'qa VENDOR',billReference:reference,billLine:line,onlyOutsourcedServices:true});
  const review = async (version,reviewScope=scope) => ({
    kind:'review',version,requestId:randomUUID(),evidenceReference:'QA explicit coverage review',
    expectedSourceFingerprint:(await readWorkorderRepairCosts(reviewScope,{client:pool})).sourceFingerprint,
    coverage:{parts:true,labor:true,vendor:true},
  });
  const read = async (yard=locationId) => executeAskRepairCostPlan({
    metric:'repair_cost_coverage',groupBy:['yard'],period:{from:'2026-12-01',to:'2026-12-31'},timezone:'UTC',currency:'USD',
  },{companyId,company:{name:'Repair QA'},locations:[{id:yard,name:'QA yard'}]},null,{client:pool});
  return {scope,otherLocationId,vendorBill,makeBill,matchBill,review,read};
}

function guardedCostTestPool() {
  const candidate=new URL(database);
  assert.ok(['127.0.0.1','localhost','[::1]'].includes(candidate.hostname) && /^\/ask_build_test_[a-f0-9]{32}$/.test(candidate.pathname));
  return new pg.Pool({connectionString:database});
}

test('matched inventory bills cannot double count as repair services in either posting order', {skip:!database}, async()=>{
  const pool=guardedCostTestPool();
  try {
    const fixture=await receiptBillFixture(pool);
    const {scope,makeBill,matchBill,vendorBill,review,read}=fixture;
    await makeBill('Source-A',true);
    await assert.rejects(()=>appendWorkorderRepairCost(scope,vendorBill(0,'source-a','distinct-service-line'),{pool}),
      {code:'REPAIR_COST_STOCK_BILL'});
    const lateHeader=await makeBill('Source-B',false);
    assert.equal((await appendWorkorderRepairCost(scope,vendorBill(0,'source-b'),{pool})).version,1);
    await appendWorkorderRepairCost(scope,await review(1),{pool});
    const before=(await read()).tables[0].rows[0];
    assert.deepEqual([before.value,before.vendorAmount],['25.00','25.00']);
    await matchBill(lateHeader);
    const after=(await read()).tables[0].rows[0];
    assert.deepEqual([after.value,after.vendorAmount,after.vendorUnknown],[null,null,'1']);
    assert.equal((await appendWorkorderRepairCost(scope,vendorBill(2,'different-reference'),{pool})).version,3);
    const distinct=(await read()).tables[0].rows[0];
    assert.deepEqual([distinct.value,distinct.vendorAmount],[null,'25.00']);
  } finally { await pool.end(); }
});

test('closed job can move yards without inheriting the old yard review or returning old evidence', {skip:!database}, async()=>{
  const pool=guardedCostTestPool();
  try {
    const {scope,otherLocationId,vendorBill,review,read}=await receiptBillFixture(pool);
    await appendWorkorderRepairCost(scope,vendorBill(0,'Old yard bill'),{pool});
    await appendWorkorderRepairCost(scope,await review(1),{pool});
    assert.equal((await read()).tables[0].rows[0].value,'25.00');
    await pool.query("update operational_workorders set location_id=$1 where company_id=$2 and id=$3",
      [otherLocationId,scope.companyId,scope.workorderId]);
    assert.deepEqual((await read()).tables[0].rows,[]);
    const movedScope={...scope,locationId:otherLocationId};
    const reviewed=await appendWorkorderRepairCost(movedScope,await review(0,movedScope),{pool});
    assert.equal(reviewed.version,1);
    assert.equal(reviewed.events.length,1);
    const moved=await read(otherLocationId);
    const row=moved.tables[0].rows[0];
    assert.deepEqual([row.value,row.vendorAmount,row.vendorUnknown],[null,null,'1']);
    assert.equal(moved.sources[0].href,`/?workorder=${scope.workorderId}&section=parts`);
    assert.equal(row.href,moved.sources[0].href);
  } finally { await pool.end(); }
});


test('repair costs and actual labor time intersect vehicle type and identity', {skip:!database}, async()=>{
  const pool=guardedCostTestPool();
  try {
    const {scope,vendorBill}=await receiptBillFixture(pool);
    const {companyId,locationId,actorId,workorderId}=scope;
    const truck=randomUUID(), trailer=randomUUID(), trailerJob=randomUUID(), unassignedJob=randomUUID();
    await pool.query("insert into assets(id,company_id,unit_no,unit_type,location_id) values($1,$3,'QA Truck','Truck',$4),($2,$3,'QA Trailer','Trailer',$4)",
      [truck,trailer,companyId,locationId]);
    await pool.query('update operational_workorders set asset_id=$1 where company_id=$2 and id=$3',[truck,companyId,workorderId]);
    await pool.query(`insert into operational_workorders(id,company_id,serial,location_id,created_by_user_id,asset_id,status,closed_at)
      values($1,$3,'QA trailer repair',$4,$5,$6,'closed','2026-12-03Z'),
            ($2,$3,'QA unassigned repair',$4,$5,null,'closed','2026-12-03Z')`,
    [trailerJob,unassignedJob,companyId,locationId,actorId,trailer]);
    await pool.query(`insert into workorder_labor_entries(id,company_id,workorder_id,mechanic_user_id,minutes,work_date,created_by_user_id,request_hash)
      values(gen_random_uuid(),$1,$3,$2,15,'2026-12-02',$2,repeat('a',64)),
            (gen_random_uuid(),$1,$4,$2,30,'2026-12-02',$2,repeat('b',64)),
            (gen_random_uuid(),$1,$5,$2,45,'2026-12-02',$2,repeat('c',64))`,[companyId,actorId,workorderId,trailerJob,unassignedJob]);
    await appendWorkorderRepairCost(scope,vendorBill(0,'QA Truck Service'),{pool});
    const context={actor:{id:actorId,role:'office'},companyIds:new Set([companyId]),companyRoles:new Map([[companyId,'office']]),
      locationIds:new Set([locationId]),permissions:new Set(['inventory:cost-read']),sessionMode:'standard'};
    const read=(metric,filters)=>executeAskPlan({
      metric,groupBy:['vehicle'],filters,period:{from:'2026-12-01',to:'2026-12-31'},timezone:'UTC',currency:'USD',order:'value_desc',
    },{companyId,locationIds:[locationId]},context,{client:pool});
    const cost=await read('repair_cost_coverage',{assetType:'Truck'});
    assert.notEqual(cost.type,'unavailable',cost.text);
    assert.equal(cost.scope.assetType,'Truck');
    assert.deepEqual(cost.tables[0].rows.map(row=>[row.vehicleId,row.value,row.knownSubtotal,row.vendorAmount,row.unknownCount]),
      [[truck,null,'25.00','25.00','1']]);

    for (const [metric,truckValue,trailerValue,unassignedValue] of [
      ['repair_cost_coverage',null,null,null],['actual_labor_minutes','15','30','45'],
    ]) {
      const rows=async filters=>(await read(metric,filters)).tables[0].rows.map(row=>[row.vehicleId,row.value]);
      assert.deepEqual(await rows({assetType:'Truck'}),[[truck,truckValue]]);
      assert.deepEqual(await rows({assetType:'Trailer'}),[[trailer,trailerValue]]);
      assert.deepEqual(await rows({assetType:'Other'}),[],'unassigned workorders have no vehicle type');
      assert.deepEqual(await rows({assetType:'Truck',vehicleId:truck}),[[truck,truckValue]]);
      assert.deepEqual(await rows({assetType:'Truck',vehicleId:trailer}),[]);
      assert.deepEqual(new Map(await rows({})),new Map([[truck,truckValue],[trailer,trailerValue],[null,unassignedValue]]));
    }
  } finally { await pool.end(); }
});

test('repair and actual time plans require Parts and Diagnosis detail access in every selected yard', {skip:!database}, async()=>{
  const pool=guardedCostTestPool();
  try {
    const {scope,otherLocationId}=await receiptBillFixture(pool);
    const {companyId,locationId,actorId}=scope;
    const locationIds=[locationId,otherLocationId];
    const context={actor:{id:actorId,role:'office'},companyIds:new Set([companyId]),companyRoles:new Map([[companyId,'office']]),
      locationIds:new Set(locationIds),permissions:new Set(['inventory:cost-read']),sessionMode:'standard'};
    const read=(metric,yards=locationIds,filters={})=>executeAskPlan({
      metric,groupBy:['yard'],filters,period:{from:'2026-12-01',to:'2026-12-31'},timezone:'UTC',currency:'USD',
    },{companyId,locationIds:yards},context,{client:pool});
    const metrics=['repair_cost_coverage','actual_labor_minutes'];
    for (const metric of metrics) assert.equal((await read(metric)).tables[0].id,metric);
    for (const moduleKey of ['parts','diagnosisRepair']) {
      await saveNormalizedModulePolicy({companyId,locationId:otherLocationId,actorId,
        moduleAccess:{office:{detail:{[moduleKey]:'hidden'}}}},{pool});
      for (const metric of metrics) {
        await assert.rejects(()=>read(metric),{statusCode:403});
        await assert.rejects(()=>read(metric,locationIds,{assetType:'Truck'}),{statusCode:403});
        assert.equal((await read(metric,[locationId])).tables[0].id,metric);
      }
    }
  } finally { await pool.end(); }
});

test('repair evidence links point to exact workorders and disclose the bounded source list', async()=>{
  const ids=Array.from({length:14},()=>randomUUID());
  const report=await executeAskRepairCostPlan({
    metric:'actual_labor_minutes',groupBy:[],period:{from:'2026-12-01',to:'2026-12-31'},timezone:'UTC',
  },{companyId:'company',company:{name:'QA'},locations:[{id:'yard',name:'Yard'}]},null,{client:{query:async()=>({
    rows:ids.map((id,index)=>({id,serial:`WO-${index+1}`,labor_minutes:'1'})),
  })}});
  assert.deepEqual(report.recordLinks.map(link=>link.href),ids.map(id=>`/?workorder=${id}&section=parts`));
  assert.deepEqual(report.sources.map(source=>source.href),ids.slice(0,12).map(id=>`/?workorder=${id}&section=parts`));
  assert.equal(report.tables[0].rows[0].href,undefined);
  assert.match(report.notices.join(' '),/12 of 14 contributing workorders/);
});

test('repair costs and work-log time support calendar buckets without summing incomplete totals', async () => {
 const authorized={companyId:'company',company:{name:'QA'},locations:[{id:'yard',name:'QA yard'}]};
 const plan={metric:'repair_total_cost',groupBy:['month','vehicle'],filters:{},period:{from:'2026-12-15',to:'2027-01-02'},timezone:'America/Los_Angeles',currency:'USD'};
 const records=[
  {id:'a',asset_id:'truck',vehicle:'Truck',day:'2026-12-31',coverage:{parts:true,labor:true,vendor:true},parts_amount:'10'},
  {id:'b',asset_id:'truck',vehicle:'Truck',day:'2027-01-01',coverage:null,parts_amount:'20'},
 ];
 const report=await executeAskRepairCostPlan(plan,authorized,null,{client:{query:async()=>({rows:records})}});
 assert.deepEqual(report.tables?.[0].rows.map(row=>[row.month,row.value,row.knownSubtotal]),[['2026-12-01','10.00','10.00'],['2027-01-01',null,'20.00']]);
 assert.deepEqual(report.charts.find(chart=>chart.title.includes('by month')).points[0].filter.period,{from:'2026-12-15',to:'2026-12-31'});
 const time=await executeAskRepairCostPlan({...plan,metric:'actual_labor_minutes',groupBy:['week']},authorized,null,{client:{query:async()=>({rows:[{day:'2026-12-06',labor_minutes:'30'},{day:'2026-12-07',labor_minutes:'60'}]})}});
 assert.deepEqual(time.tables?.[0].rows.map(row=>[row.week,row.value]),[['2026-11-30','30'],['2026-12-07','60']]);
});

test('missing repair currency identifies a resumable required field without querying costs',async()=>{
 const plan={metric:'repair_known_parts_cost',groupBy:['yard'],filters:{},period:{from:'2026-12-01',to:'2026-12-31'},timezone:'UTC'};
 const result=await executeAskRepairCostPlan(plan,{companyId:'company',locations:[]},null,{client:{query:()=>assert.fail('Missing currency cannot query costs')}});
 assert.equal(result.requiredField,'currency');assert.equal(result.type,'unavailable');
 assert.equal((await executeAskRepairCostPlan({...plan,currency:'XYZ'},{companyId:'company',locations:[]},null,{})).requiredField,undefined);
});
