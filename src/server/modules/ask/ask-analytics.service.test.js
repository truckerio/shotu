import test from 'node:test';
import assert from 'node:assert/strict';
import { authorizeAskPlanAccess, executeAskPlan, resolveAskEntities } from './ask-analytics.service.js';

const companyId='11111111-1111-4111-8111-111111111111';
const yard='22222222-2222-4222-8222-222222222222';
const context={actor:{id:'user'},companyIds:new Set([companyId]),companyRoles:new Map([[companyId,'office']]),locationIds:new Set([yard]),permissions:new Set(['inventory:cost-read']),sessionMode:'standard'};
const scope={companyId,locationIds:[yard]};
const plan={metric:'received_quantity',groupBy:['day'],filters:{},period:{from:'2026-12-01',to:'2026-12-07'},timezone:'America/Los_Angeles'};
function client(resultRows=[]) { return {query:async(sql)=>({rows:sql.includes('from product_module_access_rules')||sql.includes('ask standalone fill consumption')?[]:sql.includes('from companies')?[{id:companyId,name:'Company'}]:sql.includes('from locations')?[{id:yard,company_id:companyId,name:'Chino'}]:resultRows})}; }

test('aggregated report preserves exact decimal strings and units',async()=>{
 const result=await executeAskPlan(plan,scope,context,{client:client([{group_day:'2026-12-01',unit:'gal',value:'9007199254740993.125',unknown_count:'0'}])});
 assert.equal(result.tables[0].rows[0].value,'9007199254740993.125');
 assert.equal(result.tables[0].rows[0].unit,'gal');
});
test('rejects tampered scope and unauthorized financial permissions',async()=>{
 await assert.rejects(executeAskPlan(plan,{...scope,companyId:'33333333-3333-4333-8333-333333333333'},context,{client:client()}));
 await assert.rejects(executeAskPlan(plan,scope,{...context,permissions:new Set()},{client:client()}));
});
test('unsupported metrics and unsafe dimensions do not run analytics SQL',async()=>{
 let count=0;const c=client();const query=c.query;c.query=async(...args)=>{count++;return query(...args)};
 assert.equal((await executeAskPlan({...plan,metric:'fill_count'},scope,context,{client:c})).type,'unavailable');
 assert.equal((await executeAskPlan({...plan,groupBy:['day; DROP TABLE x']},scope,context,{client:c})).type,'unavailable');
 assert.equal(count,0);
});
test('entity lookup returns ambiguous scoped choices',async()=>{
 const c=client([{id:'a',part_number:'DEF',manufacturer:'A',description:'Fluid'},{id:'b',part_number:'DEF',manufacturer:'B',description:'Fluid'}]);
 const [result]=await resolveAskEntities([{kind:'part',text:'DEF'}],{...scope,locations:[]},{client:c,context});
 assert.equal(result.choices.length,2);
});

test('stock and lifecycle metrics expose their distinct date and coverage meaning',async()=>{
 for (const [metric,notice,unit] of [
  ['stock_available','not a historical balance','gal'],
  ['workorder_count','creation date','workorders'],
  ['workorder_turnaround_hours','creation to closure','hours'],
  ['inspection_count','request date','inspections'],
  ['service_plan_count','Due status is not inferred','plans'],
 ]) {
  const result=await executeAskPlan({...plan,metric,groupBy:[]},scope,context,{client:client([{unit,value:'4.250',unknown_count:'0'}])});
  assert.equal(result.tables[0].rows[0].value,'4.250');
  assert.ok(result.notices.some(item=>item.includes(notice)));
 }
});
test('unknown costs stay unknown and do not become zero',async()=>{
 const result=await executeAskPlan({...plan,metric:'received_value',groupBy:[]},scope,context,{client:client([{unit:null,value:null,unknown_count:'3'}])});
 assert.equal(result.tables[0].rows[0].value,null);
 assert.equal(result.tables[0].rows[0].unknownCount,'3');
});

test('workorder and inspection data require their own product access',async()=>{
 for(const metric of ['workorder_count','inspection_count','consumed_quantity','service_plan_count']) {
  let analyticsRead=false;
  const c=client(); const query=c.query; c.query=async(sql,...args)=>{if(sql.includes(' as value')) analyticsRead=true; return query(sql,...args)};
  await assert.rejects(executeAskPlan({...plan,metric,groupBy:[]},scope,context,{client:c,authorizeProductModule:async()=>{throw new Error('module denied')}}),/module denied/);
  assert.equal(analyticsRead,false);
 }
});

test('compound report keeps source metrics separate and never joins quantities to usage',async()=>{
 const result=await executeAskPlan({...plan,metric:undefined,metrics:['received_quantity','consumed_quantity'],groupBy:['day']},scope,context,{client:client([{group_day:'2026-12-01',unit:'gal',value:'4.125',unknown_count:'0'}])});
 assert.deepEqual(result.tables.map(table=>table.id),['received_quantity','consumed_quantity']);
 assert.equal(result.tables[0].rows[0].value,'4.125');
 assert.ok(result.notices.some(notice=>notice.includes('purchase-order')));
 assert.ok(result.notices.some(notice=>notice.includes('actual usage')));
});
test('compound unsupported grouping does not publish a partial report',async()=>{
 const result=await executeAskPlan({...plan,metric:undefined,metrics:['received_quantity','consumed_quantity'],groupBy:['supplier']},scope,context,{client:client()});
 assert.equal(result.type,'unavailable');
});

test('oversized database results return unavailable rather than a truncated total',async()=>{
 const c=client(Array.from({length:5001},(_,i)=>({group_day:`day ${i}`,unit:'gal',value:'1',unknown_count:'0'})));
 const report=await executeAskPlan(plan,scope,context,{client:c});
 assert.equal(report.type,'unavailable'); assert.match(report.text,/5,000-row/); assert.equal(report.tables,undefined);
});

test('period comparisons retain independent dates, totals and chart scopes', async () => {
 const comparisonPeriod={from:'2026-11-01',to:'2026-11-30'};
 const c=client(); const query=c.query;
 c.query=async(sql, params)=>sql.includes(' as value') ? {rows:[{day_id:params[2],group_day:params[2],unit:'gal',value:params[2]===plan.period.from?'8':'4',unknown_count:'0'}]} : query(sql, params);
 const report=await executeAskPlan({...plan,comparisonPeriod},scope,context,{client:c});
 assert.deepEqual(report.scope.comparisonPeriod,comparisonPeriod);
 assert.deepEqual(report.tables.map(table=>table.rows[0].value),['8','4']);
 assert.deepEqual(report.charts.map(chart=>chart.points[0].filter.comparisonSide),['current','baseline']);
 assert.equal(report.metrics.find(metric=>metric.unit==='%').value,'100.00');
 assert.equal(report.definition.comparisonPeriod,comparisonPeriod);
});

test('invalid comparisons and incompatible operators reject before analytics reads', async () => {
 const c={query:async()=>assert.fail('Invalid operators must be rejected before SQL')};
 for (const options of [
  {comparisonPeriod:{from:'2026-11-31',to:'2026-11-31'}},
  {comparisonPeriod:{from:'2026-11-01',to:'2026-12-02'}},
  {comparisonPeriod:{from:'2026-11-01',to:'2026-11-30'},metric:'stock_on_hand',groupBy:[]},
  {groupBy:['week','day']},
  {filters:{assetType:'Truck'}},
  {filters:{partFamilyId:'unresolved family'}},
 ]) assert.equal((await executeAskPlan({...plan,...options},scope,context,{client:c})).type,'unavailable');
});

test('comparisons keep separate currencies and suppress change when costs are partial or baseline is zero', async () => {
 const compared={...plan,metric:'received_value',groupBy:[],comparisonPeriod:{from:'2026-11-01',to:'2026-11-30'}};
 const c=client(); const query=c.query;
 let baseline;
 c.query=(sql, params)=>sql.includes(' as value') ? Promise.resolve({rows:params[2]===compared.period.from
  ? [{value:'10.00',unit:'USD',unknown_count:'0'},{value:'400.00',unit:'CAD',unknown_count:'0'}]
  : baseline}) : query(sql, params);
 baseline=[{value:'0.00',unit:'USD',unknown_count:'0'},{value:'200.00',unit:'CAD',unknown_count:'0'}];
 let report=await executeAskPlan(compared,scope,context,{client:c});
 assert.deepEqual(report.metrics.filter(metric=>metric.unit==='%').map(metric=>[metric.label,metric.value]),[['Known received purchase value change (CAD)','100.00']]);
 assert.match(report.notices.join(' '),/zero or negative comparison value/);
 baseline=[{value:'5.00',unit:'USD',unknown_count:'0'},{value:'200.00',unit:'CAD',unknown_count:'1'}];
 report=await executeAskPlan(compared,scope,context,{client:c});
 assert.equal(report.metrics.some(metric=>metric.unit==='%'),false);
 assert.deepEqual(report.metrics.filter(metric=>metric.unknownCount==='1').map(metric=>[metric.currency,metric.value]),[['CAD','200.00']]);
 assert.match(report.notices.join(' '),/incomplete evidence/);
});

test('the comparison shares one result budget and declines oversized combined results', async () => {
 const compared={...plan,groupBy:[],comparisonPeriod:{from:'2026-11-01',to:'2026-11-30'}};
 const c=client([{value:'10',unit:'gal',unknown_count:'0'},{value:'4',unit:'L',unknown_count:'0'}]);
 const report=await executeAskPlan(compared,scope,context,{client:c,budget:{remainingRows:3}});
 assert.equal(report.type,'unavailable');
 assert.match(report.text,/5,000-row result limit/);
});

test('repair plans require current source access before reading amounts or reopening saved reports', async () => {
 const c=client(); const query=c.query;
 c.query=async(sql,...args)=>{
  if (sql.includes('from workorder_module_policy_scopes')) return {rows:[{company_id:companyId,location_id:yard,subject_type:'role',subject_id:'office',surface:'detail',module_key:'diagnosisRepair',access:'hidden'}]};
  if (sql.includes('parts_amount')) assert.fail('Cost SQL ran without source access');
  return query(sql,...args);
 };
 const repair={...plan,metric:'repair_total_cost',groupBy:['day'],currency:'USD'};
 await assert.rejects(executeAskPlan(repair,scope,context,{client:c}),error=>error.statusCode===403);
 await assert.rejects(authorizeAskPlanAccess(repair,scope,context,{client:c}),error=>error.statusCode===403);
});

test('missing actual usage cost currency identifies the same resumable required field',async()=>{
 const result=await executeAskPlan({...plan,metric:'consumed_known_cost',groupBy:[]},scope,context,{client:{query:()=>assert.fail('Missing currency cannot query cost rows')}});
 assert.equal(result.requiredField,'currency');assert.equal(result.type,'unavailable');
});

test('monthly purchases keep a single exact total and expose dated columns without inventing inactive days',async()=>{
 const c=client([
  {group_day:'2026-12-04',day_id:'2026-12-04',unit:'USD',value:'10.30',unknown_count:'1'},
  {group_day:'2026-12-01',day_id:'2026-12-01',unit:'USD',value:'5.21',unknown_count:'0'},
 ]);
 const result=await executeAskPlan({...plan,metric:'received_value',period:{from:'2026-12-01',to:'2026-12-31'},groupBy:[]},scope,context,{client:c});
 assert.equal(result.tables[0].rows.length,1);
 assert.equal(result.metrics[0].value,'15.51');
 assert.equal(result.metrics[0].unknownCount,'1');
 assert.equal(result.charts[0]?.kind,'column');
 assert.deepEqual(result.charts[0].points.map(p=>p.label),['2026-12-01','2026-12-04']);
 assert.equal(result.charts[0].points[1].valueStatus,'partial');
 assert.deepEqual(result.charts[0].points[1].filter,{period:{from:'2026-12-04',to:'2026-12-04'},currency:'USD'});
});

test('chart previews expose only scoped counts, sole supplier and unknown costs',async()=>{
 const result=await executeAskPlan({...plan,metric:'received_value',groupBy:[]},scope,context,{client:client([
  {group_day:'2026-12-01',unit:'USD',value:'11.00',receipt_count:'3',supplier_count:'1',supplier_name:'Vendor',unknown_count:'1'},
  {group_day:'2026-12-02',unit:'USD',value:'7.00',receipt_count:'4',supplier_count:'2',supplier_name:null,unknown_count:'0'},
 ])});
 assert.deepEqual(result.charts[0].points.map(p=>[p.receiptCount,p.supplierCount,p.supplierName,p.unknownCount]),[['3','1','Vendor','1'],['4','2',undefined,'0']]);
 assert.equal(result.tables[0].rows[0].value,'18.00');
 assert.ok(!JSON.stringify(result.tables).includes('Vendor'));
});
test('usage preview retains distinct counts only for an unambiguous group',async()=>{
 const row={group_day:'2026-12-01',unit:'gal',value:'11.00',job_count:'3',vehicle_count:'2'};
 const run=rows=>executeAskPlan({...plan,metric:'consumed_quantity'},scope,context,{client:client(rows)});
 const point=(await run([row])).charts[0].points[0];
 assert.deepEqual([point.jobCount,point.vehicleCount],['3','2']);
 const merged=(await run([row,row])).charts[0].points[0];
 assert.deepEqual([merged.jobCount,merged.vehicleCount],[undefined,undefined]);
});

test('only purchase spend and known usage cost show missing-cost coverage in analytics tables', async () => {
 for (const metric of [
  'received_value','consumed_known_cost','received_quantity','workorder_count','workorder_turnaround_hours',
  'inspection_count','inspection_due_count','service_plan_count','stock_on_hand','stock_available','consumed_quantity','consumed_jobs',
 ]) {
  const result = await executeAskPlan({...plan,metric,groupBy:[],currency:'USD'},scope,context,{client:client()});
  const coverage = result.tables[0].columns.find(column => column.id === 'unknownCount');
  assert.equal(coverage?.label, ['received_value','consumed_known_cost'].includes(metric) ? 'Rows with unknown cost' : undefined, metric);
 }
});

test('current attention reports require one authorized shop and reject unsupported comparisons and parameters', async () => {
 for (const metric of ['low_stock','overdue_invoices']) {
  const current = {...plan,metric,groupBy:[]};
  await assert.rejects(executeAskPlan(current,scope,{...context,locationIds:new Set()},{client:client()}));
  await assert.rejects(executeAskPlan(current,scope,{...context,companyRoles:new Map([[companyId,'mechanic']])},{client:client()}));
  for (const change of [{comparisonPeriod:{from:'2026-10-01',to:'2026-10-31'}},{groupBy:['day']},{filters:{partId:yard}},{threshold:-1},{netDays:3.1}]) {
   assert.equal((await executeAskPlan({...current,...change},scope,context,{client:client()})).type,'unavailable');
  }
  const all = await executeAskPlan(current,{...scope,locationIds:[yard,companyId]},context,{client:client()});
  assert.match(all.text,/one shop/i);
 }
 await assert.rejects(executeAskPlan({...plan,metric:'overdue_invoices',groupBy:[]},scope,context,{
  client:client(),authorizeProductModule:async()=>{throw new Error('workorders denied')},
 }),/workorders denied/);
});

test('receipt answers link each contributing order once, including split deliveries',async()=>{
 const id='33333333-3333-4333-8333-333333333333';
 const row={purchase_order_id:id,order_number:'PO-3 & 4',location_id:yard,usable_quantity:'1',uom_code:'ea',currency:'USD',unit_cost:'12',line_total:'12',received_at:'2026-12-01'};
 const c=client([{group_day:'2026-12-01',day_id:'2026-12-01',unit:'USD',value:'24',unknown_count:'0'}]);
 const query=c.query;
 c.query=async(sql,...args)=>sql.includes('delivery_line.id as delivery_line_id') ? {rows:[row,row,{...row,usable_quantity:'0',purchase_order_id:companyId}]} : query(sql,...args);
 const result=await executeAskPlan({...plan,metric:'received_value'},scope,context,{client:c});
 assert.equal(result.purchaseOrders?.length,1);
 const params=new URL(result.purchaseOrders[0].href,'https://example.org').searchParams;
 assert.equal(params.get('purchaseOrderId'),id);
 assert.equal(params.get('purchaseOrderNumber'),row.order_number);
 assert.equal(params.get('taskLocation'),yard);
 assert.equal(params.get('companyId'),companyId);
});

test('grouped vehicle opens its exact company unit even with a duplicate unit number',async()=>{
 const vehicle='33333333-3333-4333-8333-333333333333';
 const report=await executeAskPlan({...plan,metric:'inspection_due_count',groupBy:['vehicle']},scope,context,{client:client([{vehicle_id:vehicle,group_vehicle:'100',value:'1',unit:'inspections'}])});
 const params=new URL(report.tables[0].rows[0].href,'https://local.test').searchParams;
 assert.equal(params.get('unitId'),vehicle);
 assert.equal(params.get('companyId'),companyId);
});
test('a large workorder total stays accurate and discloses its limited record list',async()=>{
 const record_refs=Array.from({length:5001},(_,i)=>({id:String(i),label:'WO-'+i}));
 const report=await executeAskPlan({...plan,metric:'workorder_count',groupBy:[]},scope,context,{client:client([{value:'5001',unit:'workorders',record_refs}])});
 assert.equal(report.tables[0].rows[0].value,'5001');
 assert.equal(report.recordLinks.length,5000);
 assert.equal(report.moreRecords,true);
});
