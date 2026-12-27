import test from 'node:test';
import assert from 'node:assert/strict';
import { executeAskQuestion } from './ask-service.js';
import { authorizeAskRecordResult } from './ask-record-lookup.js';
import { recordAnswer } from './ask-inline-records.js';

const companyId='11111111-1111-4111-8111-111111111111';
const locationId='22222222-2222-4222-8222-222222222222';
const locationIds=[locationId];
const context={actor:{id:'owner',role:'office'},companyIds:new Set([companyId]),companyRoles:new Map([[companyId,'office']]),locationIds:new Set(locationIds)};
const run={companyId,locationIds,timezone:'America/Los_Angeles',text:"show mw all the workordes create in this month by chino yard and then check if they are right like there shouldn't be a workorder with unnecessary things like 10 brakes set instead of what a truck usually have."};
const items=Array.from({length:157},(_,n)=>({companyId,locationId,id:'33333333-3333-4333-8333-'+String(n).padStart(12,'0'),
  serial:'WO-'+n,location:{name:'Chino, CA'},asset:{unitNo:'Truck '+n},createdAt:'2026-12-04T10:00:00Z',lifecycle:'open'}));
function fixture(){
 const scope=async()=>({companyIds:[companyId],locationIds});
 return {now:()=>new Date('2027-01-01T03:00:00Z'),interpret:()=>assert.fail('should not guess a record filter'),
   recordContext:async()=>({companies:[],locations:[{id:locationId,companyId,name:'Chino, CA'}]}),
   resolveRecordModuleScope:scope,workorders:{resolveProductScope:scope,queryWorkorders:async input=>{
     assert.deepEqual(input.locationIds,locationIds);
     if(!input.recordIds) assert.deepEqual(input.recordPeriod,{from:'2026-12-01',to:'2026-12-31',timezone:run.timezone});
     return {total:items.length,items};
   }},
   reviewDecisions:async()=>({workorder:items[0],decisions:{parts:{access:'read'}}}),
   listedParts:async()=>items.map(({id},n)=>({id,parts:[{partNo:'BK',description:'Brake set',qty:n===156?'10':'1',uomCode:'set'}]})),
 };
}
test('compound Chino question reviews all created orders and puts unusual quantities first in Ask',async()=>{
 const deps=fixture();
 const result=await executeAskQuestion(run,context,deps);
 assert.equal(result.report.tables[0].rows.length,157);
 assert.match(result.text,/157/);
 const inline=recordAnswer(result,run.text);
 assert.match(inline.rows[0].join(' '),/WO-156.*10 set/);
 assert.match(inline.text,/Chino/);
 await authorizeAskRecordResult(result.recordAccess,run,context,deps);
 deps.reviewDecisions=async()=>({workorder:items[0],decisions:{parts:{access:'hidden'}}});
 await assert.rejects(authorizeAskRecordResult(result.recordAccess,run,context,deps));
 deps.listedParts=()=>assert.fail('hidden parts should not be read');
 const hidden=await executeAskQuestion(run,context,deps);
 assert.doesNotMatch(JSON.stringify(hidden),/Brake set/);
 assert.match(hidden.text,/unavailable|not reviewed/i);
});

test('a yard or time follow-up retains the review and reports evidence gaps',async()=>{
 const deps=fixture();
 const first=await executeAskQuestion(run,context,deps);
 const next=await executeAskQuestion({...run,text:'What about Chino?',input_context:{latest:first}},context,deps);
 assert.match(next.text,/157.*brake/i);
 assert.match(next.text,/157.*compar/i);
 const denied={...run,locationIds:[]};
 await assert.rejects(authorizeAskRecordResult(first.recordAccess,denied,context,deps));
});

test('refresh of a single yard review stays narrowed in a multi-yard conversation',async()=>{
 const deps=fixture(), other='44444444-4444-4444-8444-444444444444';
 const both={...run,locationIds:[locationId,other],conversation_id:'qa'};
 deps.recordContext=async()=>({companies:[],locations:[{id:locationId,companyId,name:'Chino, CA'},{id:other,companyId,name:'Phoenix, AZ'}]});
 const result=await executeAskQuestion(both,context,deps);
 deps.getRun=async()=>({conversation_id:'qa',result});
 const refreshed=await executeAskQuestion({...both,choiceId:'record-refresh:'+items[0].id},context,deps);
 assert.deepEqual(refreshed.recordAccess.locationIds,[locationId]);
});

test('Reports Ask switches only to a named authorized shop and rechecks it on refresh',async()=>{
 const other='44444444-4444-4444-8444-444444444444';
 const selected={...run,locationIds:[other],conversation_id:'qa'};
 const deps=fixture();
 const chino={companyId,id:locationId,name:'Chino, CA'};
 const phoenix={companyId,id:other,name:'Phoenix, AZ'};
 deps.recordContext=async()=>({companies:[],locations:[chino,phoenix]});
 const user={...context,locationIds:new Set([locationId,other])};
 const result=await executeAskQuestion(selected,user,deps);
 assert.deepEqual(result.recordAccess?.locationIds,[locationId]);
 assert.equal(result.recordAccess.locationScope,'requested');
 await authorizeAskRecordResult(result.recordAccess,selected,user,deps);
 deps.getRun=async()=>({conversation_id:'qa',result});
 const refreshed=await executeAskQuestion({...selected,choiceId:'record-refresh:'+items[0].id},user,deps);
 assert.equal(refreshed.recordAccess.locationScope,'requested');
 assert.deepEqual(refreshed.recordAccess.locationIds,[locationId]);
 const follow=await executeAskQuestion({...selected,text:'Check them',input_context:{latest:result}},user,deps);
 assert.deepEqual(follow.recordAccess.locationIds,[locationId]);
 deps.recordContext=async()=>({companies:[],locations:[phoenix,{...chino,companyId:other}]});
 assert.equal((await executeAskQuestion(selected,user,deps)).type,'clarification');
 await assert.rejects(authorizeAskRecordResult(result.recordAccess,selected,user,deps));
});
