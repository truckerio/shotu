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
