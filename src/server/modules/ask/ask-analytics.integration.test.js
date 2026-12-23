import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { executeAskPlan, resolveAskEntities } from './ask-analytics.service.js';
import { PRODUCT_FAMILIES } from '../../../../shared/product-families.js';

const configPath=process.env.ASK_ANALYTICS_DATABASE_CONFIG;
test('fixed analytics queries execute against a migrated disposable PostgreSQL database', {skip:!configPath}, async()=>{
 const {DATABASE_URL}=JSON.parse(await readFile(configPath,'utf8'));
 const url=new URL(DATABASE_URL);
 if(!['localhost','127.0.0.1','[::1]'].includes(url.hostname) || !/^\/ask_build_test_[a-f0-9]{32}$/.test(url.pathname)) throw new Error('Only a named disposable local Ask database is allowed');
 const pool=new pg.Pool({connectionString:DATABASE_URL});
 const companyId='11111111-1111-4111-8111-111111111111',yard='22222222-2222-4222-8222-222222222222';
 const context={actor:{id:'user'},companyIds:new Set([companyId]),companyRoles:new Map([[companyId,'office']]),locationIds:new Set([yard]),permissions:new Set(['inventory:cost-read']),sessionMode:'standard'};
 const scope={companyId,locationIds:[yard]};
 const dimensions={received_quantity:['yard','part','day','supplier'],received_value:['yard','part','day','supplier'],consumed_quantity:['yard','part','day','vehicle'],consumed_jobs:['yard','part','day','vehicle'],consumed_known_cost:['yard','part','day','vehicle'],stock_on_hand:['yard','part'],stock_available:['yard','part'],workorder_count:['yard','day','vehicle','status'],workorder_turnaround_hours:['yard','day','vehicle','status'],inspection_count:['yard','day','vehicle','status'],inspection_due_count:['yard','day','vehicle','status'],service_plan_count:['yard','day','vehicle','status']};
 try {
  for(const [metric,groupBy] of Object.entries(dimensions)) {
   const db=await pool.connect();
   try {
    await db.query('begin read only');
    const client={query:async(sql,values)=> sql.includes('from companies')?{rows:[{id:companyId,name:'Test'}]}:sql.includes('from locations')?{rows:[{id:yard,company_id:companyId,name:'Test yard'}]}:db.query(sql,values)};
    const result=await executeAskPlan({metric,groupBy,filters:{},period:{from:'2026-01-01',to:'2026-12-31'},timezone:'UTC',currency:'USD'},scope,context,{client,authorizeProductModule:async()=>({})});
    assert.equal(result.tables[0].id,metric);
   } catch (error) { throw new Error(`${metric}: ${error.message}`,{cause:error}); }
   finally { await db.query('rollback');db.release(); }
  }
 } finally { await pool.end(); }
});

test('stock and workorder totals reconcile on isolated temporary records', {skip:!configPath}, async()=>{
 const {DATABASE_URL}=JSON.parse(await readFile(configPath,'utf8')); const url=new URL(DATABASE_URL);
 if(!['localhost','127.0.0.1','[::1]'].includes(url.hostname)||!/^\/ask_build_test_[a-f0-9]{32}$/.test(url.pathname)) throw new Error('Only a named disposable local Ask database is allowed');
 const pool=new pg.Pool({connectionString:DATABASE_URL}); const db=await pool.connect();
 const companyId='11111111-1111-4111-8111-111111111111',yard='22222222-2222-4222-8222-222222222222',part='33333333-3333-4333-8333-333333333333';
 const context={actor:{id:'user'},companyIds:new Set([companyId]),companyRoles:new Map([[companyId,'office']]),locationIds:new Set([yard]),permissions:new Set(['inventory:cost-read']),sessionMode:'standard'};
 const scope={companyId,locationIds:[yard]};
 try {
  await db.query('begin');
  await db.query("create temporary table parts_catalog(id uuid, company_id uuid, part_number text, tracking_mode text default 'aggregate') on commit drop");
  await db.query('create temporary table inventory_items(company_id uuid, location_id uuid, catalog_part_id uuid, source_provider text, uom_code text, quantity_on_hand numeric, quantity_reserved numeric) on commit drop');
  await db.query('create temporary table workorder_aggregate_part_usages(id uuid,company_id uuid,location_id uuid,workorder_id uuid,catalog_part_id uuid,quantity numeric,adjustment_total numeric,uom_code text,consumed_at timestamptz,status text) on commit drop');
  await db.query('create temporary table workorder_serialized_part_usages(id uuid,company_id uuid,location_id uuid,workorder_id uuid,catalog_part_id uuid,uom_code text,status text,unit_id uuid) on commit drop');
  await db.query('create temporary table inventory_unit_events(company_id uuid,usage_id uuid,event_type text,created_at timestamptz) on commit drop');
  await db.query('create temporary table inventory_reuse_cases(company_id uuid,usage_id uuid,installation_status text) on commit drop');
  await db.query('create temporary table inventory_stock_movements(company_id uuid,usage_id uuid,movement_type text,quantity_delta numeric,idempotency_key text,fill_event_id uuid) on commit drop');
  await db.query('create temporary table inventory_bulk_fill_events(id uuid,company_id uuid,location_id uuid,catalog_part_id uuid,asset_id uuid,quantity numeric,uom_code text,occurred_at timestamptz) on commit drop');
  await db.query('create temporary table inventory_bulk_fill_voids(company_id uuid,fill_event_id uuid) on commit drop');
  await db.query('create temporary table inventory_bulk_fill_cost_allocations(company_id uuid,fill_event_id uuid,quantity numeric,unit_cost numeric,currency text) on commit drop');
  await db.query(`create temporary view inventory_bulk_fill_evidence as
    select e.*,'standalone'::text as source_kind,case when v.fill_event_id is null then 'confirmed' else 'voided' end as evidence_status
    from inventory_bulk_fill_events e join inventory_stock_movements m on m.company_id=e.company_id and m.fill_event_id=e.id and m.movement_type='issue' and m.quantity_delta=-e.quantity
    left join inventory_bulk_fill_voids v on v.company_id=e.company_id and v.fill_event_id=e.id;
    create temporary view inventory_confirmed_bulk_fill_events as select * from inventory_bulk_fill_evidence where evidence_status='confirmed';`);
  await db.query('create temporary table assets(id uuid, company_id uuid, unit_no text, unit_type text, location_id uuid, vin text, name text) on commit drop');
  await db.query('create temporary table operational_workorders(id uuid, company_id uuid, location_id uuid, asset_id uuid, status text, created_at timestamptz, closed_at timestamptz, serial text) on commit drop');
  await db.query('create temporary table inventory_purchase_delivery_lines(id uuid,company_id uuid,delivery_id uuid,purchase_line_id uuid,receipt_line_id uuid,usable_quantity numeric,uom_code text) on commit drop');
  await db.query('create temporary table inventory_purchase_deliveries(id uuid,company_id uuid,location_id uuid,order_id uuid,status text,received_at timestamptz) on commit drop');
  await db.query('create temporary table inventory_purchase_lines(id uuid,company_id uuid,order_id uuid,catalog_part_id uuid,part_number text) on commit drop');
  await db.query('create temporary table inventory_purchase_orders(id uuid,company_id uuid,supplier_id uuid) on commit drop');
  await db.query('create temporary table inventory_suppliers(id uuid,company_id uuid,name text) on commit drop');
  await db.query("create temporary table inventory_receipt_lines(id uuid,company_id uuid,catalog_part_id uuid,currency text,unit_cost numeric,uom_code text default 'gal') on commit drop");
  await db.query(`insert into inventory_suppliers values ('10000000-0000-4000-8000-000000000001',$1,'Vendor')`,[companyId]);
  await db.query(`insert into inventory_purchase_orders values ('10000000-0000-4000-8000-000000000002',$1,'10000000-0000-4000-8000-000000000001')`,[companyId]);
  await db.query(`insert into inventory_purchase_lines values ('10000000-0000-4000-8000-000000000003',$1,'10000000-0000-4000-8000-000000000002',$2,'DEF')`,[companyId,part]);
  await db.query(`insert into inventory_purchase_deliveries values ('10000000-0000-4000-8000-000000000004',$1,$2,'10000000-0000-4000-8000-000000000002','posted','2026-12-01Z')`,[companyId,yard]);
  await db.query(`insert into inventory_receipt_lines values ('10000000-0000-4000-8000-000000000005',$1,$2,'USD',2.50)`,[companyId,part]);
  await db.query(`insert into inventory_purchase_delivery_lines values ('10000000-0000-4000-8000-000000000006',$1,'10000000-0000-4000-8000-000000000004','10000000-0000-4000-8000-000000000003','10000000-0000-4000-8000-000000000005',3.125,'gal')`,[companyId]);
  await db.query('create temporary table vehicle_service_plans(company_id uuid,origin_location_id uuid,asset_id uuid,state text,created_at timestamptz,origin_workorder_id uuid,id uuid default gen_random_uuid(),work_description text) on commit drop');
  await db.query(`insert into vehicle_service_plans values ($1,$2,null,'open','2026-12-01Z'),($1,$2,null,'resolved','2026-12-01Z'),($1,'44444444-4444-4444-8444-444444444444',null,'open','2026-12-01Z')`,[companyId,yard]);
  await db.query(`insert into inventory_receipt_lines values ('10000000-0000-4000-8000-000000000007',$1,$2,'USD',0.0050)`,[companyId,part]);
  await db.query(`insert into inventory_purchase_delivery_lines values ('10000000-0000-4000-8000-000000000008',$1,'10000000-0000-4000-8000-000000000004','10000000-0000-4000-8000-000000000003','10000000-0000-4000-8000-000000000007',1,'gal')`,[companyId]);
  await db.query("insert into parts_catalog values ($1,$2,'DEF')",[part,companyId]);
  await db.query("insert into inventory_items values ($1,$2,$3,'local','gal',12.125,2.250),($1,$2,$3,'local','gal',3,1),($1,'44444444-4444-4444-8444-444444444444',$3,'local','gal',99,0)",[companyId,yard,part]);
  await db.query("insert into operational_workorders values ('55555555-5555-4555-8555-555555555555',$1,$2,null,'closed','2026-12-01 00:00Z','2026-12-01 06:00Z'),('66666666-6666-4666-8666-666666666666',$1,$2,null,'closed','2026-12-01 00:00Z','2026-12-01 18:00Z'),('77777777-7777-4777-8777-777777777777',$1,$2,null,'open','2026-12-01 00:00Z',null)",[companyId,yard]);
  await db.query(`insert into workorder_aggregate_part_usages values
   ('80000000-0000-4000-8000-000000000001',$1,$2,'55555555-5555-4555-8555-555555555555',$3,1.500,0,'gal','2026-12-01Z','consumed'),
   ('80000000-0000-4000-8000-000000000002',$1,$2,'55555555-5555-4555-8555-555555555555',$3,2.500,-0.500,'gal','2026-12-01Z','consumed'),
   ('80000000-0000-4000-8000-000000000003',$1,'44444444-4444-4444-8444-444444444444','55555555-5555-4555-8555-555555555555',$3,99,0,'gal','2026-12-01Z','consumed')`,[companyId,yard,part]);
  await db.query("create temporary table locations(id uuid,company_id uuid,name text) on commit drop");
  await db.query("insert into locations values ($1,$2,'Test yard')",[yard,companyId]);
  await db.query(`alter table inventory_purchase_orders add column created_by uuid, add column number text, add column currency text;
    alter table inventory_purchase_lines add column unit_price numeric, add column description text;
    alter table inventory_purchase_deliveries add column invoice_run_id uuid, add column reference text;
    alter table inventory_purchase_delivery_lines add column outcome text, add column held_quantity numeric, add column rejected_quantity numeric, add column expected_quantity numeric, add column reason text;
    alter table inventory_receipt_lines add column line_total numeric, add column cost_source text;
    alter table parts_catalog add column manufacturer text`);
  const client={query:async(sql,values)=>sql.includes('from companies')?{rows:[{id:companyId,name:'Test'}]}:sql.includes('from locations')?{rows:[{id:yard,company_id:companyId,name:'Test yard'}]}:db.query(sql,values)};
  const base={groupBy:[],filters:{},period:{from:'2026-12-01',to:'2026-12-02'},timezone:'UTC'};
  const run=metric=>executeAskPlan({...base,metric},scope,context,{client,authorizeProductModule:async()=>({})});
  await db.query("update operational_workorders set serial='WO-'||left(id::text,4)");
  await db.query("update vehicle_service_plans set origin_workorder_id='55555555-5555-4555-8555-555555555555'");
  await db.query('create temporary table inspections(id uuid,company_id uuid,location_id uuid,asset_id uuid,inspection_number text,status text,requested_at timestamptz,due_at timestamptz) on commit drop');
  await db.query(`insert into inspections values(gen_random_uuid(),$1,$2,null,'IN-A','requested','2026-12-01Z','2020-01-01Z'),(gen_random_uuid(),$1,$2,null,'IN-B','completed','2026-12-01Z','2026-12-01Z'),(gen_random_uuid(),$1,gen_random_uuid(),null,'IN-OTHER','requested','2026-12-01Z','2026-12-01Z')`,[companyId,yard]);
  const linkedLabels=async metric=>(await run(metric)).recordLinks.map(link=>link.label).sort();
  assert.deepEqual(await linkedLabels('inspection_count'),['IN-A','IN-B']);
  const due=await executeAskPlan({...base,period:{from:'2020-01-01',to:'2020-01-02'},metric:'inspection_due_count'},scope,context,{client,authorizeProductModule:async()=>({})});
  assert.deepEqual(due.recordLinks.map(link=>link.label),['IN-A']);
  assert.match(due.recordLinks[0].href,/from=inspection&inspection=[a-f0-9-]+&anchor=summary/);
  assert.deepEqual(await linkedLabels('workorder_count'),['WO-5555','WO-6666','WO-7777']);
  assert.deepEqual(await linkedLabels('workorder_turnaround_hours'),['WO-5555','WO-6666']);
  assert.deepEqual(await linkedLabels('consumed_jobs'),['WO-5555']);
  assert.deepEqual(await linkedLabels('consumed_quantity'),['WO-5555']);
  assert.deepEqual(await linkedLabels('service_plan_count'),['WO-5555','WO-5555']);
  const planIds=(await run('service_plan_count')).recordLinks.map(link=>new URL(link.href,'https://test.local').searchParams.get('servicePlanId'));
  assert.deepEqual(planIds.sort(),(await db.query('select id from vehicle_service_plans where origin_location_id=$1',[yard])).rows.map(r=>r.id).sort());
  assert.match((await run('service_plan_count')).recordLinks[0].href,/workorder=55555555-5555-4555-8555-555555555555&section=service/);
  const compound=await executeAskPlan({...base,metrics:['received_quantity','consumed_quantity']},scope,context,{client,authorizeProductModule:async()=>({})});
  assert.deepEqual(compound.tables.map(t=>t.rows[0].value),['4.125','3.500']);
  assert.equal((await run('consumed_quantity')).tables[0].rows[0].value,'3.500');
  assert.equal((await run('consumed_jobs')).tables[0].rows[0].value,'1');
  assert.equal((await run('received_quantity')).tables[0].rows[0].value,'4.125');
  const receiptValue=await executeAskPlan({...base,metric:'received_value',groupBy:['day']},scope,context,{client,authorizeProductModule:async()=>({})});
  assert.equal(receiptValue.tables[0].rows[0].value,'7.82');
  assert.equal(receiptValue.metrics[0].value,'7.82');
  assert.ok(receiptValue.purchaseHighlights.some(x=>x.label==='Largest PO · known value' && x.value==='7.82' && x.currency==='USD'));
  assert.ok(receiptValue.purchaseHighlights.some(x=>x.label==='Most purchased part' && x.name==='DEF' && x.value==='4.125' && x.unit==='gal'));
  assert.equal(receiptValue.charts.find(chart=>chart.title.includes('by day')).points[0].value,'7.82');
  const posted=receiptValue.charts[0].points[0];
  assert.deepEqual([posted.receiptCount,posted.supplierCount,posted.supplierName],['1','1','Vendor'],'Two posted lines share a delivery');
  await db.query('savepoint monthly_summary');
  await db.query(`insert into inventory_purchase_deliveries values ('10000000-0000-4000-8000-000000000051',$1,$2,'10000000-0000-4000-8000-000000000002','posted','2026-12-02Z')`,[companyId,yard]);
  await db.query(`insert into inventory_purchase_delivery_lines values ('10000000-0000-4000-8000-000000000052',$1,'10000000-0000-4000-8000-000000000051','10000000-0000-4000-8000-000000000003','10000000-0000-4000-8000-000000000005',2,'gal')`,[companyId]);
  const summary=await run('received_value');
  assert.deepEqual(summary.tables[0].rows.map(row=>row.value),['12.82']);
  assert.equal(summary.charts[0].kind,'column');
  assert.deepEqual(summary.charts[0].points.map(p=>[p.key,p.value]),[['2026-12-01','7.82'],['2026-12-02','5.00']]);
  await db.query('rollback to savepoint monthly_summary');
  // Re-executing a saved definition (Refresh) rebuilds receipt links from current authorized scope.
  const refreshedReceipts=await executeAskPlan({...base,metric:'received_value',currency:'USD',groupBy:['day','supplier'],filters:{partId:part,supplierId:'10000000-0000-4000-8000-000000000001'}},scope,context,{client,authorizeProductModule:async()=>({})});
  const refreshedRow=refreshedReceipts.tables[0].rows[0];
  assert.equal(refreshedRow.yardId,undefined,'Grouping does not invent a yard dimension');
  const evidenceUrl=new URL(refreshedRow.href,'https://local.test');
  assert.equal(evidenceUrl.searchParams.get('reportLocation'),yard);
  assert.equal(evidenceUrl.searchParams.get('reportCurrency'),'USD');
  assert.equal(evidenceUrl.searchParams.get('reportFrom'),'2026-12-01');
  assert.equal(evidenceUrl.searchParams.get('reportTo'),'2026-12-01');
  assert.equal(evidenceUrl.searchParams.get('reportPart'),part);
  assert.equal(evidenceUrl.searchParams.get('reportSupplier'),'10000000-0000-4000-8000-000000000001');
  assert.equal(new URL(refreshedReceipts.sources[0].href,'https://local.test').searchParams.get('reportLocation'),yard);

  assert.equal((await run('service_plan_count')).tables[0].rows[0].value,'2');
  const service=await executeAskPlan({...base,metric:'service_plan_count',groupBy:['status','day']},scope,context,{client,authorizeProductModule:async()=>({})});
  assert.deepEqual(service.tables[0].rows.map(row=>[row.status,row.value]).sort(),[['open','1'],['resolved','1']]);
  await db.query(`insert into inventory_receipt_lines values ('10000000-0000-4000-8000-000000000009',$1,$2,'ZZZ',1)`,[companyId,part]);
  await db.query(`insert into inventory_purchase_delivery_lines values ('10000000-0000-4000-8000-000000000010',$1,'10000000-0000-4000-8000-000000000004','10000000-0000-4000-8000-000000000003','10000000-0000-4000-8000-000000000009',1,'gal')`,[companyId]);
  const unsupportedCurrency=(await run('received_value')).tables[0].rows.find(row=>row.unit==='ZZZ');
  assert.equal(unsupportedCurrency.value,null); assert.equal(unsupportedCurrency.unknownCount,'1');
  const partial=await run('received_value'); assert.equal(partial.metrics.find(metric=>metric.currency==='ZZZ').value,null);
  const availableStock = await run('stock_available');
  assert.equal(availableStock.tables[0].rows[0].value,'11.875');
  assert.equal(availableStock.recordLinks?.length,1,'One direct link per distinct stock part and shop');
  const stockLink = new URL(availableStock.recordLinks[0].href,'https://local.test');
  assert.equal(stockLink.searchParams.get('taskLocation'),yard);
  assert.equal(stockLink.searchParams.get('partId'),part);
  assert.deepEqual((await run('workorder_count')).tables[0].overview,[{label:'Currently closed',name:'2'}]);
  assert.deepEqual((await run('stock_available')).tables[0].overview,[{label:'Stock records',name:'2'},{label:'Records at zero',name:'0'}]);
  assert.equal((await run('workorder_count')).tables[0].rows[0].value,'3');
  assert.equal(Number((await run('workorder_turnaround_hours')).tables[0].rows[0].value),12);
  await db.query(`insert into inventory_receipt_lines values ('10000000-0000-4000-8000-000000000011',$1,$2,'USD',null)`,[companyId,part]);
  await db.query(`insert into inventory_purchase_delivery_lines values ('10000000-0000-4000-8000-000000000012',$1,'10000000-0000-4000-8000-000000000004','10000000-0000-4000-8000-000000000003','10000000-0000-4000-8000-000000000011',1,'gal')`,[companyId]);
  const partialUsd=(await run('received_value')).metrics.find(m=>m.currency==='USD');
  assert.equal(partialUsd.value,'7.82'); assert.equal(partialUsd.unknownCount,'1');
  await db.query('savepoint imported_orders');
  await db.query(`insert into operational_workorders
    select gen_random_uuid(),$1,$2,null,'odoo_entered','2026-12-01Z',finish::timestamptz,ref
    from (values ('2026-12-01Z','SRO1'),('2026-12-03Z','SRO2'),(null,'SRO3'),('2026-11-30Z','SRO4')) imports(finish,ref)`,[companyId,yard]);
  const lifecycle=(await run('workorder_count')).tables[0];
  assert.equal(lifecycle.rows[0].value,'7');
  assert.deepEqual(lifecycle.overview,[{label:'Currently closed',name:'4'}]);
  const byStatus=await executeAskPlan({...base,metric:'workorder_count',groupBy:['status']},scope,context,{client,authorizeProductModule:async()=>({})});
  assert.deepEqual(Object.fromEntries(byStatus.tables[0].rows.map(row=>[row.status,row.value])),{closed:'4',odoo_entered:'2',open:'1'});
  await db.query('rollback to savepoint imported_orders');
  const yard2='44444444-4444-4444-8444-444444444444', va='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',vb='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  await db.query(`insert into assets(id,company_id,unit_no,unit_type,location_id) values ($1,$3,'Truck A','Truck',$4),($2,$3,'Truck B','Trailer',$4)`,[va,vb,companyId,yard]);
  await db.query(`insert into operational_workorders values ('90000000-0000-4000-8000-000000000001',$1,$2,$4,'closed','2026-12-01Z','2026-12-01Z'),('90000000-0000-4000-8000-000000000002',$1,$3,$4,'closed','2026-12-01Z','2026-12-01Z'),('90000000-0000-4000-8000-000000000003',$1,$2,$5,'closed','2026-12-01Z','2026-12-01Z')`,[companyId,yard,yard2,va,vb]);
  await db.query(`insert into workorder_aggregate_part_usages values ('90000000-0000-4000-8000-000000000004',$1,$2,'90000000-0000-4000-8000-000000000001',$4,6,0,'gal','2026-12-01Z','consumed'),('90000000-0000-4000-8000-000000000005',$1,$3,'90000000-0000-4000-8000-000000000002',$4,6,0,'gal','2026-12-01Z','consumed'),('90000000-0000-4000-8000-000000000006',$1,$2,'90000000-0000-4000-8000-000000000003',$4,10,0,'gal','2026-12-01Z','consumed')`,[companyId,yard,yard2,part]);
  const multiContext={...context,locationIds:new Set([yard,yard2])}; const multiScope={companyId,locationIds:[yard,yard2]};
  const multiClient={query:async(sql,values)=>sql.includes('from companies')?{rows:[{id:companyId,name:'Test'}]}:sql.includes('from locations')?{rows:[{id:yard,company_id:companyId,name:'Chino'},{id:yard2,company_id:companyId,name:'Pomona'}]}:db.query(sql,values)};
  await db.query('savepoint preview_counts');
  await db.query(`insert into inventory_purchase_lines values ('10000000-0000-4000-8000-000000000063',$1,'10000000-0000-4000-8000-000000000002',$2,'OLD-DEF')`,[companyId,part]);
  await db.query(`insert into inventory_purchase_deliveries values ('10000000-0000-4000-8000-000000000061',$1,$2,'10000000-0000-4000-8000-000000000002','posted','2026-12-01Z')`,[companyId,yard2]);
  await db.query(`insert into inventory_purchase_delivery_lines values ('10000000-0000-4000-8000-000000000062',$1,'10000000-0000-4000-8000-000000000061','10000000-0000-4000-8000-000000000063','10000000-0000-4000-8000-000000000005',2,'gal')`,[companyId]);
  for(const metric of ['received_quantity','received_value']) {
   const report=await executeAskPlan({...base,metric,groupBy:['day','part']},multiScope,multiContext,{client:multiClient,authorizeProductModule:async()=>({})});
   const point=report.charts.find(chart=>chart.currency==='USD'||chart.unit==='gal').points[0];
   assert.deepEqual([point.receiptCount,point.supplierCount,point.supplierName],['2','1','Vendor']);
  }
  await db.query('rollback to savepoint preview_counts');
  const ranking=await executeAskPlan({...base,metric:'consumed_quantity',groupBy:['vehicle'],order:'value_desc'},multiScope,multiContext,{client:multiClient,authorizeProductModule:async()=>({})});
  assert.deepEqual(ranking.tables[0].rows.filter(row=>row.vehicleId).slice(0,2).map(row=>[row.vehicle,row.value]),[['Truck A','12'],['Truck B','10']]);
  const truckA=ranking.charts.find(chart=>chart.title.includes('by vehicle')).points.find(point=>point.label==='Truck A');
  assert.equal(truckA.filter.vehicleId,va);

  const jobsBefore=await executeAskPlan({...base,metric:'consumed_jobs',groupBy:['vehicle']},multiScope,multiContext,{client:multiClient,authorizeProductModule:async()=>({})});
  const fill='90000000-0000-4000-8000-000000000007', correctedFill='90000000-0000-4000-8000-000000000008';
  await db.query(`insert into inventory_bulk_fill_events values($1,$3,$4,$5,$6,2,'gal','2026-12-01T12:00:00Z'),($2,$3,$4,$5,$6,100,'gal','2026-12-01T12:00:00Z')`,[fill,correctedFill,companyId,yard,part,va]);
  await db.query(`insert into inventory_stock_movements(company_id,movement_type,quantity_delta,fill_event_id) values($1,'issue',-2,$2),($1,'issue',-100,$3)`,[companyId,fill,correctedFill]);
  await db.query('insert into inventory_bulk_fill_voids values($1,$2)',[companyId,correctedFill]);
  await db.query("insert into inventory_bulk_fill_cost_allocations values($1,$2,2,4,'USD')",[companyId,fill]);
  const combined=await executeAskPlan({...base,metric:'consumed_quantity',groupBy:['vehicle'],order:'value_desc'},multiScope,multiContext,{client:multiClient,authorizeProductModule:async()=>({})});
  assert.equal(combined.tables[0].rows.find(row=>row.vehicleId===va).value,'14');
  const jobsAfter=await executeAskPlan({...base,metric:'consumed_jobs',groupBy:['vehicle']},multiScope,multiContext,{client:multiClient,authorizeProductModule:async()=>({})});
  assert.deepEqual(jobsAfter.tables[0].rows.map(row=>[row.vehicleId,row.value]),jobsBefore.tables[0].rows.map(row=>[row.vehicleId,row.value]),'Standalone fills cannot become fictitious jobs');
  const filled=await executeAskPlan({...base,metric:'fill_events',groupBy:[]},multiScope,multiContext,{client:multiClient,authorizeFillAccess:async()=>({companyId,company:{name:'Test'},locations:[{id:yard,name:'Chino'},{id:yard2,name:'Pomona'}]})});
  assert.equal(filled.metrics[0].value,'1');
  const fillCosts=await executeAskPlan({...base,metric:'consumed_known_cost',currency:'USD',groupBy:['vehicle'],filters:{vehicleId:va}},multiScope,multiContext,{client:multiClient,authorizeProductModule:async()=>({})});
  assert.ok(fillCosts.recordLinks.some(link=>link.href.includes('fillEvent='+fill)));
  assert.equal(Number(fillCosts.metrics[0].value),8);
  assert.ok(BigInt(fillCosts.metrics[0].unknownCount)>0n,'Missing workorder costs remain explicitly partial beside known fill costs');
  await db.query('insert into inventory_bulk_fill_voids values($1,$2)',[companyId,fill]);
  const afterCorrection=await executeAskPlan({...base,metric:'consumed_quantity',groupBy:['vehicle']},multiScope,multiContext,{client:multiClient,authorizeProductModule:async()=>({})});
  assert.equal(afterCorrection.tables[0].rows.find(row=>row.vehicleId===va).value,'12');

  const family=PRODUCT_FAMILIES.find(item=>item.code==='def');
  const sensor='90000000-0000-4000-8000-000000000009';
  await db.query('create temporary table parts_catalog_reporting_families(company_id uuid,catalog_part_id uuid,family_code text) on commit drop');
  await db.query('insert into parts_catalog values ($1,$2,$3)',[sensor,companyId,'DEF-SENSOR']);
  await db.query('insert into parts_catalog_reporting_families values ($1,$2,$3)',[companyId,part,family.code]);
  await db.query('insert into parts_catalog_reporting_families values ($1,$2,$3)',['94444444-4444-4444-8444-444444444444',sensor,family.code]);
  const familyStock=await executeAskPlan({...base,metric:'stock_available',groupBy:['partFamily'],
    filters:{partFamilyId:family.id}},scope,context,{client});
  assert.deepEqual(familyStock.tables[0].rows.map(row=>[row.partFamilyId,row.value]),[[family.id,'11.875']]);
  const familyReceipts=await executeAskPlan({...base,metric:'received_quantity',groupBy:['month','partFamily'],
    filters:{partFamilyId:family.id}},scope,context,{client});
  assert.deepEqual(familyReceipts.tables[0].rows.map(row=>[row.month,row.partFamilyId,row.value]),[['2026-12-01',family.id,'6.125']]);
  await db.query('update assets set unit_no=$1 where id=$2',['Truck A',vb]);
  const [truckMatches,vehicleMatches]=await resolveAskEntities([{kind:'truck',text:'Truck A'},{kind:'vehicle',text:'Truck A'}],multiScope,{client:multiClient,context:multiContext});
  assert.deepEqual(truckMatches.choices.map(choice=>choice.id),[va]);
  assert.deepEqual(new Set(vehicleMatches.choices.map(choice=>choice.id)),new Set([va,vb]));
  await db.query(`insert into workorder_aggregate_part_usages values
    ('90000000-0000-4000-8000-000000000010',$1,$2,'90000000-0000-4000-8000-000000000001',$4,1,0,'gal','2026-12-02T21:00:00Z','consumed'),
    ('90000000-0000-4000-8000-000000000011',$1,$2,'90000000-0000-4000-8000-000000000001',$5,80,0,'gal','2026-12-02T21:00:00Z','consumed'),
    ('90000000-0000-4000-8000-000000000012',$1,$3,'90000000-0000-4000-8000-000000000001',$4,9,0,'gal','2026-12-03T21:00:00Z','consumed'),
    ('90000000-0000-4000-8000-000000000013',$1,$2,'90000000-0000-4000-8000-000000000001',$4,4,0,'gal','2026-11-15T21:00:00Z','consumed'),
    ('90000000-0000-4000-8000-000000000014',$1,$2,'90000000-0000-4000-8000-000000000001',$4,5,0,'L','2026-12-02T21:00:00Z','consumed')`,
    [companyId,yard,yard2,part,sensor]);
  const newFill='90000000-0000-4000-8000-000000000015';
  await db.query(`insert into inventory_bulk_fill_events values($1,$2,$3,$4,$5,2,'gal','2026-12-02T12:00:00Z')`,[newFill,companyId,yard,part,va]);
  await db.query(`insert into inventory_stock_movements(company_id,movement_type,quantity_delta,fill_event_id) values($1,'issue',-2,$2)`,[companyId,newFill]);
  const options={client:multiClient,authorizeProductModule:async()=>({})};
  const dated={...base,period:{from:'2026-12-01',to:'2026-12-06'},timezone:'America/Los_Angeles'};
  const compared=await executeAskPlan({...dated,metric:'consumed_quantity',groupBy:['week','vehicle','partFamily'],
    filters:{assetType:'Truck',partFamilyId:family.id},comparisonPeriod:{from:'2026-11-10',to:'2026-11-20'}},multiScope,multiContext,options);
  assert.deepEqual(compared.tables.map(table=>table.rows.map(row=>[row.week,row.unit,row.value,row.vehicleId,row.partFamilyId]).sort()),[
    [['2026-11-30','L','5',va,family.id],['2026-11-30','gal','12',va,family.id]],
    [['2026-11-09','gal','4',va,family.id]],
  ]);
  assert.equal(compared.metrics.find(metric=>metric.id==='change:consumed_quantity:gal')?.value,'200.00');
  assert.equal(compared.metrics.some(metric=>metric.id==='change:consumed_quantity:L'),false);
  assert.ok(compared.notices.some(notice=>notice.includes('Assigned catalog parts in scope: DEF.')));
  const chinoComparison=await executeAskPlan({...dated,metric:'consumed_quantity',groupBy:['vehicle'],
    filters:{assetType:'Truck',partFamilyId:family.id},comparisonPeriod:{from:'2026-11-10',to:'2026-11-20'}},scope,context,
    {client,authorizeProductModule:async()=>({})});
  assert.deepEqual(chinoComparison.tables.map(table=>table.rows.find(row=>row.unit==='gal').value),['3','4']);
  assert.deepEqual(chinoComparison.scope.locations.map(location=>location.id),[yard]);

  const counts=await executeAskPlan({...dated,metric:'consumed_jobs',groupBy:['week','vehicle','partFamily'],
    filters:{assetType:'Truck',partFamilyId:family.id}},multiScope,multiContext,options);
  assert.equal(counts.tables[0].rows.length,1);
  assert.equal(counts.tables[0].rows[0].value,'1','The same job contributes once despite multiple parts, dates and selected yards in one bucket');
  assert.equal(counts.metrics.length,0,'Bucketed distinct counts cannot be summed as a total');
  const countPoint=counts.charts.find(chart=>chart.title.includes('by week')).points[0];
  assert.deepEqual(countPoint.filter.period,{from:'2026-12-01',to:'2026-12-06'});
  assert.equal(countPoint.filter.partFamilyId,family.id);
  const intersection=await executeAskPlan({...dated,metric:'consumed_quantity',groupBy:['month'],
    filters:{partId:sensor,partFamilyId:family.id}},multiScope,multiContext,options);
  assert.deepEqual(intersection.tables[0].rows,[],'An exact part cannot broaden a confirmed product family');
  const familyFills=await executeAskPlan({...dated,metric:'fill_events',groupBy:['month','partFamily'],
    filters:{assetType:'Truck',partFamilyId:family.id}},multiScope,multiContext,options);
  assert.deepEqual(familyFills.tables[0].rows.map(row=>[row.month,row.partFamilyId,row.value]),[['2026-12-01',family.id,'1']]);

 } finally { await db.query('rollback');db.release();await pool.end(); }
});
