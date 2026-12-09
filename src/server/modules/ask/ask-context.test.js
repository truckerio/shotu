import test from 'node:test'; import assert from 'node:assert/strict';
import { answerWorkorderContext } from './ask-context.js';
test('context status uses authorized record in the selected scope',async()=>{
 const context={actor:{id:'u'}}; const run={text:'What is the status of this workorder?',context:{kind:'workorder',id:'w'},companyId:'c',locationIds:['l']};
 const result=await answerWorkorderContext(run,context,{readWorkorder:async(actor,id)=>{assert.equal(actor,context);assert.equal(id,'w');return {workorder:{id:'w',companyId:'c',locationId:'l',serial:'W1',status:'open'}};}});
 assert.match(result.text,/open/); assert.equal(result.accessRecord.id,'w'); assert.equal(result.sources[0].href,'/?workorder=w');
});
test('context record cannot cross selected company or location',async()=>{
 await assert.rejects(answerWorkorderContext({text:'status of this workorder',context:{kind:'workorder',id:'w'},companyId:'c',locationIds:['l']},{actor:{id:'u'}},{readWorkorder:async()=>({workorder:{id:'w',companyId:'other',locationId:'l',status:'open'}})}),e=>e.statusCode===404);
});
test('an open workorder never replaces a named record or aggregate status question',async()=>{
 for(const text of ['Compare work order status across shops','What is the workorder status for WO-123?','Show the status of this workorder and WO-123','What is its status?']) {
  let reads=0;
  const result=await answerWorkorderContext({text,context:{kind:'workorder',id:'current'},companyId:'c',locationIds:['l']},{actor:{id:'u'}},{readWorkorder:async()=>{reads++;return {workorder:{id:'current',companyId:'c',locationId:'l',serial:'WO-CURRENT',status:'open'}};}});
  assert.equal(result,null,text);assert.equal(reads,0,text);
 }
});
