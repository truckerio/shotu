import test from 'node:test';
import assert from 'node:assert/strict';
import { executeAskPlan, resolveAskEntities } from './ask-analytics.service.js';

const companyId='11111111-1111-4111-8111-111111111111';
const yard='22222222-2222-4222-8222-222222222222';
const context={actor:{id:'user'},companyIds:new Set([companyId]),companyRoles:new Map([[companyId,'office']]),locationIds:new Set([yard]),permissions:new Set(['inventory:cost-read']),sessionMode:'standard'};
const scope={companyId,locationIds:[yard]};
const plan={metric:'received_quantity',groupBy:['day'],filters:{},period:{from:'2026-12-01',to:'2026-12-07'},timezone:'America/Los_Angeles'};
function client(resultRows=[]) { return {query:async(sql)=>({rows:sql.includes('from product_module_access_rules')?[]:sql.includes('from companies')?[{id:companyId,name:'Company'}]:sql.includes('from locations')?[{id:yard,company_id:companyId,name:'Chino'}]:resultRows})}; }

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
