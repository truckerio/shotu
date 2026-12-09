import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { executeAskPlan } from './ask-analytics.service.js';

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
  await db.query('create temporary table parts_catalog(id uuid, company_id uuid, part_number text) on commit drop');
  await db.query('create temporary table inventory_items(company_id uuid, location_id uuid, catalog_part_id uuid, source_provider text, uom_code text, quantity_on_hand numeric, quantity_reserved numeric) on commit drop');
  await db.query('create temporary table workorder_aggregate_part_usages(id uuid,company_id uuid,location_id uuid,workorder_id uuid,catalog_part_id uuid,quantity numeric,adjustment_total numeric,uom_code text,consumed_at timestamptz,status text) on commit drop');
  await db.query('create temporary table workorder_serialized_part_usages(id uuid,company_id uuid,location_id uuid,workorder_id uuid,catalog_part_id uuid,uom_code text,status text) on commit drop');
  await db.query('create temporary table inventory_unit_events(company_id uuid,usage_id uuid,event_type text,created_at timestamptz) on commit drop');
  await db.query('create temporary table inventory_reuse_cases(company_id uuid,usage_id uuid,installation_status text) on commit drop');
  await db.query('create temporary table inventory_stock_movements(company_id uuid,usage_id uuid,movement_type text,quantity_delta numeric,idempotency_key text) on commit drop');
  await db.query('create temporary table assets(id uuid, company_id uuid, unit_no text) on commit drop');
  await db.query('create temporary table operational_workorders(id uuid, company_id uuid, location_id uuid, asset_id uuid, status text, created_at timestamptz, closed_at timestamptz) on commit drop');
  await db.query('create temporary table inventory_purchase_delivery_lines(id uuid,company_id uuid,delivery_id uuid,purchase_line_id uuid,receipt_line_id uuid,usable_quantity numeric,uom_code text) on commit drop');
  await db.query('create temporary table inventory_purchase_deliveries(id uuid,company_id uuid,location_id uuid,order_id uuid,status text,received_at timestamptz) on commit drop');
  await db.query('create temporary table inventory_purchase_lines(id uuid,company_id uuid,order_id uuid,catalog_part_id uuid,part_number text) on commit drop');
  await db.query('create temporary table inventory_purchase_orders(id uuid,company_id uuid,supplier_id uuid) on commit drop');
  await db.query('create temporary table inventory_suppliers(id uuid,company_id uuid,name text) on commit drop');
  await db.query('create temporary table inventory_receipt_lines(id uuid,company_id uuid,catalog_part_id uuid,currency text,unit_cost numeric) on commit drop');
  await db.query(`insert into inventory_suppliers values ('10000000-0000-4000-8000-000000000001',$1,'Vendor')`,[companyId]);
  await db.query(`insert into inventory_purchase_orders values ('10000000-0000-4000-8000-000000000002',$1,'10000000-0000-4000-8000-000000000001')`,[companyId]);
  await db.query(`insert into inventory_purchase_lines values ('10000000-0000-4000-8000-000000000003',$1,'10000000-0000-4000-8000-000000000002',$2,'DEF')`,[companyId,part]);
  await db.query(`insert into inventory_purchase_deliveries values ('10000000-0000-4000-8000-000000000004',$1,$2,'10000000-0000-4000-8000-000000000002','posted','2026-12-01Z')`,[companyId,yard]);
  await db.query(`insert into inventory_receipt_lines values ('10000000-0000-4000-8000-000000000005',$1,$2,'USD',2.50)`,[companyId,part]);
  await db.query(`insert into inventory_purchase_delivery_lines values ('10000000-0000-4000-8000-000000000006',$1,'10000000-0000-4000-8000-000000000004','10000000-0000-4000-8000-000000000003','10000000-0000-4000-8000-000000000005',3.125,'gal')`,[companyId]);
  await db.query('create temporary table vehicle_service_plans(company_id uuid,origin_location_id uuid,asset_id uuid,state text,created_at timestamptz) on commit drop');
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
  const client={query:async(sql,values)=>sql.includes('from companies')?{rows:[{id:companyId,name:'Test'}]}:sql.includes('from locations')?{rows:[{id:yard,company_id:companyId,name:'Test yard'}]}:db.query(sql,values)};
  const base={groupBy:[],filters:{},period:{from:'2026-12-01',to:'2026-12-02'},timezone:'UTC'};
  const run=metric=>executeAskPlan({...base,metric},scope,context,{client,authorizeProductModule:async()=>({})});
  const compound=await executeAskPlan({...base,metrics:['received_quantity','consumed_quantity']},scope,context,{client,authorizeProductModule:async()=>({})});
  assert.deepEqual(compound.tables.map(t=>t.rows[0].value),['4.125','3.500']);
  assert.equal((await run('consumed_quantity')).tables[0].rows[0].value,'3.500');
  assert.equal((await run('consumed_jobs')).tables[0].rows[0].value,'1');
  assert.equal((await run('received_quantity')).tables[0].rows[0].value,'4.125');
  const receiptValue=await executeAskPlan({...base,metric:'received_value',groupBy:['day']},scope,context,{client,authorizeProductModule:async()=>({})});
  assert.equal(receiptValue.tables[0].rows[0].value,'7.82');
  assert.equal(receiptValue.metrics[0].value,'7.82');
  assert.equal(receiptValue.charts.find(chart=>chart.title.includes('by day')).points[0].value,'7.82');
  assert.equal((await run('service_plan_count')).tables[0].rows[0].value,'2');
  const service=await executeAskPlan({...base,metric:'service_plan_count',groupBy:['status','day']},scope,context,{client,authorizeProductModule:async()=>({})});
  assert.deepEqual(service.tables[0].rows.map(row=>[row.status,row.value]).sort(),[['open','1'],['resolved','1']]);
  await db.query(`insert into inventory_receipt_lines values ('10000000-0000-4000-8000-000000000009',$1,$2,'ZZZ',1)`,[companyId,part]);
  await db.query(`insert into inventory_purchase_delivery_lines values ('10000000-0000-4000-8000-000000000010',$1,'10000000-0000-4000-8000-000000000004','10000000-0000-4000-8000-000000000003','10000000-0000-4000-8000-000000000009',1,'gal')`,[companyId]);
  const unsupportedCurrency=(await run('received_value')).tables[0].rows.find(row=>row.unit==='ZZZ');
  assert.equal(unsupportedCurrency.value,null); assert.equal(unsupportedCurrency.unknownCount,'1');
  const partial=await run('received_value'); assert.equal(partial.metrics.find(metric=>metric.currency==='ZZZ').value,null);
  assert.equal((await run('stock_available')).tables[0].rows[0].value,'11.875');
  assert.equal((await run('workorder_count')).tables[0].rows[0].value,'3');
  assert.equal(Number((await run('workorder_turnaround_hours')).tables[0].rows[0].value),12);
  await db.query(`insert into inventory_receipt_lines values ('10000000-0000-4000-8000-000000000011',$1,$2,'USD',null)`,[companyId,part]);
  await db.query(`insert into inventory_purchase_delivery_lines values ('10000000-0000-4000-8000-000000000012',$1,'10000000-0000-4000-8000-000000000004','10000000-0000-4000-8000-000000000003','10000000-0000-4000-8000-000000000011',1,'gal')`,[companyId]);
  const partialUsd=(await run('received_value')).metrics.find(m=>m.currency==='USD');
  assert.equal(partialUsd.value,'7.82'); assert.equal(partialUsd.unknownCount,'1');
  const yard2='44444444-4444-4444-8444-444444444444', va='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',vb='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  await db.query(`insert into assets values ($1,$3,'Truck A'),($2,$3,'Truck B')`,[va,vb,companyId]);
  await db.query(`insert into operational_workorders values ('90000000-0000-4000-8000-000000000001',$1,$2,$4,'closed','2026-12-01Z','2026-12-01Z'),('90000000-0000-4000-8000-000000000002',$1,$3,$4,'closed','2026-12-01Z','2026-12-01Z'),('90000000-0000-4000-8000-000000000003',$1,$2,$5,'closed','2026-12-01Z','2026-12-01Z')`,[companyId,yard,yard2,va,vb]);
  await db.query(`insert into workorder_aggregate_part_usages values ('90000000-0000-4000-8000-000000000004',$1,$2,'90000000-0000-4000-8000-000000000001',$4,6,0,'gal','2026-12-01Z','consumed'),('90000000-0000-4000-8000-000000000005',$1,$3,'90000000-0000-4000-8000-000000000002',$4,6,0,'gal','2026-12-01Z','consumed'),('90000000-0000-4000-8000-000000000006',$1,$2,'90000000-0000-4000-8000-000000000003',$4,10,0,'gal','2026-12-01Z','consumed')`,[companyId,yard,yard2,part]);
  const multiContext={...context,locationIds:new Set([yard,yard2])}; const multiScope={companyId,locationIds:[yard,yard2]};
  const multiClient={query:async(sql,values)=>sql.includes('from companies')?{rows:[{id:companyId,name:'Test'}]}:sql.includes('from locations')?{rows:[{id:yard,company_id:companyId,name:'Chino'},{id:yard2,company_id:companyId,name:'Pomona'}]}:db.query(sql,values)};
  const ranking=await executeAskPlan({...base,metric:'consumed_quantity',groupBy:['vehicle'],order:'value_desc'},multiScope,multiContext,{client:multiClient,authorizeProductModule:async()=>({})});
  assert.deepEqual(ranking.tables[0].rows.filter(row=>row.vehicleId).slice(0,2).map(row=>[row.vehicle,row.value]),[['Truck A','12'],['Truck B','10']]);
  const truckA=ranking.charts.find(chart=>chart.title.includes('by vehicle')).points.find(point=>point.label==='Truck A');
  assert.equal(truckA.filter.vehicleId,va);

 } finally { await db.query('rollback');db.release();await pool.end(); }
});
