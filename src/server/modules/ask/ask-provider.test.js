import test from 'node:test';
import assert from 'node:assert/strict';
import { interpretAsk } from './ask-provider.js';
test('provider failure is reported, never a fabricated answer', async () => {
  await assert.rejects(interpretAsk({question:'show use'}, {env:{}}), e => e.code === 'ASK_PROVIDER_UNAVAILABLE');
});
test('rejects provider output that includes an unauthorized scope', async () => {
  const output = {metrics:['received_quantity'],groupBy:['day'],entitySearch:[],period:{from:'2026-11-01',to:'2026-11-30'},currency:null,order:null,clarification:null,companyId:'attacker'};
  await assert.rejects(interpretAsk({question:'show use'}, {env:{OPENAI_API_KEY:'test'},fetchImpl:async()=>new Response(JSON.stringify({output_text:JSON.stringify(output)}),{status:200})}), e => e.code === 'ASK_PROVIDER_INVALID');
});
test('clarification uses plain language while preserving internal plan metrics',async()=>{
 const output={metrics:['received_quantity'],groupBy:[],entitySearch:[],period:{from:'2026-11-01',to:'2026-11-30'},currency:null,order:null,clarification:'Do you want quantities (received_quantity) or value (received_value)?'};
 const result=await interpretAsk({question:'show purchases'}, {env:{OPENAI_API_KEY:'test'},fetchImpl:async()=>new Response(JSON.stringify({output_text:JSON.stringify(output)}),{status:200})});
 assert.doesNotMatch(result.clarification,/received_quantity|received_value/); assert.deepEqual(result.metrics,['received_quantity']);
});

test('provider can identify a record lookup or request curated app help without a financial plan',async()=>{
 const calls=[];
 const answer=output=>interpretAsk({question:'Which trucks belong to ACME?'},{env:{OPENAI_API_KEY:'test'},fetchImpl:async(_url,request)=>{
  calls.push(JSON.parse(request.body));
  return new Response(JSON.stringify({output_text:JSON.stringify({intent:output})}));
 }});
 const record={type:'record',kind:'vehicle',query:'',mode:'list',customer:'ACME',unitType:'Truck',filters:null};
 assert.deepEqual(await answer(record),{intent:'record',kind:'vehicle',query:'',mode:'list',customer:'ACME',unitType:'Truck',filters:null});
 assert.deepEqual(await answer({type:'help',topic:'find_unit'}),{intent:'help',topic:'find_unit'});
 await assert.rejects(answer({...record,companyId:'outside'}),{code:'ASK_PROVIDER_INVALID'});
 await assert.rejects(answer({type:'help',topic:'invent_a_screen'}),{code:'ASK_PROVIDER_INVALID'});
 assert.equal(calls[0].text.format.strict,true);
});

test('structured record filters distinguish identities from dates, status, and relations',async()=>{
 const record={type:'record',kind:'inspection',query:'',mode:'list',customer:null,unitType:'Truck',
  filters:{status:'completed',period:{from:'2026-11-01',to:'2026-11-30'},unit:'G2025'}};
 const interpret=output=>interpretAsk({question:'Which inspections were completed for truck G2025 last month?'},{
  env:{OPENAI_API_KEY:'test'},fetchImpl:async()=>new Response(JSON.stringify({output_text:JSON.stringify({intent:output})})),
 });
 const result=await interpret(record);
 assert.deepEqual(result.filters,record.filters);
 for (const filters of [
  {...record.filters,vehicleId:'11111111-1111-4111-8111-111111111111'},
  {...record.filters,status:'invented'},
  {...record.filters,period:{from:'2026-11-31',to:'2026-12-01'}},
  {...record.filters,period:{from:'2026-12-01',to:'2026-11-01'}},
 ]) await assert.rejects(interpret({...record,filters}),{code:'ASK_PROVIDER_INVALID'});
});

test('structured report operators accept comparison, period grouping, asset type, and canonical family search',async()=>{
 const report={type:'report',metrics:['received_quantity'],groupBy:['week','partFamily'],
  entitySearch:[{kind:'partFamily',text:'filters'}],period:{from:'2026-11-01',to:'2026-11-30'},
  comparisonPeriod:{from:'2026-10-01',to:'2026-10-31'},assetType:'Truck',currency:null,order:null,clarification:null};
 const interpret=output=>interpretAsk({question:'Compare truck filters weekly'},{env:{OPENAI_API_KEY:'test'},
  fetchImpl:async()=>new Response(JSON.stringify({output_text:JSON.stringify({intent:output})})),
 });
 const result=await interpret(report);
 assert.equal(result.intent,'report');
 assert.deepEqual(result.comparisonPeriod,report.comparisonPeriod);
 assert.deepEqual(result.entitySearch,report.entitySearch);
 await assert.rejects(interpret({...report,groupBy:['week','month']}),{code:'ASK_PROVIDER_INVALID'});
 await assert.rejects(interpret({...report,comparisonPeriod:{from:'2026-11-28',to:'2026-12-01'}}),{code:'ASK_PROVIDER_INVALID'});
 await assert.rejects(interpret({...report,assetType:'unknown'}),{code:'ASK_PROVIDER_INVALID'});
});
