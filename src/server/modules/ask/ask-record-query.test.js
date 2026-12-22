import test from 'node:test';
import assert from 'node:assert/strict';
import { explicitRecordQuery, parseRecordQuery, RECORD_STATUS_BY_KIND, RECORD_KINDS } from './ask-record-query.js';
import { executeAskQuestion } from './ask-service.js';

const companyId='11111111-1111-4111-8111-111111111111';
const locationId='22222222-2222-4222-8222-222222222222';
const customerId='33333333-3333-4333-8333-333333333333';
const run={companyId,locationIds:[locationId]};
const context={actor:{id:'owner',role:'office'},companyIds:new Set([companyId]),companyRoles:new Map([[companyId,'office']]),locationIds:new Set([locationId])};

test('explicit record syntax handles record type and vehicle ownership without intercepting analytics',()=>{
 assert.deepEqual(explicitRecordQuery('Which trucks does Redwood Trucking have?'),{
  kind:'vehicle',query:'',mode:'list',customer:'Redwood Trucking',unitType:'Truck',filters:null,
 });
 assert.deepEqual(explicitRecordQuery('Find supplier invoice #PO009'),{
  kind:'supplier_invoice',query:'PO009',mode:'single',customer:null,unitType:null,filters:null,
 });
 assert.equal(explicitRecordQuery('Show parts used at Chino last week'),null);
 assert.equal(explicitRecordQuery('Show workorder cost by shop'),null);
});

test('semantic follow-up receives the currently authorized previous lookup and resolves the exact selection',async()=>{
 const query={kind:'customer',query:'Redwood',mode:'single',customer:null,unitType:null,filters:null};
 const latest={recordQuery:query,
  recordAccess:{kind:'customer',companyId,locationIds:[locationId],ids:[customerId]},
  recordSelection:{stage:'record',id:customerId}};
 const result=await executeAskQuestion({...run,text:'What is its address?',input_context:{latest}},context,{
  recordContext:async()=>({companies:[{id:companyId,name:'QA company'}],locations:[]}),
  customerDirectory:{search:async input=>{
   assert.deepEqual(input.ids,[customerId]);
   return [{id:customerId,companyId,name:'Redwood',address:'100 Main Street'}];
  }},
  interpret:async input=>{
   assert.deepEqual(input.previousRecord,query);
   return {intent:'record',...query,query:''};
  },
 });
 assert.equal(result.type,'record_lookup');
 assert.equal(result.report.tables[0].rows[0].address,'100 Main Street');
});

test('a choice from another conversation state cannot be used as the input to a lookup',async()=>{
 const result=await executeAskQuestion({...run,text:'Find customer Redwood',choiceId:`record-choice:${customerId}`},context,{
  customerDirectory:{search:async()=>assert.fail('stale choices must not search')},
  interpret:async()=>assert.fail('stale choices must not reach the provider'),
 });
 assert.equal(result.type,'unavailable');
 assert.equal(result.sources.length,0);
});

test('direct date and related-identity phrases preserve a shop-local period and applicable status',()=>{
 const time={now:new Date('2026-12-08T02:00:00Z'),timezone:'America/Los_Angeles'};
 const open=explicitRecordQuery('List open workorders last week',time);
 assert.equal(open.kind,'workorder');
 assert.equal(open.filters.status,'open');
 assert.deepEqual(open.filters.period,{from:'2026-11-30',to:'2026-12-06'});
 const inspections=explicitRecordQuery('Show inspections for truck G2025',time);
 assert.deepEqual([inspections.kind,inspections.unitType,inspections.filters.unit],['inspection','Truck','G2025']);
 const invoices=explicitRecordQuery('Invoices for customer Acme last month',time);
 assert.deepEqual([invoices.kind,invoices.customer,invoices.filters.period.from],['invoice','Acme','2026-11-01']);
 assert.equal(explicitRecordQuery('List open inspections last week',time),null);
});

test('semantic records reject a status from another family before reading any source',async()=>{
 const result=await executeAskQuestion({...run,text:'Which supplier invoices are open?'},context,{
  interpret:async()=>({intent:'record',kind:'supplier_invoice',query:'',mode:'list',customer:null,unitType:null,
   filters:{status:'open',period:null,unit:null}}),
  supplierInvoices:{search:()=>assert.fail('invalid filter must not read records')},
 });
 assert.equal(result.type,'unavailable');
 assert.match(result.text,/does not support the requested filter/);
});

test('explicit inspection status asks for the record before generic inspection help',async()=>{
 const inspectionId='44444444-4444-4444-8444-444444444444';
 const result=await executeAskQuestion({...run,text:'What is the status of inspection INSP-123?'},context,{
  recordContext:async()=>({companies:[],locations:[]}),
  resolveRecordModuleScope:async()=>({locationIds:[locationId]}),
  inspections:{
   bootstrap:async()=>({companies:[{locations:[{locationId,modules:{inspections:'read'}}]}]}),
   list:async()=>({items:[{id:inspectionId,companyId,locationId,inspectionNumber:'INSP-123',status:'completed'}]}),
  },
  interpret:()=>assert.fail('explicit records must not go to the provider'),
 });
 assert.equal(result.type,'record_lookup');
 assert.equal(result.report.tables[0].rows[0].status,'Completed');
});

test('grouped actual repair costs are routed to report interpretation',async()=>{
 let interpreted=false;
 const result=await executeAskQuestion({...run,text:'What are actual repair costs by truck this year?'},context,{
  interpret:async()=>{
   interpreted=true;
   return {intent:'report',clarification:'Which accounting basis should I use?'};
  },
 });
 assert.equal(interpreted,true);
 assert.equal(result.type,'clarification');
});

test('mechanic help uses effective company role and does not advertise restricted fill actions',async()=>{
 const mechanic={...context,companyRoles:new Map([[companyId,'mechanic']])};
 const result=await executeAskQuestion({...run,text:'How do I record a DEF fill?'},mechanic,{
  interpret:()=>assert.fail('curated help must not go to the provider'),
 });
 assert.equal(result.type,'unavailable');
 assert.match(result.text,/Office or Admin/);
 assert.deepEqual(result.sources,[]);
});

test('pending purchase approval and discrepancy filters use canonical lifecycle values',()=>{
 const pending=explicitRecordQuery('List pending approval purchase orders');
 assert.equal(pending?.filters.status,'awaiting_approval');
 const awaiting=explicitRecordQuery('List purchase orders awaiting approval');
 assert.equal(awaiting?.filters.status,'awaiting_approval');
 const discrepant=explicitRecordQuery('List closed with discrepancy purchase orders');
 assert.equal(discrepant?.filters.status,'closed_with_discrepancy');
});

test('module-denied fill help gives access feedback instead of Stock navigation',async()=>{
 const result=await executeAskQuestion({...run,text:'How do I record a DEF fill?'},context,{
  resolveHelpModuleScope:async(_context,request)=>{
   assert.deepEqual(request,{moduleKey:'workorders',capability:'read'});
   return {locationIds:[]};
  },
  interpret:()=>assert.fail('curated help must not go to the provider'),
 });
 assert.equal(result.type,'unavailable');
 assert.match(result.text,/read access to Workorders/);
 assert.deepEqual(result.sources,[]);
});

test('plain grouped requests are not interpreted as catalog record identities',()=>{
 assert.equal(explicitRecordQuery('Show workorders by week'),null);
 assert.equal(explicitRecordQuery('Show parts by supplier'),null);
});

test('repair entry help checks Parts and Diagnosis access after Workorders editing access',async()=>{
 const office={...context,permissions:new Set(['inventory:cost-read'])};
 const result=await executeAskQuestion({...run,text:'How do I record an outside repair bill?'},office,{
  resolveHelpModuleScope:async()=>({locationIds:[locationId]}),
  authorizeRepairHelp:async scope=>{
   assert.deepEqual(scope,{companyId,locationIds:[locationId]});
   throw Object.assign(new Error('Policy denied'),{statusCode:403});
  },
  interpret:()=>assert.fail('curated help must not go to the provider'),
 });
 assert.equal(result.type,'unavailable');
 assert.match(result.text,/Parts and Diagnosis & Repair/);
 assert.deepEqual(result.sources,[]);
});

test('current inspection status uses the exact record before app help',async()=>{
 const id='44444444-4444-4444-8444-444444444444';
 const result=await executeAskQuestion({...run,text:'What is the current status of inspection INS-123?'},context,{
  recordContext:async()=>({companies:[],locations:[]}),
  resolveRecordModuleScope:async()=>({locationIds:[locationId]}),
  inspections:{
   bootstrap:async()=>({companies:[{locations:[{locationId,modules:{inspections:'read'}}]}]}),
   list:async()=>({items:[{id,companyId,locationId,inspectionNumber:'INS-123',status:'completed'}]}),
  },
  interpret:()=>assert.fail('the exact status query does not need the provider'),
 });
 assert.equal(result.type,'record_lookup');
 assert.equal(result.report.tables[0].rows[0].status,'Completed');
});

for (const prompt of [
 'Show workorders grouped by status',
 'Show workorders from 2026-11-01 to 2026-11-30',
 'Show parts consumed this month',
]) test(`analytical wording reaches report interpretation: ${prompt}`,async()=>{
 const result=await executeAskQuestion({...run,text:prompt},context,{
  interpret:async input=>{
   assert.equal(input.question,prompt);
   return {intent:'report',clarification:'Choose the report scope.'};
  },
 });
 assert.equal(result.text,'Choose the report scope.');
});

test('an open workorder does not capture a grouped status report',async()=>{
 const id='44444444-4444-4444-8444-444444444444';
 const result=await executeAskQuestion({...run,context:{kind:'workorder',id},text:'Show workorder status grouped by shop'},context,{
  readWorkorder:()=>assert.fail('this report must not read the current workorder'),
  interpret:async()=>({intent:'report',clarification:'Which dates?' }),
 });
 assert.equal(result.text,'Which dates?');
});

for (const [text,kind,status] of [
 ['Show workorders created last month','workorder',null],
 ['Show inspections completed last week','inspection','completed'],
 ['List invoices issued during the previous month','invoice',null],
 ['Find service history for truck UNIT-7 since Monday','vehicle_history',null],
 ['Show parts with the highest spend last quarter','part',null],
]) test(`unparsed report modifiers do not become a literal identity: ${text}`,async()=>{
 let interpreted=false;
 const result=await executeAskQuestion({...run,text},context,{
  interpret:async input=>{
   interpreted=true;
   assert.equal(input.question,text);
   if (!['workorder','inspection'].includes(kind)) return {intent:'report',clarification:'Which narrower scope?'};
   return {intent:'record',kind,mode:'list',query:'',customer:null,unitType:null,
    filters:{status,period:{from:'2026-11-01',to:'2026-11-30'},unit:null}};
  },
  recordContext:async()=>({companies:[],locations:[]}),
  resolveRecordModuleScope:async()=>({locationIds:[locationId]}),
  workorders:{
   resolveProductScope:async()=>({companyIds:[companyId],locationIds:[locationId]}),
   queryWorkorders:async input=>{
    assert.deepEqual(input.recordPeriod,{from:'2026-11-01',to:'2026-11-30',timezone:'UTC'});
    return {items:[]};
   },
  },
  inspections:{
   bootstrap:async()=>({companies:[{locations:[{locationId,modules:{inspections:'read'}}]}]}),
   list:async input=>{
    assert.equal(input.status,'completed');
    assert.deepEqual(input.recordPeriod,{from:'2026-11-01',to:'2026-11-30',timezone:'UTC'});
    return {items:[]};
   },
  },
  purchases:{loadLocation:()=>assert.fail('unexpected purchasing read')},
  parts:{findLocation:()=>assert.fail('unexpected catalog read')},
  customerDirectory:{search:()=>assert.fail('unexpected customer read')},
  units:{search:()=>assert.fail('unexpected unit read')},
  invoices:{search:()=>assert.fail('unexpected invoice read')},
 });
 assert.equal(interpreted,true);
 assert.equal(result.type,['workorder','inspection'].includes(kind)?'record_lookup':'clarification');
});

for (const text of ['What are the open workorders?','Where is truck DEMO-101?','Can I see closed inspections?','Can I see purchase orders last month?','What is on order?']) {
 test(`non-instructional question reaches the typed provider: ${text}`,async()=>{
  const result=await executeAskQuestion({...run,text},context,{
   resolveHelpModuleScope:async()=>({locationIds:[locationId]}),
   interpret:async input=>{
    assert.equal(input.question,text);
    return {intent:'report',clarification:'Which scope should I use?'};
   },
  });
  assert.equal(result.text,'Which scope should I use?');
 });
}

test('quoted identity words remain literal when they resemble a report qualifier',async()=>{
 const result=await executeAskQuestion({...run,text:'Find customer "Acme Last Month"'},context,{
  recordContext:async()=>({companies:[],locations:[]}),
  customerDirectory:{search:async ({text})=>{
   assert.equal(text,'Acme Last Month');
   return [{id:customerId,companyId,name:text,address:'101 Main Street'}];
  }},
  interpret:()=>assert.fail('quoted identity should not call the provider'),
 });
 assert.equal(result.type,'record_lookup');
 assert.equal(result.report.tables[0].rows[0].name,'Acme Last Month');
});

test('quoted customer names do not trigger unsupported report guidance',async()=>{
 const result=await executeAskQuestion({...run,text:'Find customer "Low Stock Supply"'},context,{
  recordContext:async()=>({companies:[],locations:[]}),
  customerDirectory:{search:async ({text})=>{
   assert.equal(text,'Low Stock Supply');
   return [{id:customerId,companyId,name:text,address:'101 Main Street'}];
  }},
  interpret:()=>assert.fail('quoted identity should not call the provider'),
 });
 assert.equal(result.type,'record_lookup');
 assert.equal(result.report.tables[0].rows[0].name,'Low Stock Supply');
});

test('explicit permissions-aware workflow instructions still avoid the provider',async()=>{
 const result=await executeAskQuestion({...run,text:'Where can I find an inspection report?'},context,{
  resolveHelpModuleScope:async()=>({locationIds:[locationId]}),
  interpret:()=>assert.fail('explicit workflow instructions should use curated help'),
 });
 assert.equal(result.type,'answer');
 assert.match(result.text,/Open Inspections/);
});


test('operational record kinds retain exact identities, dates and unit relations',()=>{
 const cases=[['List suppliers','supplier'],['Find estimate EST-123','estimate'],['List payments','payment'],
  ['List planned services','service_plan'],['List stock tasks','stock_task'],['List stock receipts','receipt'],
  ['List fill entries','fill'],['Find serialized unit ABC12345','serialized_unit']];
 for(const [question,kind] of cases){
  const query=explicitRecordQuery(question);
  assert.equal(query?.kind,kind,question);
 }
});


test('every declared operational status is accepted only for its record kind',()=>{
 for(const kind of ['supplier','estimate','payment','service_plan','stock_task','receipt','fill','serialized_unit']) {
  for(const status of RECORD_STATUS_BY_KIND[kind]) {
   assert.ok(parseRecordQuery({kind,query:'',mode:'list',customer:null,filters:{status,period:null,unit:null}}),`${kind}: ${status}`);
  }
 }
 assert.equal(parseRecordQuery({kind:'payment',query:'',mode:'list',customer:null,filters:{status:'installed',period:null,unit:null}}),null);
});

test('plain all-record list requests never search for their own type nouns',()=>{
 for(const [text,kind] of [
  ['Show all estimates.','estimate'],['Show all planned services.','service_plan'],
  ['Show all stock receipts.','receipt'],['Show all fill entries.','fill'],
  ['Show all fluid fill records.','fill'],['Show all invoice payment records.','payment'],
 ]) {
  const query=explicitRecordQuery(text);
  assert.equal(query?.kind,kind,text);
  assert.equal(query.query,'',text);
  assert.equal(query.mode,'list',text);
 }
 assert.equal(explicitRecordQuery('Find estimate "All estimates"').query,'All estimates');
 assert.equal(explicitRecordQuery('Find customer "All Fleet"').query,'All Fleet');
});


test('all supported record nouns have deterministic empty-identity list routes',()=>{
 const cases=[['customers','customer'],['vehicles','vehicle'],['workorders','workorder'],['inspections','inspection'],['purchase orders','purchase'],['parts','part'],['invoices','invoice'],['supplier invoices','supplier_invoice'],['service histories','vehicle_history'],['suppliers','supplier'],['estimates','estimate'],['payments','payment'],['planned services','service_plan'],['stock tasks','stock_task'],['stock receipts','receipt'],['fill entries','fill'],['serialized units','serialized_unit']];
 assert.deepEqual(new Set(cases.map(([,kind])=>kind)),new Set(RECORD_KINDS));
 for(const [noun,kind] of cases) for(const prefix of ['Show all','List all','Show me all','Show']) {
  const text=`${prefix} ${noun}.`;
  const query=explicitRecordQuery(text);
  assert.equal(query?.kind,kind,text);
  assert.equal(query.query,'',text);assert.equal(query.mode,'list',text);
 }
});

test('plain purchase requests and the reported typo mean purchase orders created in the local month',()=>{
 const time={now:new Date('2026-12-22T06:00:00Z'),timezone:'America/Los_Angeles'};
 for(const prompt of ['show me the purchase in the thia month','Show me purchases this month','List the purchases in this month','Show me the purchase orders this month']) {
  const result=explicitRecordQuery(prompt,time);
  assert.equal(result?.kind,'purchase',prompt);
  assert.equal(result.mode,'list');
  assert.equal(result.query,'');
  assert.deepEqual(result.filters,{status:null,period:{from:'2026-12-01',to:'2026-12-21'},unit:null});
 }
 for(const prompt of ['Show purchase value this month','Show received purchases this month','Show purchases by supplier this month','Show purchases worth more than $500 this month']) {
  assert.equal(explicitRecordQuery(prompt,time),null,prompt);
 }
});

test('make a report on a record answer retains the authorized lookup instead of classifying a new topic',async()=>{
 const query={kind:'customer',query:'Redwood',mode:'single',customer:null,unitType:null,filters:null};
 const latest={type:'record_lookup',recordQuery:query,recordAccess:{kind:'customer',companyId,locationIds:[locationId],ids:[customerId]},
  recordSelection:{stage:'record',id:customerId}};
 const result=await executeAskQuestion({...run,text:'Make a report on it',input_context:{latest}},context,{
  recordContext:async()=>({companies:[{id:companyId,name:'QA company'}],locations:[]}),
  customerDirectory:{search:async input=>{
   assert.deepEqual(input.ids,[customerId]);
   return [{id:customerId,companyId,name:'Redwood',address:'100 Main Street'}];
  }},
  interpret:()=>assert.fail('an existing record result does not need another interpretation'),
 });
 assert.equal(result.type,'record_lookup');
 assert.deepEqual(result.recordQuery,query);
 assert.equal(result.report.tables[0].rows[0].address,'100 Main Street');
 await assert.rejects(executeAskQuestion({...run,text:'Make a report on it',input_context:{latest}},context,{
  customerDirectory:{search:async()=>[]},
  interpret:()=>assert.fail('revoked record access must not be sent to the provider'),
 }),{statusCode:404});
});

test('purchase list paraphrases keep exact local periods, leaving totals and qualified requests to the planner',()=>{
 const time={now:new Date('2026-12-22T06:00:00Z'),timezone:'America/Los_Angeles'};
 const actions=['Show me our purchases','List all purchases','What did we buy','What did I purchase','What have we purchased','What have I bought','Pull up purchases','Find the purchases','Show purchase orders','Show me purchases'];
 const periods={'today':['2026-12-21','2026-12-21'],'yesterday':['2026-12-20','2026-12-20'],'this month':['2026-12-01','2026-12-21'],'last month':['2026-11-01','2026-11-30'],'this week':['2026-12-21','2026-12-21'],'this year':['2026-01-01','2026-12-21']};
 for(const prefix of actions) for(const [range,[from,to]] of Object.entries(periods)){
   const text=prefix+' '+range+'?';
   const query=explicitRecordQuery(text,time);
   assert.equal(query?.kind,'purchase',text);
   assert.deepEqual(query.filters.period,{from,to},text);
 }
 for(const text of ['show purchases from Smith this month','what did we spend this month','list receipts by day','show purchases this month by supplier'])assert.equal(explicitRecordQuery(text,time),null,text);
});

test('purchase lists keep amount requests on the order path and retain scoped totals',async()=>{
 const text='Show me purchases this month with amounts and the total';
 const time={now:new Date('2026-12-22T06:00:00Z'),timezone:'America/Los_Angeles'};
 const query=explicitRecordQuery(text,time);
 assert.deepEqual(query,explicitRecordQuery('Show me purchases this month',time));
 const purchaseSummary={count:11,byCurrency:[{currency:'USD',total:'55',count:11,unknownCount:0,excludedCount:0}]};
 const answer=await executeAskQuestion({...run,text,timezone:time.timezone},context,{
  now:()=>time.now,recordContext:async()=>({companies:[],locations:[]}),
  purchases:{loadLocation:async()=>({id:locationId,companyId}),search:async input=>{
    assert.deepEqual(input.locationIds,[locationId]);
    return Array.from({length:11},(_,i)=>({id:'po'+i,number:'P'+i,status:'ordered',currency:'USD',total:'5',purchaseSummary}));
  }},
  interpret:()=>assert.fail('plain order list must not turn into a receipt report')
 });
 assert.equal(answer.report.tables[0].rows.length,10);
 assert.deepEqual(answer.report.purchaseSummary,purchaseSummary);
 assert.ok(!answer.report.tables[0].rows[0].purchaseSummary);
});
