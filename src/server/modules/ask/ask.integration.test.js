import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { handleAskApi } from '../../routes/ask.routes.js';
import { handleCustomerDirectoryApi } from '../../routes/customer-directory.routes.js';
import { handleVehiclesApi } from '../../routes/vehicles.routes.js';
import { currentAskContext } from './ask-access.js';
import { askWorkerDependencies } from './ask-service.js';
import { processAskRun } from './ask-worker.js';
import { searchPurchaseOrderIdentities } from '../../db/repositories/inventory-purchasing.repo.js';
import { claimAskRun } from '../../db/repositories/ask.repo.js';
import { closePool } from '../../db/pool.js';
import { saveNormalizedModulePolicy } from '../../db/repositories/module-access-rules.repo.js';
const url=process.env.ASK_TEST_DATABASE_URL;
function safe() { try { const u=new URL(url); return ['127.0.0.1','localhost','[::1]'].includes(u.hostname) && /^\/ask_build_test_[a-f0-9]{32}$/.test(u.pathname) && process.env.DATABASE_URL===url; } catch { return false; } }
test('routes persist help and reports, isolate owners, reauthorize and export snapshots', {skip:!safe()},async t=>{
 const pool=new pg.Pool({connectionString:url}); const suffix=randomUUID(); let profile,shop,shop2,authId,conv;
 async function request(method,path,body,context,extraDeps={}) { const result={}; const res={setHeader(){},writeHead(status,headers){result.status=status;result.headers=headers;},end(bytes){result.bytes=bytes;}}; const helpers={requestContext:context,readBody:async()=>body,sendJson(_r,status,payload){result.status=status;result.body=payload;}}; assert.equal(await handleAskApi({method},res,new URL('http://localhost'+path),helpers,{pool,...extraDeps}),true); return result; }
 try {
  const company=(await pool.query('select id from companies limit 1')).rows[0].id;
  authId=`ask-${suffix}`; await pool.query('insert into auth_user(id,name,email) values($1,$2,$3)',[authId,'Ask QA',`${suffix}@example.test`]);
  profile=(await pool.query('insert into user_profiles(auth_user_id,display_name) values($1,$2) returning id',[authId,'Ask QA'])).rows[0].id;
  shop=(await pool.query('insert into locations(company_id,name) values($1,$2) returning id',[company,`Ask QA ${suffix}`])).rows[0].id;
  shop2=(await pool.query('insert into locations(company_id,name) values($1,$2) returning id',[company,`Ask QA second ${suffix}`])).rows[0].id;
  await pool.query("insert into user_company_memberships(user_id,company_id,role) values($1,$2,'office')",[profile,company]);
  await pool.query('insert into user_location_memberships(user_id,company_id,location_id) values($1,$2,$3)',[profile,company,shop]);
  await pool.query('insert into user_location_memberships(user_id,company_id,location_id) values($1,$2,$3)',[profile,company,shop2]);
  let context=await currentAskContext(profile,pool); assert.ok(context?.actor);
  const created=await request('POST','/api/ask/conversations',{companyId:company,locationIds:[shop],timezone:'UTC',period:{from:'2026-12-01',to:'2026-12-09'}},context);
  assert.equal(created.status,201); conv=created.body.conversation.id;
  await t.test('personal chat pins survive reload beyond 100 recents and respect current access',async()=>{
   const pin=(id,pinned,actor=context)=>request('POST',`/api/ask/conversations/${id}/pin`,{pinned},actor);
   const list=async()=> (await request('GET',`/api/ask/conversations?companyId=${company}`,null,context)).body;
   const first=await pin(conv,true);
   assert.equal(first.status,200);
   const chat=first.body.conversation;
   assert.ok(chat.pinnedAt);
   assert.deepEqual(chat.updatedAt,created.body.conversation.updatedAt);
   assert.deepEqual((await pin(conv,true)).body.conversation.pinnedAt,chat.pinnedAt);
   assert.equal((await pin(conv,'false')).status,400);
   assert.equal((await pin(conv,false,null)).status,401);
   assert.equal((await pin(conv,false,{...context,actor:{id:randomUUID()}})).status,404);
   assert.equal((await pin(conv,false,{...context,companyIds:new Set()})).status,404);
   assert.equal((await pin(conv,false,{...context,locationIds:new Set()})).status,404);
   assert.equal((await pin(conv,false,{...context,sessionMode:'kiosk'})).status,403);
   try {
    const {rows}=await pool.query(`insert into ask_conversations(owner_id,company_id,location_ids,kind)
      select $1,$2,array[$3::uuid],case when n=1 then 'pinned_report' else 'chat' end
      from generate_series(1,103) n returning id,kind`,[profile,company,shop]);
    const hidden=rows.find(row=>row.kind==='pinned_report').id;
    assert.equal((await pin(hidden,true)).status,404);
    const recent=rows.filter(row=>row.kind==='chat').map(row=>row.id).sort().reverse();
    const second=recent.pop();
    assert.equal((await pin(second,true)).status,200);
    const {ownerId,conversations}=await list();
    assert.equal(ownerId,profile);
    assert.deepEqual(conversations.map(row=>row.id),[second,conv,...recent.slice(0,100)]);
    assert.deepEqual(conversations[1].pinnedAt,chat.pinnedAt);
    assert.equal((await pin(conv,false)).body.conversation.pinnedAt,null);
    assert.equal((await list()).conversations.some(row=>row.id===conv),false);
    const detail=await request('GET',`/api/ask/conversations/${conv}`,null,context);
    assert.equal(detail.body.conversation.pinnedAt,null);
    assert.deepEqual(detail.body.conversation.updatedAt,chat.updatedAt);
   } finally {
    await pool.query('delete from ask_conversations where owner_id=$1 and id<>$2',[profile,conv]);
   }
  });
  const post=await request('POST',`/api/ask/conversations/${conv}/messages`,{text:'How do I make an invoice from a workorder?',clientMessageId:randomUUID()},context); assert.equal(post.status,202);
  const runPath='/api/ask/runs/'+post.body.run.id;
  const control=action=>request('POST',runPath+'/'+action,{},context);
  assert.equal((await control('pause')).body.run.status,'paused');
  assert.equal(await claimAskRun(pool),null);
  assert.equal((await control('resume')).body.run.status,'queued');
  const running=await claimAskRun(pool);
  assert.equal((await control('pause')).body.run.status,'paused');
  await processAskRun(running,askWorkerDependencies({pool}));
  const held=(await request('GET',runPath,null,context)).body.run;
  assert.equal(held.status,'paused');
  assert.equal(held.result,null);
  assert.equal(held.held_outcome,undefined);
  const waiting=(await request('GET',`/api/ask/conversations/${conv}`,null,context)).body;
  assert.equal(waiting.messages.length,1);
  assert.equal(waiting.runs[0].status,'paused');
  assert.equal(waiting.runs[0].result,null);
  // Publish the held answer between the two history reads.
  let resumes;
  const interleaved=Object.create(pool);
  interleaved.query=async (sql,...args)=>{
   const result=await pool.query(sql,...args);
   if(!resumes && /from ask_(messages|runs) where conversation_id/.test(sql)) {
    resumes=await Promise.all([control('resume'),control('resume')]);
   }
   return result;
  };
  const snapshot=await request('GET',`/api/ask/conversations/${conv}`,null,context,{pool:interleaved});
  assert.equal(snapshot.status,200);
  assert.equal(snapshot.body.messages.at(-1).runId,post.body.run.id,'history must include the newly published reply');
  assert.equal(snapshot.body.runs.at(-1).status,"complete");
  assert.equal(snapshot.body.messages.length,2);
  assert.deepEqual(resumes.map(item=>item.status).sort(),[200,409]);
  assert.equal(resumes.find(item=>item.status===200).body.run.status,'complete');
  assert.equal((await control('pause')).status,409);
  let details=await request('GET',`/api/ask/conversations/${conv}`,null,context); assert.equal(details.body.messages.at(-1).result.type,'answer');
  assert.equal(details.body.messages.length,2);
  assert.equal(details.body.messages.at(-1).runId,post.body.run.id);
  const reportClientId=randomUUID();
  const reportRequest=await request('POST',`/api/ask/conversations/${conv}/messages`,{text:'show received quantities',clientMessageId:reportClientId},context);
  const interpret=async()=>({metrics:['received_quantity'],groupBy:['day'],entitySearch:[],period:{from:'2026-11-01',to:'2026-11-30'},currency:null,clarification:null});
  const reportPath='/api/ask/runs/'+reportRequest.body.run.id;
  const reportClaim=await claimAskRun(pool);
  assert.equal((await request('POST',reportPath+'/pause',{},context)).status,200);
  await processAskRun(reportClaim,askWorkerDependencies({pool,interpret}));
  await pool.query("update user_company_memberships set role='mechanic' where user_id=$1 and company_id=$2",[profile,company]);
  const mechanic=await currentAskContext(profile,pool);
  assert.equal((await request('POST',reportPath+'/resume',{},mechanic)).status,403);
  const stillPaused=await request('GET',reportPath,null,mechanic);
  assert.equal(stillPaused.body.run.status,'paused');
  assert.equal(stillPaused.body.run.result,null);
  await pool.query("update user_company_memberships set role='office' where user_id=$1 and company_id=$2",[profile,company]);
  context=await currentAskContext(profile,pool);
  assert.equal((await request('POST',reportPath+'/resume',{},context)).body.run.result.type,'report');
  const report=await request('GET',`/api/ask/runs/${reportRequest.body.run.id}`,null,context); assert.equal(report.body.run.result.type,'report');
  const exported=await request('GET',`/api/ask/runs/${reportRequest.body.run.id}/export?format=csv`,null,context); assert.equal(exported.status,200); assert.match(exported.bytes.toString(),/2026-11-01/);
  const pdfExportPath=`/api/ask/runs/${reportRequest.body.run.id}/export?format=pdf`;
  for(const renderHtmlToPdf of [async()=>{},async()=>{throw new Error('Chrome failed at /private/customer/report.pdf');}]) {
   const unavailable=await request('GET',pdfExportPath,null,context,{renderHtmlToPdf});
   assert.equal(unavailable.status,503);
   assert.deepEqual(unavailable.body,{code:'ASK_EXPORT_UNAVAILABLE',error:'PDF export is unavailable.'});
   assert.equal(JSON.stringify(unavailable.body).includes('/private'),false);
   const preserved=await request('GET',`/api/ask/runs/${reportRequest.body.run.id}`,null,context);
   assert.equal(preserved.status,200);assert.deepEqual(preserved.body.run.result,report.body.run.result);
  }
  const recovered=await request('GET',pdfExportPath,null,context,{renderHtmlToPdf:async(_html,pdf)=>writeFile(pdf,'%PDF-1.7\nroute fixture\n%%EOF\n')});
  assert.equal(recovered.status,200);assert.equal(recovered.headers['content-type'],'application/pdf');
  assert.match(recovered.bytes.toString(),/^%PDF-[\s\S]*%%EOF\s*$/);
  const scopeAfterPdf=await request('GET',`/api/ask/runs/${reportRequest.body.run.id}`,null,context);
  assert.deepEqual(scopeAfterPdf.body.run.result,report.body.run.result);
  const csvAfterPdf=await request('GET',`/api/ask/runs/${reportRequest.body.run.id}/export?format=csv`,null,context);
  assert.equal(csvAfterPdf.status,200);assert.equal(csvAfterPdf.bytes.toString(),exported.bytes.toString());

  await pool.query("update ask_runs set result=jsonb_set(result,'{report,charts}',$2::jsonb) where id=$1",[reportRequest.body.run.id,JSON.stringify([{id:'qa',title:'QA',points:[{key:'2026-11-06',label:'Nov 6',value:'1',filter:{period:{from:'2026-11-06',to:'2026-11-06'}}}]}])]);
  const action=await request('POST',`/api/ask/conversations/${conv}/messages`,{text:'Nov 6',choiceId:`report:${reportRequest.body.run.id}:0:0`,clientMessageId:randomUUID()},context);
  await processAskRun(await claimAskRun(pool),askWorkerDependencies({pool,interpret:()=>assert.fail('chart action must not call provider')}));
  const actionRun=await request('GET',`/api/ask/runs/${action.body.run.id}`,null,context); assert.deepEqual(actionRun.body.run.result.plan.period,{from:'2026-11-06',to:'2026-11-06'});
  const followup=await request('POST',`/api/ask/conversations/${conv}/messages`,{text:'Show each yard for the same day',clientMessageId:randomUUID()},context);
  let captured; const followInterpret=async input=>{captured=input;return {...await interpret(),period:input.period};};
  await processAskRun(await claimAskRun(pool),askWorkerDependencies({pool,interpret:followInterpret}));
  assert.deepEqual(captured.period,{from:'2026-11-06',to:'2026-11-06'});
  const followRun=await request('GET',`/api/ask/runs/${followup.body.run.id}`,null,context); assert.deepEqual(followRun.body.run.result.plan.period,captured.period);
  const refresh=await request('POST',`/api/ask/conversations/${conv}/messages`,{text:'Refresh',choiceId:`refresh:${reportRequest.body.run.id}`,clientMessageId:randomUUID()},context);
  await processAskRun(await claimAskRun(pool),askWorkerDependencies({pool,interpret:()=>assert.fail('refresh must not call provider')}));
  const refreshRun=await request('GET',`/api/ask/runs/${refresh.body.run.id}`,null,context); assert.deepEqual(refreshRun.body.run.result.plan.period,{from:'2026-11-01',to:'2026-11-30'});
  const clarify=await request('POST',`/api/ask/conversations/${conv}/messages`,{text:'show QA locations',clientMessageId:randomUUID()},context);
  const ambiguous=async()=>({...await interpret(),entitySearch:[{kind:'location',text:'Ask QA'}]});
  await processAskRun(await claimAskRun(pool),askWorkerDependencies({pool,interpret:ambiguous}));
  const question=await request('GET',`/api/ask/runs/${clarify.body.run.id}`,null,context); assert.equal(question.body.run.result.type,'clarification');
  await pool.query("update ask_runs set result=result-'authorizationMetadata'-'requiresFinancial' where id=$1",[clarify.body.run.id]);
  await pool.query('update user_location_memberships set active=false where user_id=$1 and location_id=$2',[profile,shop2]); context=await currentAskContext(profile,pool);
  const legacy=await request('GET',`/api/ask/runs/${clarify.body.run.id}`,null,context); assert.equal(legacy.status,409); assert.equal(JSON.stringify(legacy.body).includes(shop2),false);
  const legacyHistory=await request('GET',`/api/ask/conversations/${conv}`,null,context); assert.equal(legacyHistory.status,409); assert.equal(JSON.stringify(legacyHistory.body).includes(shop2),false);
  const staleChoice=question.body.run.result.choices.find(item=>item.id.endsWith(shop));
  const resumed=await request('POST',`/api/ask/conversations/${conv}/messages`,{text:'Choose',choiceId:staleChoice.id,clientMessageId:randomUUID()},context);
  await processAskRun(await claimAskRun(pool),askWorkerDependencies({pool,interpret:()=>assert.fail('expired choice must not call provider')}));
  const resumedRun=await request('GET',`/api/ask/runs/${resumed.body.run.id}`,null,context); assert.equal(resumedRun.body.run.status,'failed'); assert.equal(resumedRun.body.run.result,null); assert.equal(JSON.stringify(resumedRun.body).includes(shop2),false);
  await pool.query('update ask_runs set result=$2 where id=$1',[clarify.body.run.id,JSON.stringify(question.body.run.result)]);
  assert.equal((await request('GET',`/api/ask/runs/${clarify.body.run.id}`,null,context)).status,404);
  await pool.query('update user_location_memberships set active=true where user_id=$1 and location_id=$2',[profile,shop2]); context=await currentAskContext(profile,pool);
  await pool.query(`update ask_runs set result=jsonb_set(result,'{authorizationMetadata,lookupModules}','["workorders"]'::jsonb) where id=$1`,[clarify.body.run.id]);
  await pool.query("insert into product_module_access_rules(company_id,location_id,subject_type,role_key,module_key,access_mode,updated_by_user_id) values($1,$2,'role','office','workorders','off',$3)",[company,shop2,profile]);
  assert.equal((await request('GET',`/api/ask/runs/${clarify.body.run.id}`,null,context)).status,403);
  await pool.query('delete from product_module_access_rules where company_id=$1 and location_id=$2 and module_key=$3',[company,shop2,'workorders']);
  const choice=question.body.run.result.choices.find(item=>item.id.endsWith(shop)); assert.ok(choice);
  const selected=await request('POST',`/api/ask/conversations/${conv}/messages`,{text:choice.label,choiceId:choice.id,clientMessageId:randomUUID()},context);
  await processAskRun(await claimAskRun(pool),askWorkerDependencies({pool,interpret:()=>assert.fail('choice should reuse interpretation')}));
  const selectedRun=await request('GET',`/api/ask/runs/${selected.body.run.id}`,null,context); assert.deepEqual(selectedRun.body.run.result.plan.locationIds,[shop]);
  const switched=await request('POST',`/api/ask/conversations/${conv}/messages`,{text:'Only the second yard',clientMessageId:randomUUID()},context);
  await processAskRun(await claimAskRun(pool),askWorkerDependencies({pool,interpret:async()=>({...await interpret(),entitySearch:[{kind:'location',text:'Ask QA second'}]})}));
  const switchedRun=await request('GET',`/api/ask/runs/${switched.body.run.id}`,null,context); assert.deepEqual(switchedRun.body.run.result.plan.locationIds,[shop2]);
  const expanded=await request('POST',`/api/ask/conversations/${conv}/messages`,{text:'Show each yard',clientMessageId:randomUUID()},context);
  await processAskRun(await claimAskRun(pool),askWorkerDependencies({pool,interpret}));
  const expandedRun=await request('GET',`/api/ask/runs/${expanded.body.run.id}`,null,context); assert.deepEqual(new Set(expandedRun.body.run.result.plan.locationIds),new Set([shop,shop2]));
  const multi=await request('POST',`/api/ask/conversations/${conv}/messages`,{text:'Show reports for both named yards',clientMessageId:randomUUID()},context);
  const named=[{kind:'location',text:`Ask QA ${suffix}`},{kind:'location',text:`Ask QA second ${suffix}`}];
  const advanced={intent:'report',metrics:['workorder_count'],groupBy:['yard'],entitySearch:named,
   period:{from:'2026-11-01',to:'2026-11-30'},comparisonPeriod:{from:'2026-10-01',to:'2026-10-31'},assetType:'Truck',currency:null,clarification:null};
  await processAskRun(await claimAskRun(pool),askWorkerDependencies({pool,interpret:async()=>advanced}));
  const both=await request('GET',`/api/ask/runs/${multi.body.run.id}`,null,context);
  assert.deepEqual(new Set(both.body.run.result.plan.locationIds),new Set([shop,shop2]));
  assert.deepEqual(new Set(both.body.run.result.report.scope.locations.map(location=>location.id)),new Set([shop,shop2]));
  async function advancedFollowup(text,entitySearch) {
   const next=await request('POST',`/api/ask/conversations/${conv}/messages`,{text,clientMessageId:randomUUID()},context);
   await processAskRun(await claimAskRun(pool),askWorkerDependencies({pool,interpret:async()=>({...advanced,entitySearch,comparisonPeriod:null,assetType:null})}));
   return (await request('GET',`/api/ask/runs/${next.body.run.id}`,null,context)).body.run.result.plan;
  }
  const narrow=await advancedFollowup('Only the second yard',[named[1]]);
  assert.deepEqual(narrow.locationIds,[shop2]);
  assert.deepEqual(narrow.comparisonPeriod,advanced.comparisonPeriod);
  assert.equal(narrow.filters.assetType,'Truck');
  const clearWithChoice=await request('POST',`/api/ask/conversations/${conv}/messages`,
   {text:'Remove the comparison and include all vehicle types for Ask QA',clientMessageId:randomUUID()},context);
  await processAskRun(await claimAskRun(pool),askWorkerDependencies({pool,interpret:async()=>({...advanced,entitySearch:[{kind:'location',text:'Ask QA'}],comparisonPeriod:null,assetType:null})}));
  const clearPrompt=(await request('GET',`/api/ask/runs/${clearWithChoice.body.run.id}`,null,context)).body.run.result;
  assert.equal(clearPrompt.type,'clarification');
  const clearSelect=clearPrompt.choices.find(item=>item.id.endsWith(shop));
  const clearChoice=await request('POST',`/api/ask/conversations/${conv}/messages`,{text:clearSelect.label,choiceId:clearSelect.id,clientMessageId:randomUUID()},context);
  await processAskRun(await claimAskRun(pool),askWorkerDependencies({pool,interpret:()=>assert.fail('choice should not call provider')}));
  const clearPlan=(await request('GET',`/api/ask/runs/${clearChoice.body.run.id}`,null,context)).body.run.result.plan;
  assert.deepEqual(clearPlan.locationIds,[shop]);
  assert.equal(clearPlan.comparisonPeriod,undefined);
  assert.equal(clearPlan.filters.assetType,undefined);
  const cleared=await advancedFollowup('Remove the comparison and include all vehicle types',[]);
  assert.equal(cleared.comparisonPeriod,undefined);
  assert.equal(cleared.filters.assetType,undefined);
  const supplierPrefix=`Ambiguous supplier ${suffix}`;
  for (const name of [`Show part ${supplierPrefix} East`,`Show part ${supplierPrefix} West`]) {
   await pool.query('insert into inventory_suppliers(company_id,name) values($1,$2)',[company,name]);
  }
  const allWithChoice=await request('POST',`/api/ask/conversations/${conv}/messages`,
   {text:'For all yards, show receipts from '+supplierPrefix,clientMessageId:randomUUID()},context);
  const supplierWorker=askWorkerDependencies({pool,interpret:async()=>({...await interpret(),entitySearch:[{kind:'supplier',text:supplierPrefix}]})});
  await processAskRun(await claimAskRun(pool),supplierWorker);
  const supplierPrompt=(await request('GET',`/api/ask/runs/${allWithChoice.body.run.id}`,null,context)).body.run.result;
  assert.equal(supplierPrompt.type,'clarification');
  const supplierSelect=supplierPrompt.choices[0];
  const supplierChoice=await request('POST',`/api/ask/conversations/${conv}/messages`,{text:supplierSelect.label,choiceId:supplierSelect.id,clientMessageId:randomUUID()},context);
  await processAskRun(await claimAskRun(pool),askWorkerDependencies({pool,interpret:()=>assert.fail('supplier choice should not call provider')}));
  const supplierPlan=(await request('GET',`/api/ask/runs/${supplierChoice.body.run.id}`,null,context)).body.run.result.plan;
  assert.deepEqual(new Set(supplierPlan.locationIds),new Set([shop,shop2]));
  assert.equal(supplierPlan.filters.supplierId,supplierSelect.id.split(':')[1]);
  await t.test('making a report from the latest answer reuses the authorized plan exactly',async()=>{
   const followup=await request('POST',`/api/ask/conversations/${conv}/messages`,{text:'Make a report on it',clientMessageId:randomUUID()},context);
   await processAskRun(await claimAskRun(pool),askWorkerDependencies({pool,interpret:async()=>({clarification:'Which report should I make?'})}));
   const result=(await request('GET',`/api/ask/runs/${followup.body.run.id}`,null,context)).body.run.result;
   assert.equal(result.type,'report');
   assert.deepEqual(result.plan,supplierPlan);
  });
  await pool.query(`insert into ask_messages(conversation_id,role,body,created_at) select $1,'user','oldtest-'||n,now()+n*interval '1 second' from generate_series(1,505) n`,[conv]);
  await pool.query(`insert into ask_runs(conversation_id,message_id,status,created_at) select conversation_id,id,'complete',created_at from ask_messages where conversation_id=$1 and body like 'oldtest-%'`,[conv]);
  await pool.query(`insert into ask_messages(conversation_id,role,body,run_id,result,created_at) values($1,'assistant','older retry',$2,$3,now()+interval '1000 seconds')`,[conv,reportRequest.body.run.id,JSON.stringify(report.body.run.result)]);
  await pool.query("update user_company_memberships set role='mechanic' where user_id=$1 and company_id=$2",[profile,company]);
  context=await currentAskContext(profile,pool);
  assert.equal((await request('GET',`/api/ask/conversations/${conv}`,null,context)).status,403);
  const deniedAction=await request('POST',`/api/ask/conversations/${conv}/messages`,{text:'Refresh',choiceId:`refresh:${reportRequest.body.run.id}`,clientMessageId:randomUUID()},context);
  await processAskRun(await claimAskRun(pool),askWorkerDependencies({pool,interpret:()=>assert.fail('action must not call provider')}));
  const deniedRun=await request('GET',`/api/ask/runs/${deniedAction.body.run.id}`,null,context); assert.equal(deniedRun.body.run.status,'failed'); assert.equal(deniedRun.body.run.result,null);
  const replay=await request('POST',`/api/ask/conversations/${conv}/messages`,{text:'show received quantities',clientMessageId:reportClientId},context); assert.equal(replay.status,202); assert.deepEqual(Object.keys(replay.body.run).sort(),['conversationId','id','status']);
  await pool.query("update user_company_memberships set role='office' where user_id=$1 and company_id=$2",[profile,company]); context=await currentAskContext(profile,pool);
  const ambiguousQuestion=await request('POST',`/api/ask/conversations/${conv}/messages`,{text:'DEF last week for every yard',clientMessageId:randomUUID()},context);
  await processAskRun(await claimAskRun(pool),askWorkerDependencies({pool,interpret:async()=>({...await interpret(),clarification:'Purchased or used?'})}));
  const clarifyingAnswer=await request('POST',`/api/ask/conversations/${conv}/messages`,{text:'Used',clientMessageId:randomUUID()},context);
  let followContext; await processAskRun(await claimAskRun(pool),askWorkerDependencies({pool,interpret:async input=>{followContext=input; return await interpret();}}));
  assert.equal(followContext.question,'Used'); assert.equal(followContext.clarificationContext.originalQuestion,'DEF last week for every yard'); assert.deepEqual(followContext.clarificationContext.exchanges,[{question:'Purchased or used?',answer:'Used'}]);
  const clarified=await request('GET',`/api/ask/runs/${clarifyingAnswer.body.run.id}`,null,context); assert.deepEqual(new Set(clarified.body.run.result.plan.locationIds),new Set([shop,shop2]));
  const decemberPurchases={intent:'report',metrics:['received_value'],groupBy:['supplier','day'],
   period:{from:'2026-12-01',to:'2026-12-31'},currency:'USD',clarification:null};
  async function scopeFollowup(text,entitySearch,period=decemberPurchases.period) {
   const post=await request('POST',`/api/ask/conversations/${conv}/messages`,{text,clientMessageId:randomUUID()},context);
   await processAskRun(await claimAskRun(pool),askWorkerDependencies({pool,interpret:async()=>({...decemberPurchases,entitySearch,period})}));
   return (await request('GET',`/api/ask/runs/${post.body.run.id}`,null,context)).body.run.result;
  }
  function assertDecemberScope(result,locationId) {
   assert.equal(result.type,'report');
   assert.deepEqual(result.plan.locationIds,[locationId]);
   assert.deepEqual(result.plan.period,decemberPurchases.period);
   assert.deepEqual(result.plan.groupBy,decemberPurchases.groupBy);
   assert.equal(result.plan.currency,'USD');
  }
  await t.test('demonstrative wrapping still resolves an explicitly named shop',async()=>{
   const ambiguous=await scopeFollowup('Show these December purchases for this Ask QA shop.',[{kind:'location',text:'this Ask QA'}]);
   assert.equal(ambiguous.type,'clarification');
   assert.deepEqual(new Set(ambiguous.choices.map(choice=>choice.id.split(':')[1])),new Set([shop,shop2]));
   const ownShop=`Ask QA ${suffix}`;
   const result=await scopeFollowup(`Show these December purchases for this ${ownShop}.`,[{kind:'location',text:`this ${ownShop}`}]);
   assertDecemberScope(result,shop);
  });
  await t.test('current selected location resolves a saved location clarification without widening the latest shop',async()=>{
   const secondShop=`Ask QA second ${suffix}`;
   const second=await scopeFollowup(`Switch to ${secondShop}.`,[{kind:'location',text:secondShop}]);
   assertDecemberScope(second,shop2);
   const unknown=await scopeFollowup('Show December purchases for every yard and Missing QA Shop.',[{kind:'location',text:'Missing QA Shop'}]);
   assert.equal(unknown.type,'clarification');
   assert.match(unknown.text,/No matching location/);
   const result=await scopeFollowup('Use the current selected location. Show received purchase value in USD by supplier and day, December 1 to December 31, 2026.',
    [{kind:'location',text:'current selected location'},{kind:'location',text:'Missing QA Shop'}]);
   assertDecemberScope(result,shop2);
   const same=await scopeFollowup('Show the December purchases for this shop.',[{kind:'location',text:'this shop'}]);
   assertDecemberScope(same,shop2);

   assert.equal((await scopeFollowup('Show December purchases for Missing QA Shop.',[{kind:'location',text:'Missing QA Shop'}])).type,'clarification');
   const ownShop=`Ask QA ${suffix}`;
   const mixed=await scopeFollowup(`Use the current selected location. Also include ${ownShop}.`,
    [{kind:'location',text:'current selected location'},{kind:'location',text:ownShop}]);
   assert.equal(mixed.type,'clarification');
   assert.match(mixed.text,/which locations/i);
  });
  await t.test('joined current and named shops clarify after a failed location lookup',async()=>{
   const unknown=await scopeFollowup('Show December purchases for Missing QA Shop.',[{kind:'location',text:'Missing QA Shop'}]);
   assert.match(unknown.text,/No matching location/);
   const ownShop=`Ask QA ${suffix}`;
   const result=await scopeFollowup(`Use the current selected location and ${ownShop}.`,[{kind:'location',text:ownShop}]);
   assert.equal(result.type,'clarification');
   assert.match(result.text,/which locations/i);
  });
  await t.test('mixed current and named shops clarify during a regular report follow-up',async()=>{
   const secondShop=`Ask QA second ${suffix}`;
   assertDecemberScope(await scopeFollowup(`Switch to ${secondShop}.`,[{kind:'location',text:secondShop}]),shop2);
   const ownShop=`Ask QA ${suffix}`;
   const result=await scopeFollowup(`Show the December purchases for this shop and ${ownShop}.`,
    [{kind:'location',text:'this shop'},{kind:'location',text:ownShop}]);
   assert.equal(result.type,'clarification');
   assert.match(result.text,/which locations/i);
  });
  await t.test('selected supplier and date survive a current-location follow-up after chart drilldown',async()=>{
   const ownShop=`Ask QA ${suffix}`;
   const summary=await request('POST',`/api/ask/conversations/${conv}/messages`,{
    text:`Show December purchases for ${ownShop} by supplier and day.`,clientMessageId:randomUUID(),
   },context);
   await processAskRun(await claimAskRun(pool),askWorkerDependencies({pool,interpret:async()=>({
    ...decemberPurchases,entitySearch:[{kind:'location',text:ownShop}],
   })}));
   const period={from:'2026-12-06',to:'2026-12-06'};
   const supplierId=supplierSelect.id.split(':')[1];
   const replacement=supplierPrompt.choices.find(choice=>choice.id!==supplierSelect.id);
   await pool.query("update ask_runs set result=jsonb_set(result,'{report,charts}',$2::jsonb) where id=$1",[
    summary.body.run.id,JSON.stringify([{points:[{filter:{supplierId,period}}]}]),
   ]);
   const drilldown=await request('POST',`/api/ask/conversations/${conv}/messages`,{
    text:'Show 2026-12-06',choiceId:`report:${summary.body.run.id}:0:0`,clientMessageId:randomUUID(),
   },context);
   await processAskRun(await claimAskRun(pool),askWorkerDependencies({pool,interpret:()=>assert.fail('chart action should not call provider')}));
   const drilled=(await request('GET',`/api/ask/runs/${drilldown.body.run.id}`,null,context)).body.run.result;
   assert.equal(drilled.type,'report');
   assert.deepEqual(drilled.plan.period,period);
   assert.equal(drilled.plan.filters.supplierId,supplierId);

   // The provider output is not saved. Reproduce the entity lookup failure
   // with representative provider outputs across repeated requests.
   const sameSupplier={kind:'supplier',text:'the same supplier'};
   for (const text of [sameSupplier.text,supplierId,'current selected supplier','same vendor and date','supplier',
    'Missing QA Vendor',replacement.label]) {
    const result=await scopeFollowup('Only the current selected location, keep the same supplier and date.',
     [{kind:'supplier',text}], text===supplierId ? period : undefined);
    assert.equal(result.type,'report',`Provider search ${JSON.stringify(text)}: ${result.text}`);
    assert.deepEqual(result.plan,drilled.plan);
   }

   const nextPeriod={from:'2026-12-07',to:'2026-12-07'};
   const changed=await scopeFollowup("Keep the same supplier and use December 7. Don't use the same date.",[sameSupplier],nextPeriod);
   assert.equal(changed.plan.filters.supplierId,supplierId);
   assert.deepEqual(changed.plan.period,nextPeriod);
   const replaced=await scopeFollowup(`Don't keep the same supplier. Switch to ${replacement.label} and keep the same date.`,
    [sameSupplier,{kind:'supplier',text:replacement.label}],nextPeriod);
   assert.equal(replaced.plan.filters.supplierId,replacement.id.split(':')[1]);
   assert.deepEqual(replaced.plan.period,nextPeriod);

   const literalSupplier='Same Supplier';
   const literal=(await pool.query('insert into inventory_suppliers(company_id,name) values($1,$2) returning id',[company,literalSupplier])).rows[0];
   const explicitlyNamed=await scopeFollowup(`Switch to "${literalSupplier}" and keep the same date.`,
    [{kind:'supplier',text:literalSupplier}],nextPeriod);
   assert.equal(explicitlyNamed.plan.filters.supplierId,literal.id);
   const mixed=await scopeFollowup(`Keep the same supplier for now. Switch to ${replacement.label}.`,
    [{kind:'supplier',text:replacement.label}],nextPeriod);
   assert.equal(mixed.plan.filters.supplierId,replacement.id.split(':')[1]);

   const unknown=await scopeFollowup('Switch to Missing QA Vendor.',
    [sameSupplier,{kind:'supplier',text:'Missing QA Vendor'}],nextPeriod);
   assert.equal(unknown.type,'clarification');
   assert.match(unknown.text,/No matching supplier/);
   const cleared=await scopeFollowup('Clear the supplier filter and use the same date.',[sameSupplier],nextPeriod);
   assert.equal(cleared.type,'report');
   assert.equal(cleared.plan.filters.supplierId,undefined);
   const noSelection=await scopeFollowup('Only the current selected location, keep the same supplier and date.',
    [{kind:'supplier',text:supplierId}],nextPeriod);
   assert.equal(noSelection.type,'clarification');
   assert.match(noSelection.text,/No matching supplier/);
  });
  await t.test('implicit supplier switches ignore a wrong location candidate without widening the retained shop',async()=>{
   const supplierName=`Implicit Vendor ${suffix}`;
   const nextName=`Replacement Vendor ${suffix}`;
   const supplier=(await pool.query('insert into inventory_suppliers(company_id,name) values($1,$2) returning id',[company,supplierName])).rows[0];
   const nextSupplier=(await pool.query('insert into inventory_suppliers(company_id,name) values($1,$2) returning id',[company,nextName])).rows[0];
   const ownShop=`Ask QA ${suffix}`;
   const retainedPeriod={from:'2026-12-06',to:'2026-12-06'};
   const setup=await scopeFollowup(`Show purchases for ${supplierName} at ${ownShop}.`,
    [{kind:'supplier',text:supplierName},{kind:'location',text:ownShop}],retainedPeriod);
   assert.equal(setup.plan.filters.supplierId,supplier.id);
   const switched=await scopeFollowup(`Switch to ${nextName} and keep the same date.`,
    [{kind:'location',text:nextName}],{from:'2026-01-01',to:'2026-01-31'});
   assert.equal(switched.type,'report');
   assert.equal(switched.plan.filters.supplierId,nextSupplier.id);
   assert.deepEqual(switched.plan.locationIds,[shop]);
   assert.deepEqual(switched.plan.period,retainedPeriod);
   const plainSwitch=await scopeFollowup(`Switch to ${supplierName}.`,[{kind:'location',text:supplierName}],{from:'2026-02-01',to:'2026-02-28'});
   assert.equal(plainSwitch.plan.filters.supplierId,supplier.id);
   assert.deepEqual(plainSwitch.plan.period,retainedPeriod, 'A target-only switch cannot change dates');
   const literalName=`Every Yard Supply ${suffix}`;
   const literal=(await pool.query('insert into inventory_suppliers(company_id,name) values($1,$2) returning id',[company,literalName])).rows[0];
   const literalSwitch=await scopeFollowup(`Switch to "${literalName}" and keep the same date.`,[{kind:'location',text:literalName}]);
   assert.equal(literalSwitch.plan.filters.supplierId,literal.id);
   assert.deepEqual(literalSwitch.plan.locationIds,[shop], 'Supplier wording must not expand the selected yard scope');
   const missing=await scopeFollowup('Switch to Missing implicit vendor and keep the same date.',
    [{kind:'location',text:'Missing implicit vendor'}]);
   assert.equal(missing.type,'clarification');
   assert.match(missing.text,/No matching supplier/);
   assert.equal(missing.plan,undefined);
   const duplicateName=`Duplicate Vendor ${suffix}`;
   for (const name of [duplicateName+' East',duplicateName+' West']) await pool.query('insert into inventory_suppliers(company_id,name) values($1,$2)',[company,name]);
   const duplicate=await scopeFollowup(`Switch to ${duplicateName} and keep the same date.`,[{kind:'location',text:duplicateName}]);
   assert.equal(duplicate.type,'clarification');
   assert.match(duplicate.text,/Choose one supplier/);
   assert.equal(duplicate.choices.length,2);
   assert.ok(duplicate.choices.every(choice=>choice.label.startsWith(duplicateName)));
   const collision=(await pool.query('insert into inventory_suppliers(company_id,name) values($1,$2) returning id',[company,ownShop])).rows[0];
   const ambiguous=await scopeFollowup(`Switch to ${ownShop} and keep the same date.`,[{kind:'location',text:ownShop}]);
   assert.equal(ambiguous.type,'clarification');
   assert.match(ambiguous.text,/supplier or a shop/i);
   const explicitSupplier=await scopeFollowup(`Switch supplier to ${ownShop} and keep the same date.`,[{kind:'location',text:ownShop}]);
   assert.equal(explicitSupplier.type,'report');
   assert.equal(explicitSupplier.plan.filters.supplierId,collision.id);
   assert.deepEqual(explicitSupplier.plan.locationIds,[shop]);
   const secondShop=`Ask QA second ${suffix}`;
   const explicitShop=await scopeFollowup(`Switch shop to ${secondShop} and keep the same date.`,[{kind:'supplier',text:secondShop}]);
   assert.equal(explicitShop.type,'report');
   assert.deepEqual(explicitShop.plan.locationIds,[shop2]);
   assert.equal(explicitShop.plan.filters.supplierId,collision.id);
   const foreignCompany=(await pool.query('insert into companies(slug,name) values($1,$2) returning id',['implicit-foreign-'+suffix,'Other implicit supplier company'])).rows[0].id;
   const foreignName=`Foreign Vendor ${suffix}`;
   const foreignSupplier=(await pool.query('insert into inventory_suppliers(company_id,name) values($1,$2) returning id',[foreignCompany,foreignName])).rows[0];
   const foreign=await scopeFollowup(`Switch to ${foreignName} and keep the same date.`,[{kind:'location',text:foreignName}]);
   assert.equal(foreign.type,'clarification');
   assert.match(foreign.text,/No matching supplier/);
   assert.equal(JSON.stringify(foreign).includes(foreignSupplier.id),false);
  });
  const other={...context,actor:{...context.actor,id:randomUUID()}};
  assert.equal((await request('GET',`/api/ask/conversations/${conv}`,null,other)).status,404);
  await pool.query('update user_company_memberships set active=false where user_id=$1 and company_id=$2',[profile,company]); context=await currentAskContext(profile,pool);
  assert.equal((await request('GET',`/api/ask/runs/${reportRequest.body.run.id}`,null,context)).status,404);
  assert.equal((await request('GET',`/api/ask/runs/${reportRequest.body.run.id}/export?format=csv`,null,context)).status,404);
 } finally {
  if(conv) {await pool.query('delete from ask_runs where conversation_id=$1',[conv]);await pool.query('delete from ask_messages where conversation_id=$1',[conv]);await pool.query('delete from ask_conversations where id=$1',[conv]);}
  if(profile){await pool.query('delete from user_location_memberships where user_id=$1',[profile]);await pool.query('delete from user_company_memberships where user_id=$1',[profile]);await pool.query('delete from user_profiles where id=$1',[profile]);} if(shop || shop2) await pool.query('delete from locations where id=any($1::uuid[])',[[shop,shop2].filter(Boolean)]); if(authId) await pool.query('delete from auth_user where id=$1',[authId]); await pool.end(); await closePool();
 }
});

test('record lookup uses canonical identities and reauthorizes saved sources, choices, refresh and exports', {skip:!safe()},async()=>{
 const pool=new pg.Pool({connectionString:url}); const suffix=randomUUID().slice(0,8);
 const seed=async(sql,values)=>(await pool.query(sql,values)).rows[0]?.id;
 let context;
 async function request(method,path,body,handler=handleAskApi) {
  const result={}; const res={setHeader(){},writeHead(status){result.status=status;},end(bytes){result.bytes=bytes;}};
  const helpers={requestContext:context,readBody:async()=>body,sendJson(_res,status,payload){result.status=status;result.body=payload;}};
  assert.equal(await handler({method},res,new URL('http://localhost'+path),helpers,{pool}),true);
  return result;
 }
 try {
  const company=await seed("insert into companies(slug,name) values($1,'Ask record QA') returning id",['record-'+suffix]);
  const foreign=await seed("insert into companies(slug,name) values($1,'Other record QA') returning id",['other-'+suffix]);
  const authId='ask-record-'+suffix;
  await pool.query("insert into auth_user(id,name,email) values($1,'Ask record QA',$2)",[authId,authId+'@example.test']);
  const profile=await seed("insert into user_profiles(auth_user_id,display_name) values($1,'Ask record QA') returning id",[authId]);
  const shop=await seed("insert into locations(company_id,name) values($1,'Visible shop') returning id",[company]);
  const excludedShop=await seed("insert into locations(company_id,name) values($1,'Excluded shop') returning id",[company]);
  await pool.query("insert into user_company_memberships(user_id,company_id,role) values($1,$2,'office')",[profile,company]);
  await pool.query("insert into user_location_memberships(user_id,company_id,location_id) values($1,$2,$3)",[profile,company,shop]);
  context=await currentAskContext(profile,pool);
  await pool.query("insert into customer_directory_customers(company_id,name,created_by_user_id,updated_by_user_id) select $1,'A test entry '||i,$2,$2 from generate_series(1,510) i",[company,profile]);
  const customer=async(companyId,name,address)=>seed("insert into customer_directory_customers(company_id,name,address,created_by_user_id,updated_by_user_id) values($1,$2,$3,$4,$4) returning id",[companyId,name,address,profile]);
  const first=await customer(company,'Z fixture customer','Visible One');
  const second=await customer(company,'Z fixture customer','Visible Two');
  const contact=await seed("insert into customer_directory_contacts(company_id,customer_id,name,email,created_by_user_id,updated_by_user_id) values($1,$2,'Dispatch','lookup@example.test',$3,$3) returning id",[company,second,profile]);
  await customer(foreign,'Z fixture customer','Other tenant secret');
  const unit=async(location,account,name,tag)=>seed("insert into assets(company_id,location_id,customer_account_id,unit_type,unit_no,tag_names) values($1,$2,$3,'Truck',$4,$5) returning id",[company,location,account,name,JSON.stringify(tag)]);
  const linked=await unit(shop,second,'LOOKUP-TRUCK-LINKED',[]);
  await unit(shop,null,'LOOKUP-TRUCK-TAGGED',['Z fixture customer']);
  const outOfScopeUnit=await unit(excludedShop,second,'LOOKUP-TRUCK-OUTSIDE',[]);
  const exactCustomer=await request('GET',`/api/customers/${second}?companyId=${company}`,null,handleCustomerDirectoryApi);
  assert.equal(exactCustomer.body.customer.id,second);
  assert.deepEqual(exactCustomer.body.customer.contacts.map(row=>row.id),[contact]);
  await assert.rejects(request('GET',`/api/customers/${second}?companyId=${foreign}`,null,handleCustomerDirectoryApi),{statusCode:404});
  const exactUnit=await request('GET',`/api/units/${linked}?companyId=${company}`,null,handleVehiclesApi);
  assert.equal(exactUnit.body.unit.unitNo,'LOOKUP-TRUCK-LINKED');
  await assert.rejects(request('GET',`/api/units/${outOfScopeUnit}?companyId=${company}`,null,handleVehiclesApi),{statusCode:404});
  const workorder=await seed("insert into operational_workorders(company_id,location_id,serial,asset_id,created_by_user_id) values($1,$2,$3,$4,$5) returning id",[company,shop,'WO-'+suffix,linked,profile]);
  await seed("insert into operational_workorders(company_id,location_id,serial,created_by_user_id) values($1,$2,$3,$4) returning id",[company,excludedShop,'WO-'+suffix+'-OUTSIDE',profile]);
  await pool.query("update operational_workorders set created_at='2026-11-30T08:00:00Z' where id=$1",[workorder]);
  for (const [tag,when] of [['BEFORE','2026-11-30T07:59:59Z'],['AFTER','2026-12-07T08:00:00Z']]) {
   await seed("insert into operational_workorders(company_id,location_id,serial,asset_id,created_by_user_id,created_at) values($1,$2,$3,null,$4,$5) returning id",[company,shop,`WO-${tag}-${suffix}`,profile,when]);
  }
  const closed=await seed("insert into operational_workorders(company_id,location_id,serial,asset_id,created_by_user_id,created_at,status,closed_at) values($1,$2,$3,$4,$5,'2026-12-01T18:00:00Z','closed','2026-12-02T17:00:00Z') returning id",[company,shop,'WO-CLOSED-'+suffix,linked,profile]);
  const archived=await seed("insert into service_history_orders(company_id,source_provider,external_id,reference,status,asset_id,recorded_at) values($1,'odoo',$2,'Archive QA','done',$3,'2026-12-03T10:00:00Z') returning id",[company,'archive-'+suffix,linked]);
  const template=await seed("insert into template_definitions(company_id,family_key,applicability_key,name,created_by_user_id) values($1,'inspection','weekly_truck','Ask fixture template',$2) returning id",[company,profile]);
  const templateVersion=await seed("insert into template_versions(company_id,template_id,version_number,family_schema_version,renderer_version,definition,definition_sha256,created_by_user_id) values($1,$2,1,1,'qa','{}',repeat('a',64),$3) returning id",[company,template,profile]);
  const inspection=await seed("insert into inspections(company_id,location_id,asset_id,inspection_number,inspection_kind,unit_type,template_version_id,template_snapshot,template_snapshot_sha256,asset_snapshot,requested_by_user_id) values($1,$2,$3,$4,'weekly_truck','Truck',$5,'{}',repeat('a',64),'{\"unitNo\":\"LOOKUP-TRUCK-LINKED\"}',$6) returning id",[company,shop,linked,'INS-'+suffix,templateVersion,profile]);
  const completedInspection=await seed("insert into inspections(company_id,location_id,asset_id,inspection_number,inspection_kind,unit_type,template_version_id,template_snapshot,template_snapshot_sha256,asset_snapshot,requested_by_user_id,status,result,completed_at) values($1,$2,$3,$4,'weekly_truck','Truck',$5,'{}',repeat('a',64),'{\"unitNo\":\"LOOKUP-TRUCK-LINKED\"}',$6,'completed','passed','2026-12-02T18:00:00Z') returning id",[company,shop,linked,'INS-CLOSED-'+suffix,templateVersion,profile]);
  const supplier=await seed("insert into inventory_suppliers(company_id,name) values($1,'Record lookup supplier') returning id",[company]);
  const purchase=await seed("insert into inventory_purchase_orders(company_id,location_id,supplier_id,created_by,number,currency) values($1,$2,$3,$4,$5,'USD') returning id",[company,shop,supplier,profile,'PO-'+suffix]);
  const pendingPurchase=await seed("insert into inventory_purchase_orders(company_id,location_id,supplier_id,created_by,number,currency,status) values($1,$2,$3,$4,$5,'USD','awaiting_approval') returning id",[company,shop,supplier,profile,'PO-WAITING-'+suffix]);
  const discrepantPurchase=await seed("insert into inventory_purchase_orders(company_id,location_id,supplier_id,created_by,number,currency,status) values($1,$2,$3,$4,$5,'USD','closed_with_discrepancy') returning id",[company,shop,supplier,profile,'PO-DISCREPANCY-'+suffix]);
  await pool.query("update inventory_purchase_orders set created_at='2026-12-01T08:00:00Z' where id=$1",[purchase]);
  await pool.query("update inventory_purchase_orders set created_at='2026-12-01T07:59:59Z' where id=$1",[pendingPurchase]);
  await pool.query("update inventory_purchase_orders set created_at='2026-12-09T08:00:00Z' where id=$1",[discrepantPurchase]);
  const part=await seed("insert into parts_catalog(company_id,normalized_part_number,part_number,description,tracking_mode,uom_code) values($1,'lookupfilter','LOOKUP-FILTER','Lookup filter','quantity','ea') returning id",[company]);
  const supplierInvoice=await seed("insert into invoice_extraction_runs(company_id,location_id,created_by,document_hash,file_name,mime_type,byte_size,idempotency_key,status,provider,model,prompt_version,extracted_draft) values($1,$2,$3,repeat('a',64),'supplier.pdf','application/pdf',42,$4,'needs_review','qa','qa','qa',$5) returning id",[company,shop,profile,'supplier-'+suffix,JSON.stringify({invoiceNumber:{value:'BILL-'+suffix},vendorName:{value:'Record lookup supplier'},total:{value:999},currency:{value:'USD'}})]);
  const series=await seed("insert into customer_document_number_series(company_id,document_type,prefix) values($1,'invoice','INV-') returning id",[company]);
  const tax=await seed("insert into inventory_tax_profiles(company_id) values($1) returning id",[company]);
  const taxVersion=await seed("insert into inventory_tax_profile_versions(company_id,profile_id,version,name,currency,jurisdiction,components,state,reason,created_by,idempotency_key,request_hash) values($1,$2,1,'QA tax','USD','QA','[{\"name\":\"QA tax\",\"rate\":\"0\",\"compound\":false}]','active','QA fixture',$3,'tax-record',repeat('a',64)) returning id",[company,tax,profile]);
  const documentProfile=await seed("insert into customer_document_profiles(company_id,created_by_user_id) values($1,$2) returning id",[company,profile]);
  const profileVersion=await seed("insert into customer_document_profile_versions(company_id,profile_id,version,shop_identity,document_terms,authorization_text,discount_policy,default_currency,tax_profile_version_id,published_by_user_id,idempotency_key,request_hash,line_tax_policy) values($1,$2,1,'{}','{}','QA','{}','USD',$3,$4,'profile-record',repeat('a',64),$5) returning id",[company,documentProfile,taxVersion,profile,JSON.stringify({labor:'zero_rated',part:'zero_rated',shop_supply:'zero_rated',fee:'zero_rated',core_charge:'zero_rated',credit:'zero_rated'})]);
  const document=await seed("insert into customer_documents(company_id,location_id,workorder_id,document_type,number_series_id,number_value,document_number,created_by_user_id) values($1,$2,$3,'invoice',$4,1,$5,$6) returning id",[company,shop,workorder,series,'INV-'+suffix,profile]);
  const invoice=await seed("insert into customer_document_revisions(company_id,location_id,document_id,revision_number,profile_version_id,snapshot,content_hash,financial_fingerprint,recipient_snapshot,currency,subtotal,discount_total,tax_total,total_amount,issued_by_user_id,idempotency_key,request_hash,invoice_readiness,issued_at) values($1,$2,$3,1,$4,'{}',repeat('a',64),repeat('b',64),$7,'USD',0,0,0,0,$5,'invoice-record',repeat('a',64),$6,'2026-11-30T23:59:59-08') returning id",[company,shop,document,profileVersion,profile,JSON.stringify({workorderVersion:1,reconciliationHash:'0'.repeat(64),authorizationBasis:'fixture'}),JSON.stringify({company:'Z fixture customer',customerId:second})]);
  const created=await request('POST','/api/ask/conversations',{companyId:company,locationIds:[shop],timezone:'America/Los_Angeles'});
  assert.equal(created.status,201);
  const conversation=created.body.conversation.id;
  const get=id=>request('GET',`/api/ask/runs/${id}`);
  const exportCsv=id=>request('GET',`/api/ask/runs/${id}/export?format=csv`);
  const worker=askWorkerDependencies({pool,now:()=>new Date('2026-12-08T18:00:00Z'),interpret:()=>assert.fail('explicit record queries must not call provider')});
  async function ask(text,choiceId,dependencies=worker,conversationId=conversation) {
   const queued=await request('POST',`/api/ask/conversations/${conversationId}/messages`,{text,choiceId,clientMessageId:randomUUID()});
   assert.equal(queued.status,202);
   await processAskRun(await claimAskRun(pool),dependencies);
   const found=await get(queued.body.run.id);
   assert.equal(found.status,200);
   return found.body.run;
  }
  const ambiguous=await ask('Find customer Z fixture customer');
  assert.equal(ambiguous.result.type,'clarification');
  assert.deepEqual(new Set(ambiguous.result.recordAccess.ids),new Set([first,second]));
  assert.match(ambiguous.result.choices.find(choice=>choice.id.endsWith(second)).label,/Visible Two/);
  const selected=await ask('Choose Visible Two',`record-choice:${second}`);
  assert.equal(selected.result.report.tables[0].rows[0].address,'Visible Two');
  const customerExport=await exportCsv(selected.id);
  assert.equal(customerExport.status,200);
  assert.match(customerExport.bytes.toString(),/Visible Two/);
  assert.doesNotMatch(customerExport.bytes.toString(),/Visible One|Other tenant secret/);
  await pool.query("update customer_directory_customers set address='Changed address' where id=$1",[second]);
  const refreshed=await ask('Refresh lookup',`record-refresh:${selected.id}`);
  assert.equal(refreshed.result.report.tables[0].rows[0].address,'Changed address');

  const ownedChoice=await ask('Which trucks belong to Z fixture customer?');
  assert.equal(ownedChoice.result.type,'clarification');
  const owned=await ask('Choose Visible Two',`record-choice:${second}`);
  assert.deepEqual(owned.result.recordAccess.ids,[linked]);
  assert.equal(owned.result.sources[0].target.id,linked);
  assert.doesNotMatch(JSON.stringify(owned.result),/TAGGED|OUTSIDE/);
  const unrelated=await ask('Which trucks belong to Z fixture customer?');
  assert.equal(unrelated.result.type,'clarification');
  const noLinks=await ask('Choose Visible One',`record-choice:${first}`);
  assert.match(noLinks.result.text,/No linked units/);
  assert.deepEqual(noLinks.result.recordAccess.ids,[]);
  const exactIdByPrompt=new Map([
   ['Find truck LOOKUP-TRUCK-LINKED',linked],['Find workorder WO-'+suffix,workorder],
   ['Find inspection INS-'+suffix,inspection],['Find purchase order PO-'+suffix,purchase],
   ['Find part LOOKUP-FILTER',part],['Find invoice INV-'+suffix,invoice],
   ['Find supplier invoice BILL-'+suffix,supplierInvoice],
  ]);
  const runs=new Map();
  for (const [prompt,id] of exactIdByPrompt) {
   const found=await ask(prompt);
   assert.equal(found.result?.type,'record_lookup',prompt+' '+JSON.stringify(found.error));
   assert.deepEqual(found.result.recordAccess.ids,[id],prompt);
   if (found.result.sources[0].target) assert.equal(found.result.sources[0].target.id,id);
   else assert.match(found.result.sources[0].href,new RegExp(id));
   runs.set(id,found.id);
  }
  const pendingBill=(await get(runs.get(supplierInvoice))).body.run.result.report.tables[0].rows[0];
  assert.equal(pendingBill.total,null,'unverified extraction is not a bill amount');
  await pool.query(`update invoice_extraction_runs set status='reviewed',reviewed_at=now(),reviewed_by=$2,
    reviewed_draft=extracted_draft || '{"total":{"value":45.5}}'::jsonb where id=$1`,[supplierInvoice,profile]);
  const reviewedBill=(await ask('Find supplier invoice BILL-'+suffix)).result;
  assert.match(reviewedBill.text,/45.5.*USD/);
  assert.doesNotMatch(reviewedBill.text,/999/);
  assert.equal((await get(runs.get(invoice))).body.run.result.report.tables[0].rows[0].status,'Unverified');
  await pool.query("insert into customer_document_events(company_id,location_id,document_id,revision_id,revision_hash,event_type,actor_type,actor_user_id,idempotency_key,request_hash) values($1,$2,$3,$4,repeat('a',64),'issued','staff',$5,$6,repeat('a',64))",[company,shop,document,invoice,profile,'issue-'+suffix]);
  assert.equal((await ask('Find invoice INV-'+suffix)).result.report.tables[0].rows[0].status,'Issued');
  const statusLookup=await ask('What is the status of inspection INS-'+suffix+'?');
  assert.equal(statusLookup.result?.type,'record_lookup');
  assert.deepEqual(statusLookup.result.recordAccess.ids,[inspection]);
  assert.equal(statusLookup.result.report.tables[0].rows[0].status,'Requested');
  const alternate=await seed("insert into parts_catalog(company_id,normalized_part_number,part_number,description,tracking_mode,uom_code) values($1,'lookupseal','LOOKUP-SEAL','Lookup seal','quantity','ea') returning id",[company]);
  const partConversation=(await request('POST','/api/ask/conversations',{companyId:company,locationIds:[shop]})).body.conversation.id;
  const stockPartWorker=names=>askWorkerDependencies({pool,interpret:async()=>({
   intent:'report',metrics:['stock_available'],groupBy:['part'],
   entitySearch:names.map(text=>({kind:'part',text})),
   period:{from:'2026-11-01',to:'2026-11-30'},currency:null,clarification:null,
  })});
  const scalarConflict=await ask('How much of LOOKUP-FILTER and LOOKUP-SEAL is in stock?',undefined,stockPartWorker(['LOOKUP-FILTER','LOOKUP-SEAL']),partConversation);
  assert.equal(scalarConflict.result?.type,'clarification');
  assert.deepEqual(new Set(scalarConflict.result.choices.map(choice=>choice.id.split(':')[1])),new Set([part,alternate]));
  const firstChoice=scalarConflict.result.choices.find(choice=>choice.id.endsWith(part));
  const chosenPart=await ask(firstChoice.label,firstChoice.id,worker,partConversation);
  assert.equal(chosenPart.result?.plan.filters.partId,part);
  assert.equal(chosenPart.result?.type,'report');
  const aliasLookup=await ask('How much LOOKUP-FILTER or lookup filter is in stock?',undefined,
   stockPartWorker(['LOOKUP-FILTER','lookup filter']),partConversation);
  assert.equal(aliasLookup.result?.type,'report');
  assert.equal(aliasLookup.result?.plan.filters.partId,part);
  const pendingOrders=await ask('List pending approval purchase orders');
  assert.deepEqual(pendingOrders.result.recordAccess.ids,[pendingPurchase]);
  assert.equal(pendingOrders.result.report.tables[0].rows[0].status,'Awaiting approval');
  const discrepantOrders=await ask('List purchase orders closed with discrepancy');
  assert.deepEqual(discrepantOrders.result.recordAccess.ids,[discrepantPurchase]);
  assert.equal(discrepantOrders.result.report.tables[0].rows[0].status,'Closed with discrepancy');
  const monthOrders=await ask('show me the purchase in the thia month');
  assert.equal(monthOrders.result?.type,'record_lookup',JSON.stringify(monthOrders.error));
  assert.deepEqual(monthOrders.result.recordAccess.ids,[purchase]);
  assert.deepEqual(monthOrders.result.report.scope.period,{from:'2026-12-01',to:'2026-12-08'});
  assert.ok(monthOrders.result.report.notices.includes('Date filter uses order creation date.'));
  const monthOrderReport=await ask('Make a report on it');
  assert.deepEqual(monthOrderReport.result.recordQuery,monthOrders.result.recordQuery);
  assert.deepEqual(monthOrderReport.result.recordAccess.ids,[purchase]);
  // The ten-row preview cannot define this month's total. An excluded
  // shop, pre-month and post-month orders must never affect it.
  await pool.query(`with added as (
    insert into inventory_purchase_orders(company_id,location_id,supplier_id,created_by,number,currency,status,created_at)
    select $1,case when i=14 then $3::uuid else $2::uuid end,$4,$5,'M-'||i,
      case when i=11 then 'CAD' else 'USD' end,case when i=12 then 'cancelled' else 'ordered' end,
      '2026-12-02T08:00:00Z'::timestamptz + i * interval '1 hour'
    from generate_series(1,14) i returning company_id,id,number
  ) insert into inventory_purchase_lines(company_id,order_id,catalog_part_id,part_number,description,uom_code,quantity,unit_price)
    select company_id,id,$6::uuid,'LOOKUP-FILTER','QA filter','ea',2,case when number='M-13' then null else 1.2345 end from added
    union all select company_id,id,$6::uuid,'LOOKUP-FILTER','QA filter','ea',1,5 from added where number in ('M-1','M-13')`,
    [company,shop,excludedShop,supplier,profile,part]);
  // Only active allocations in the same shop and actual PO uploads are evidence.
  await pool.query(`insert into inventory_purchase_invoice_allocations
    (company_id,invoice_run_id,invoice_line_index,purchase_line_id,quantity,status,request_hash,created_by)
    select p.company_id,$2,idx,l.id,1,case when p.number='M-10' then 'released' else 'planned' end,repeat('a',64),$3
    from inventory_purchase_orders p join inventory_purchase_lines l on l.order_id=p.id
    cross join generate_series(0,1) idx where p.company_id=$1 and p.number in ('M-10','M-11')`,[company,supplierInvoice,profile]);
  const bill=await seed(`insert into inventory_purchase_bill_documents
    (company_id,order_id,uploaded_by,idempotency_key,request_hash,file_name,mime_type,byte_size,content_sha256,reference,ciphertext,iv,auth_tag,key_version)
    select company_id,id,$2,gen_random_uuid(),repeat('b',64),'legacy.pdf','application/pdf',1,repeat('b',64),'Legacy','x','x','x','1'
    from inventory_purchase_orders where company_id=$1 and number='M-11' returning id`,[company,profile]);
  const purchases=await ask('Show me purchases this month');
  const purchaseRows=purchases.result.report.tables[0].rows;
  assert.equal(purchaseRows.length,10);
  const linkedOrder=purchaseRows.find(row=>row.number==='M-11');
  assert.equal(linkedOrder.invoiceLinks?.length,2);
  assert.ok(linkedOrder.invoiceLinks.some(link=>link.href.endsWith('/'+linkedOrder.id+'/bills/'+bill)));
  assert.ok(linkedOrder.invoiceLinks.some(link=>link.href.includes('invoiceRun='+supplierInvoice)));
  assert.deepEqual(purchases.result.recordRelatedAccess[0].ids,[supplierInvoice]);
  assert.ok(purchaseRows.filter(row=>row!==linkedOrder).every(row=>!row.invoiceLinks));

  assert.match(purchases.result.text,/2\.469 CAD.*29\.69 USD/);
  assert.match(purchases.result.text,/14/);
  assert.equal(purchaseRows[0].total,null);
  assert.equal(purchaseRows[1].status,'Cancelled');
  assert.equal(purchaseRows[2].currency,'CAD');
  assert.equal(purchaseRows[2].total,'2.469');
  assert.deepEqual(purchases.result.report.purchaseSummary,{count:14,byCurrency:[
    {currency:'CAD',total:'2.469',count:1,excludedCount:0,unknownCount:0},
    {currency:'USD',total:'29.69',count:13,excludedCount:2,unknownCount:1},
  ]});
  assert.deepEqual((await get(purchases.id)).body.run.result.report.purchaseSummary,purchases.result.report.purchaseSummary);
  await pool.query(`insert into invoice_source_documents
    (company_id,run_id,ciphertext,iv,auth_tag,key_version,content_sha256,mime_type,byte_size,retention_until)
    values($1,$2,'x',repeat('x',12)::bytea,repeat('x',16)::bytea,'1',repeat('a',64),'application/pdf',1,now()+interval '1 day')`,[company,supplierInvoice]);
  const sourceHref='/api/office/invoice-extractions/'+supplierInvoice+'/source';
  const withOriginal=await ask('Show me purchases this month');
  const linkedOriginal=withOriginal.result.report.tables[0].rows.find(row=>row.id===linkedOrder.id);
  assert.equal(linkedOriginal.invoiceLinks.filter(link=>link.href===sourceHref).length,1);
  assert.ok(linkedOriginal.href.includes('companyId='+company));
  const supplierDetail=await ask('Find supplier invoice BILL-'+suffix);
  assert.equal(supplierDetail.result.report.tables[0].rows[0].invoiceLinks[0].href,sourceHref);
  const byId=await searchPurchaseOrderIdentities({companyId:company,locationIds:[shop],ids:[purchaseRows[2].id],limit:11},{query:pool.query.bind(pool)});
  assert.equal(byId[0].purchaseSummary,null);
  const probe=await pool.connect();
  try {
    await probe.query('begin');
    await probe.query(`insert into inventory_purchase_orders(company_id,location_id,supplier_id,created_by,number,currency,status)
      select $1,$2,$3,$4,'QA-budget-'||i,'USD','ordered' from generate_series(1,5001) i`,[company,shop,supplier,profile]);
    const overBudget=await searchPurchaseOrderIdentities({companyId:company,locationIds:[shop],text:'QA-budget-',limit:11},{query:probe.query.bind(probe)});
    assert.equal(overBudget.length,11);
    assert.equal(overBudget[0].purchaseSummary,null);
  } finally {
    await probe.query('rollback');
    probe.release();
  }
  const costConversation=(await request('POST','/api/ask/conversations',{companyId:company,locationIds:[shop]})).body.conversation.id;
  let interpretedCosts=false;
  const costWorker=askWorkerDependencies({pool,interpret:async({question})=>{
   interpretedCosts=true;
   return {intent:'report',metrics:[question.includes('labor minutes')?'actual_labor_minutes':'repair_cost_coverage'],
    groupBy:['vehicle'],entitySearch:[],period:{from:'2026-01-01',to:'2026-12-08'},currency:'USD',clarification:null};
  }});
  const costs=await ask('What are actual repair costs by truck this year?',undefined,costWorker,costConversation);
  const time=await ask('Show actual labor minutes by truck this year',undefined,costWorker,costConversation);
  assert.equal(interpretedCosts,true);
  assert.equal(costs.result?.type,'report',JSON.stringify(costs.error));
  assert.equal(costs.result.plan.metric,'repair_cost_coverage');
  assert.equal(time.result?.type,'report',JSON.stringify(time.error));
  assert.equal(time.result.plan.metric,'actual_labor_minutes');
  const protectedRuns=[costs.id,time.id];
  for (const id of protectedRuns) assert.equal((await exportCsv(id)).status,200);
  for (const section of ['parts','diagnosisRepair']) {
   await saveNormalizedModulePolicy({companyId:company,locationId:shop,actorId:profile,
    moduleAccess:{office:{detail:{[section]:'hidden'}}}},{pool});
   assert.equal((await request('GET',`/api/ask/conversations/${costConversation}`)).status,403,section);
   for (const id of protectedRuns) {
    assert.equal((await get(id)).status,403,section);
    assert.equal((await exportCsv(id)).status,403,section);
    const rejectedRefresh=await ask('Refresh the repair report',`refresh:${id}`,worker,costConversation);
    assert.equal(rejectedRefresh.error?.code,'ASK_ACCESS_REVOKED',section);
   }
   await saveNormalizedModulePolicy({companyId:company,locationId:shop,actorId:profile,moduleAccess:{}},{pool});
   for (const id of protectedRuns) assert.equal((await get(id)).status,200,section);
  }
  const selectedTruck=await ask('Find truck LOOKUP-TRUCK-LINKED');
  const history=await ask('Show its history');
  assert.equal(history.result?.type,'record_lookup');
  assert.equal(history.result.recordSelection.id,selectedTruck.result.recordAccess.ids[0]);
  assert.deepEqual(history.result.report.tables.map(table=>table.rows.map(row=>row.id)),[[closed],[completedInspection]]);
  assert.match(history.result.report.notices.join(' '),/Odoo archive records require company admin/);
  assert.doesNotMatch(JSON.stringify(history.result),/Archive QA/);
  const noHistory=await ask('Show vehicle LOOKUP-TRUCK-TAGGED service history');
  assert.equal(noHistory.result.type,'record_lookup');
  assert.ok(noHistory.result.report.tables.every(table=>table.rows.length===0));
  assert.match(noHistory.result.report.notices.join(' '),/No matching history is recorded/);
  const dated=await ask('List open workorders last week');
  assert.deepEqual(dated.result.recordAccess.ids,[workorder]);
  assert.deepEqual(dated.result.report.scope.period,{from:'2026-11-30',to:'2026-12-06'});
  assert.match(dated.result.report.notices.join(' '),/creation date/);
  const relatedInspections=await ask('Show inspections for truck LOOKUP-TRUCK-LINKED');
  assert.deepEqual(new Set(relatedInspections.result.recordAccess.ids),new Set([inspection,completedInspection]));
  assert.equal(relatedInspections.result.recordAccess.vehicleId,linked);
  const datedInvoices=await ask('Invoices for customer Z fixture customer last month');
  assert.equal(datedInvoices.result.type,'clarification');
  const selectedInvoices=await ask('Choose Visible Two',`record-choice:${second}`);
  assert.deepEqual(selectedInvoices.result.recordAccess.ids,[invoice]);
  assert.equal(selectedInvoices.result.recordAccess.customerId,second);
  assert.match(selectedInvoices.result.report.notices.join(' '),/Older invoices may lack/);
  const contextualConversation=await request('POST','/api/ask/conversations',{
   companyId:company,locationIds:[shop],context:{kind:'workorder',id:workorder},
  });
  const contextualQueued=await request('POST',`/api/ask/conversations/${contextualConversation.body.conversation.id}/messages`,{
   text:'Open this workorder',clientMessageId:randomUUID(),
  });
  await processAskRun(await claimAskRun(pool),worker);
  const contextualRun=await get(contextualQueued.body.run.id);
  assert.deepEqual(contextualRun.body.run.result?.recordAccess.ids,[workorder],JSON.stringify(contextualRun.body.run.error));
  const invoiceRun=await get(runs.get(invoice));
  assert.equal(Number(invoiceRun.body.run.result.report.tables[0].rows[0].total),0);
  const bounded=await ask('List customers A test entry');
  assert.equal(bounded.result.recordAccess.ids.length,10);
  assert.match(bounded.result.report.notices.join(' '),/first 10 matching/);
  const wildcard=await ask('List workorders "%"');
  assert.deepEqual(wildcard.result.recordAccess.ids,[]);
  const foreignScope=await request('POST','/api/ask/conversations',{companyId:foreign,locationIds:[shop]});
  assert.equal(foreignScope.status,404);

  await pool.query("insert into user_location_memberships(user_id,company_id,location_id) values($1,$2,$3)",[profile,company,excludedShop]);
  await pool.query("update user_company_memberships set role='admin' where user_id=$1 and company_id=$2",[profile,company]);
  context=await currentAskContext(profile,pool);
  // Reports starts from one selected shop. Only an explicit company-wide
  // archive question should search all authorized locations.
  async function archiveReport(text,metric='odoo_service_order_count') {
   const created=await request('POST','/api/ask/conversations',{companyId:company,locationIds:[shop]});
   const queued=await request('POST',`/api/ask/conversations/${created.body.conversation.id}/messages`,{text,clientMessageId:randomUUID()});
   const interpret=async()=>({metrics:[metric],groupBy:[metric==='odoo_listed_part_quantity'?'part':'day'],
    entitySearch:[],period:{from:'2026-12-01',to:'2026-12-31'},currency:null,clarification:null});
   await processAskRun(await claimAskRun(pool),askWorkerDependencies({pool,interpret}));
   return (await get(queued.body.run.id)).body.run;
  }
  const companyQuestion='Show Odoo service order count by day for the whole company in December 2026';
  const companyOrders=await archiveReport(companyQuestion);
  assert.equal(companyOrders.status,'complete',JSON.stringify(companyOrders.error));
  assert.deepEqual(new Set(companyOrders.result.plan.locationIds),new Set([shop,excludedShop]));
  assert.deepEqual(companyOrders.result.report.scope.locations,[]);
  assert.equal(companyOrders.result.report.metrics[0].value,'1');
  const companyParts=await archiveReport('Show Odoo listed part quantity by part across all yards in December 2026','odoo_listed_part_quantity');
  assert.equal(companyParts.status,'complete',JSON.stringify(companyParts.error));
  assert.deepEqual(new Set(companyParts.result.plan.locationIds),new Set([shop,excludedShop]));
  const singleShop=await archiveReport('Show Odoo service order count by day at Visible shop in December 2026');
  assert.equal(singleShop.status,'failed');
  assert.equal(singleShop.result,null);
  const adminConversation=await request('POST','/api/ask/conversations',{companyId:company,locationIds:[shop,excludedShop]});
  const adminQueued=await request('POST',`/api/ask/conversations/${adminConversation.body.conversation.id}/messages`,{
   text:'Show vehicle LOOKUP-TRUCK-LINKED service history',clientMessageId:randomUUID(),
  });
  await processAskRun(await claimAskRun(pool),worker);
  const adminHistory=(await get(adminQueued.body.run.id)).body.run;
  assert.equal(adminHistory.result?.type,'record_lookup',JSON.stringify(adminHistory.error));
  const archivedTable=adminHistory.result.report.tables.find(table=>table.id==='odoo_vehicle_history');
  assert.deepEqual(archivedTable.rows.map(row=>[row.id,row.dateEvidence]),[[archived,'Recorded date']]);
  const archiveTarget=adminHistory.result.sources.find(source=>source.id===archived)?.target;
  assert.deepEqual(archiveTarget,{kind:'odoo_service_order',id:archived,companyId:company,assetId:linked,record:'Archive QA',
   status:'Done',date:'2026-12-03',dateEvidence:'Recorded date',serviceLines:[]});
  assert.match(adminHistory.result.report.notices.join(' '),/no historical shop attribution/);
  await pool.query("update user_company_memberships set role='office' where user_id=$1 and company_id=$2",[profile,company]);
  context=await currentAskContext(profile,pool);
  assert.equal((await get(companyOrders.id)).status,403);
  assert.equal((await exportCsv(companyOrders.id)).status,403);
  const deniedArchive=await archiveReport(companyQuestion);
  assert.equal(deniedArchive.status,'failed');
  assert.equal(deniedArchive.result,null);
  assert.equal((await get(adminQueued.body.run.id)).status,404);
  assert.equal((await exportCsv(adminQueued.body.run.id)).status,404);
  await pool.query("insert into product_module_access_rules(company_id,location_id,subject_type,role_key,module_key,access_mode,updated_by_user_id) values($1,$2,'role','office','workorders','off',$3)",[company,shop,profile]);
  const unitWithHiddenRepair=await request('GET',`/api/units/${linked}?companyId=${company}`,null,handleVehiclesApi);
  assert.equal(unitWithHiddenRepair.body.unit.activeWorkorder,null);
  assert.equal(unitWithHiddenRepair.body.unit.repairStateAvailable,false);
  assert.equal((await get(runs.get(workorder))).status,404);
  assert.equal((await exportCsv(runs.get(workorder))).status,404);
  assert.equal((await request('GET',`/api/ask/conversations/${conversation}`)).status,404);
  const lockedRefresh=await ask('Refresh lookup',`record-refresh:${runs.get(workorder)}`);
  assert.equal(lockedRefresh.error.code,'ASK_ACCESS_REVOKED');
  await pool.query("update user_company_memberships set role='mechanic' where user_id=$1 and company_id=$2",[profile,company]);
  context=await currentAskContext(profile,pool);
  assert.equal((await get(runs.get(invoice))).status,404);
  assert.equal((await exportCsv(runs.get(part))).status,404);
  const restrictedHelp=await ask('How do I record a DEF fill?');
  assert.match(restrictedHelp.result.text,/Office or Admin/);
  assert.deepEqual(restrictedHelp.result.sources,[]);
 } finally {
  // The runner drops the safety-checked disposable database containing immutable fixtures.
  await pool.end(); await closePool();
 }
});
