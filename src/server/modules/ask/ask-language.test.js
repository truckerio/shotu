import test from 'node:test';
import assert from 'node:assert/strict';
import { interpretAsk } from './ask-provider.js';
import { executeAskQuestion } from './ask-service.js';

const companyId='11111111-1111-4111-8111-111111111111';
const locationIds=['22222222-2222-4222-8222-222222222222','33333333-3333-4333-8333-333333333333'];
const context={actor:{id:'owner',role:'office'},companyIds:new Set([companyId]),companyRoles:new Map([[companyId,'office']]),locationIds:new Set(locationIds)};
const locations=locationIds.map((id,i)=>({id,companyId,name:['Mesa, AZ','Dallas, TX'][i]}));
const period={from:'2026-11-01',to:'2026-11-30'};
const record={type:'record',kind:'workorder',query:'',location:'Mesa',mode:'list',customer:null,unitType:null,filters:{status:'open',period,unit:null}};
const run={companyId,locationIds,timezone:'America/Phoenix',text:'Could I get the open jobs from Mesa yard last month?'};
function deps(intent,shops=locations) {
 const scope=async()=>({companyIds:[companyId],locationIds});
 return {env:{OPENAI_API_KEY:'test'},now:()=>new Date('2026-12-10T12:00Z'),
  fetchImpl:async()=>Response.json({output_text:JSON.stringify({intent})}),
  recordContext:async()=>({companies:[],locations:shops}),resolveRecordModuleScope:scope,
  workorders:{resolveProductScope:scope,queryWorkorders:async input=>{
   assert.deepEqual(input.locationIds,[locationIds[0]]);
   assert.deepEqual(input.recordPeriod,{...period,timezone:run.timezone});
   assert.ok(!input.search);
   return {total:0,items:[]};
  }},
 };
}
test('a shop in the middle of a question scopes the record search independently of status and dates',async()=>{
 const result=await executeAskQuestion(run,context,deps(record));
 assert.equal(result.type,'record_lookup');
 assert.deepEqual(result.recordAccess.locationIds,[locationIds[0]]);
 assert.equal(result.recordQuery.filters.status,'open');
});
test('model-selected shops cannot override text, permissions or ambiguous names',async()=>{
 for(const [location,shops] of [['Dallas',locations],['Mesa',locations.slice(1)],['Mesa',[locations[0],{...locations[1],name:'Mesa, NM'}]]]){
  const result=await executeAskQuestion(run,context,deps({...record,location},shops));
  assert.equal(result.type,'clarification');
 }
});
test('unfamiliar wording maps to quantity review, without requiring a list of magic phrases',async()=>{
 const result=await executeAskQuestion({...run,text:'Were materials on any of the Mesa tickets last month way out of line?'},context,deps({type:'quantity_review',location:'Mesa',period}));
 assert.equal(result.recordAccess.createdList,'review');
 assert.deepEqual(result.recordAccess.locationIds,[locationIds[0]]);
});
test('unsupported actions or unavailable information get a concrete boundary, not a fabricated result',async()=>{
 for(const reason of ['write','outside','unknown_data','multiple']){
  const result=await executeAskQuestion({...run,text:'Could you handle that for me?'},context,deps({type:'limit',reason}));
  assert.ok(['clarification','unavailable'].includes(result.type));
  assert.equal(result.sources.length,0);
 }
 await assert.rejects(interpretAsk({question:'test'},deps({type:'limit',reason:'write',sql:'anything'})),{code:'ASK_PROVIDER_INVALID'});
});

test('a missing model location cannot widen a mid-sentence shop request',async()=>{
 const provider=deps({...record,location:null});
 const result=await executeAskQuestion({...run,text:'Can I see the open jobs in Mesa last month?'},context,provider);
 assert.deepEqual(result.recordAccess.locationIds,[locationIds[0]]);
});
test('row-oriented prompts expose record intent before optional fields and reject count-only answers',async()=>{
 const provider=deps(record);
 let schema;
 const plan=await interpretAsk({question:'Can I see every inspection requested in Tampa last month?'},{...provider,fetchImpl:async(url,req)=>{
  schema=JSON.parse(req.body).text.format.schema;
  return Response.json({output_text:JSON.stringify({intent:record})});
 }});
 assert.equal(plan.location,'Mesa');
 const choices=schema.properties.intent.anyOf;
 assert.ok(choices.every(c=>Object.keys(c.properties)[0]==='type'));
 assert.ok(!choices.some(c=>c.properties.type.enum.includes('report')));
});

test('missing planner locations never silently widen a named or ambiguous shop request',async()=>{
 for(const text of ['Could I get open jobs from Phoenix last month?', 'Can I see the open jobs in Reno last month?', 'Could I get open jobs in Mesa and Dallas last month?', 'Were materials on tickets in this yard last month way out of line?']){
  const result=await executeAskQuestion({...run,text},context,deps({...record,location:null}));
  assert.equal(result.type,'clarification',text);
 }
});
test('recognize omitted locations before the subject or after out of',async()=>{
 const query=await executeAskQuestion({...run,text:'Could I get the open jobs out of Mesa last month?'},context,deps({...record,location:null}));
 assert.deepEqual(query.recordAccess.locationIds,[locationIds[0]]);
 const review=await executeAskQuestion({...run,text:'Were materials on any of the Mesa tickets last month way out of line?'},context,deps({type:'quantity_review',location:null,period}));
 assert.deepEqual(review.recordAccess.locationIds,[locationIds[0]]);
});
test('a review cannot drop filters the planner cannot represent',async()=>{
 for(const text of ['Check closed jobs at Mesa last month for excess parts','Review parts on jobs for unit 555 at Mesa last month']){
  const result=await executeAskQuestion({...run,text},context,deps({type:'quantity_review',location:'Mesa',period}));
  assert.equal(result.type,'clarification',text);
 }
});

test('do not substitute a unit profile for previous repairs or average for minimum received price',async()=>{
 const history=await interpretAsk({question:'What did unit T-420 come in for before?'},deps({...record,kind:'vehicle',location:null,mode:'single',filters:{status:null,unit:'T-420',period:null}}));
 assert.equal(history.kind,'vehicle_history');
 const price=await interpretAsk({question:'Where did we get the cheapest XA-522 last month?'},deps({type:'report',metrics:['received_unit_cost'],groupBy:['supplier'],entitySearch:[{kind:'part',text:'XA-522'}],period,currency:null,order:'value_asc',clarification:null,comparisonPeriod:null,assetType:null}));
 assert.deepEqual(price.metrics,['received_min_unit_cost']);
});
test('an unsupported forecast stays unavailable even when phrased as two requests',async()=>{
 const plan=await interpretAsk({question:'Show future readings and predict next year sales'},deps({type:'limit',reason:'multiple'}));
 assert.equal(plan.reason,'unknown_data');
});

test('AI reviews can use another authorized yard explicitly named in Reports Ask',async()=>{
 const result=await executeAskQuestion({...run,locationIds:[locationIds[1]],text:'Were materials on any of the Mesa tickets last month way out of line?'},context,deps({type:'quantity_review',location:'Mesa',period}));
 assert.deepEqual(result.recordAccess?.locationIds,[locationIds[0]]);
 assert.equal(result.recordAccess.locationScope,'requested');
});

test('a customer name alone cannot switch the selected Reports shop',async()=>{
 const result=await executeAskQuestion({...run,locationIds:[locationIds[1]],text:'Could I see open jobs for customer Mesa last month?'},context,deps(record));
 assert.equal(result.type,'clarification');
});
