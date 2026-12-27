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


test('structured pricing reports accept ascending supplier comparisons without trusting identifiers', async()=>{
 const report={type:'report',metrics:['received_unit_cost'],groupBy:['supplier'],entitySearch:[{kind:'part',text:'OIL'}],period:{from:'2026-12-01',to:'2026-12-31'},comparisonPeriod:null,assetType:null,currency:'USD',order:'value_asc',clarification:null};
 const interpret=output=>interpretAsk({question:'Which supplier sold OIL cheapest?'},{env:{OPENAI_API_KEY:'test'},fetchImpl:async()=>new Response(JSON.stringify({output_text:JSON.stringify({intent:output})}))});
 assert.equal((await interpret(report)).order,'value_asc');
 await assert.rejects(interpret({...report,order:'raw_sql'}),{code:'ASK_PROVIDER_INVALID'});
});

test('provider setup errors stay distinct from transient failures without exposing provider details',async()=>{
 const interpret=(status,code)=>interpretAsk({question:'Show purchases'},{env:{OPENAI_API_KEY:'private-test-key'},fetchImpl:async()=>new Response(JSON.stringify({error:{code,message:'private-provider-detail'}}),{status})});
 for(const [status,code] of [[401,'invalid_api_key'],[403,'permission_denied'],[404,'model_not_found'],[400,'invalid_api_key']]) await assert.rejects(interpret(status,code),error=>error.code==='ASK_PROVIDER_CONFIGURATION' && !/private-provider-detail|private-test-key/.test(error.message) && !error.statusCode);
 for(const status of [429,500,503]) await assert.rejects(interpret(status,'server_error'),error=>error.code==='ASK_PROVIDER_UNAVAILABLE');
 let sent;
 const output={intent:{type:'help',topic:'ask_capabilities'}};
 await interpretAsk({question:'What can Ask do?'},{env:{OPENAI_API_KEY:'private-test-key',OPENAI_MODEL:'fallback',REPORTS_OPENAI_MODEL:'qa-configured-model'},fetchImpl:async(_url,request)=>{sent=JSON.parse(request.body);return new Response(JSON.stringify({output_text:JSON.stringify(output)}));}});
 assert.equal(sent.model,'qa-configured-model');
});

test('verified stock and invoice choices cannot acquire model-selected ordering, grouping or limits', async () => {
  for (const [question, attention] of [
    ['Inventory report — show low stock using saved minimums', {metric:'low_stock'}],
    ['Show low stock at or below 4', {metric:'low_stock', threshold:4}],
    ['Overdue invoices in Chino Net 30', {metric:'overdue_invoices', netDays:30}],
  ]) {
    const location = question.includes('Chino') ? 'Chino' : null;
    const ask = output => interpretAsk({question,attention}, {
      env:{OPENAI_API_KEY:'test'}, now:()=>new Date('2026-12-15T03:00:00Z'),
      fetchImpl:async (_url,request) => {
        const schema = JSON.parse(request.body).text.format.schema;
        assert.deepEqual(Object.keys(schema.properties).sort(), ['location','unsupported']);
        return new Response(JSON.stringify({output_text:JSON.stringify(output)}));
      },
    });
    const result = await ask({location,unsupported:false});
    assert.deepEqual(result.metrics,[attention.metric]);
    assert.deepEqual(result.groupBy,[]);
    assert.deepEqual(result.entitySearch,location ? [{kind:'location',text:location}] : []);
    assert.deepEqual(result.period,{from:'2026-12-15',to:'2026-12-15'});
    assert.ok((await ask({location:null,unsupported:true})).clarification);
    await assert.rejects(ask({location,unsupported:false,threshold:9}),{code:'ASK_PROVIDER_INVALID'});
  }
});

test('guided price choices constrain interpretation to a price by part and keep the active period',async()=>{
  const period={from:'2026-12-01',to:'2026-12-31'};
  for(const [prefix,metric] of [['minimum ','received_min_unit_cost'],['maximum ','received_max_unit_cost'],['','received_unit_cost']]){
    const question='Price report — show '+prefix+'received unit cost by part';
    const result=await interpretAsk({question,period},{env:{OPENAI_API_KEY:'test'},fetchImpl:async(_url,request)=>{
      const schema=JSON.parse(request.body).text.format.schema;
      // Reproduce the original misclassification whenever help is selectable.
      const output=schema.properties.intent ? {intent:{type:'help',topic:null}}
        : {entitySearch:[],period:{from:'2026-01-01',to:'2026-12-31'},currency:'EUR',order:null,clarification:'Which report?',comparisonPeriod:null};
      return new Response(JSON.stringify({output_text:JSON.stringify(output)}));
    }});
    assert.equal(result.intent,'report');
    assert.deepEqual(result.metrics,[metric]);
    assert.deepEqual(result.groupBy,['part']);
    assert.deepEqual(result.period,period);
    assert.equal(result.currency,null);
    assert.equal(result.clarification,null);
  }
});

test('guided lowest price retains supplied filters and rejects scope injection',async()=>{
  const question='Price report for December 2026 — show minimum received unit cost by part';
  const selection={entitySearch:[{kind:'supplier',text:'QA'}],period:{from:'2026-12-01',to:'2026-12-31'},currency:'USD',order:null,comparisonPeriod:null,clarification:null};
  const run=output=>interpretAsk({question},{env:{OPENAI_API_KEY:'test'},fetchImpl:async()=>new Response(JSON.stringify({output_text:JSON.stringify(output)}))});
  const result=await run(selection);
  assert.deepEqual(result,{intent:'report',metrics:['received_min_unit_cost'],groupBy:['part'],assetType:null,...selection});
  await assert.rejects(run({...selection,companyId:'other'}),{code:'ASK_PROVIDER_INVALID'});
});

test('the Report category picker also preserves Lowest price, without classifying free-form help as a report',async()=>{
  const period={from:'2026-12-01',to:'2026-12-31'};
  const run=question=>interpretAsk({question,period},{env:{OPENAI_API_KEY:'test'},fetchImpl:async(_url,request)=>{
    const schema=JSON.parse(request.body).text.format.schema;
    const output=schema.properties.intent ? {intent:{type:'help',topic:null}}
      : {entitySearch:[],period,currency:'EUR',order:null,clarification:'Which report?',comparisonPeriod:null};
    return new Response(JSON.stringify({output_text:JSON.stringify(output)}));
  }});
  for(const draft of ['Report','Create a report','Show me a price report']){
    const result=await run(draft+' — show minimum received unit cost by part');
    assert.deepEqual(result.metrics,['received_min_unit_cost']);
    assert.deepEqual(result.groupBy,['part']);
    assert.equal(result.currency,null);
    assert.equal(result.clarification,null);
  }
  assert.equal((await run('How do I see the lowest price report?')).intent,'help');
});

test('guided inventory quantities do not echo the selection as a clarification or ask for currency',async()=>{
  const period={from:'2026-12-01',to:'2026-12-31'};
  for (const [option,metric] of [['current available stock by part','stock_available'],['current stock on hand by part','stock_on_hand']]) {
    const question='Inventory report — show '+option;
    const selection={entitySearch:[],period,currency:null,order:null,clarification:option+'.',comparisonPeriod:null};
    const result=await interpretAsk({question,period},{env:{OPENAI_API_KEY:'test'},fetchImpl:async(_url,request)=>{
      const schema=JSON.parse(request.body).text.format.schema;
      const output=schema.properties.intent ? {intent:{type:'report',metrics:[metric],groupBy:['part'],assetType:null,...selection}} : selection;
      return new Response(JSON.stringify({output_text:JSON.stringify(output)}));
    }});
    assert.equal(result.clarification,null);
    assert.deepEqual(result.metrics,[metric]);
    assert.deepEqual(result.groupBy,['part']);
    assert.equal(result.currency,null);
  }
});

test('Due inspections keeps the selected vehicle report when the provider echoes the picker', async () => {
  const period = {from:'2026-12-01',to:'2026-12-31'};
  const echo = 'Show inspections currently due by vehicle';
  for (const draft of ['Inspection report', 'Inspections', 'Report', 'Show me an inspection report']) {
    const result = await interpretAsk({question:draft+' — show inspections currently due by vehicle',period}, {
      env:{OPENAI_API_KEY:'test'},
      fetchImpl:async (_url,request) => {
        const schema = JSON.parse(request.body).text.format.schema;
        const scope = {entitySearch:[{kind:'vehicle',text:'invented'}], period:{from:'2026-01-01',to:'2026-12-31'}, currency:null, order:null, comparisonPeriod:null, clarification:echo};
        const output = schema.properties.intent
          ? {intent:{type:'report',metrics:['inspection_due_count'],groupBy:['vehicle'],assetType:null,...scope}}
          : scope;
        return new Response(JSON.stringify({output_text:JSON.stringify(output)}));
      },
    });
    assert.equal(result.clarification,null);
    assert.deepEqual(result.metrics,['inspection_due_count']);
    assert.deepEqual(result.groupBy,['vehicle']);
    assert.deepEqual(result.period,period);
    assert.deepEqual(result.entitySearch,[]);
  }
});

test('due inspection selection does not erase an explicit scope or unresolved filter', async () => {
  const period = {from:'2026-12-01',to:'2026-12-31'};
  const intent = {type:'report',metrics:['inspection_due_count'],groupBy:['vehicle'],assetType:'Truck',
    entitySearch:[{kind:'location',text:'North'}],period,currency:null,order:null,comparisonPeriod:null,clarification:'Which North shop?'};
  const result = await interpretAsk({question:'Inspection report for North trucks — show inspections currently due by vehicle',period}, {
    env:{OPENAI_API_KEY:'test'},
    fetchImpl:async () => new Response(JSON.stringify({output_text:JSON.stringify({intent})})),
  });
  assert.equal(result.clarification,intent.clarification);
  assert.equal(result.assetType,'Truck');
  assert.deepEqual(result.entitySearch,intent.entitySearch);
});

test('direct overdue inspection questions by vehicle use the requested month without asking again', async () => {
  const period = {from:'2026-11-01',to:'2026-11-30'};
  for (const [question,expected] of [
    ['Which inspections are overdue by vehicle in December 2026?', {from:'2026-12-01',to:'2026-12-31'}],
    ['Show me overdue inspections by vehicle for February 2024', {from:'2024-02-01',to:'2024-02-29'}],
    ['Which inspections are overdue by vehicle?', period],
  ]) {
    const result = await interpretAsk({question,period}, {
      env:{OPENAI_API_KEY:'test'},
      fetchImpl:async (_url,request) => {
        const schema = JSON.parse(request.body).text.format.schema;
        const scope = {entitySearch:[],period,currency:null,order:null,comparisonPeriod:null,
          clarification:'Closest available is inspections currently due, grouped by vehicle.'};
        const output = schema.properties.intent
          ? {intent:{type:'report',metrics:['inspection_due_count'],groupBy:['vehicle'],assetType:null,...scope}}
          : scope;
        return new Response(JSON.stringify({output_text:JSON.stringify(output)}));
      },
    });
    assert.equal(result.clarification,null);
    assert.deepEqual(result.metrics,['inspection_due_count']);
    assert.deepEqual(result.groupBy,['vehicle']);
    assert.deepEqual(result.period,expected);
  }
});

test('direct overdue inspection questions preserve unresolved shop filters', async () => {
  const period = {from:'2026-12-01',to:'2026-12-31'};
  const intent = {type:'report',metrics:['inspection_due_count'],groupBy:['vehicle'],assetType:null,
    entitySearch:[{kind:'location',text:'North'}],period,currency:null,order:null,comparisonPeriod:null,clarification:'Which North shop?'};
  const result = await interpretAsk({question:'Which inspections are overdue by vehicle in December 2026 at North?',period}, {
    env:{OPENAI_API_KEY:'test'},
    fetchImpl:async () => new Response(JSON.stringify({output_text:JSON.stringify({intent})})),
  });
  assert.deepEqual(result.entitySearch,intent.entitySearch);
  assert.equal(result.clarification,intent.clarification);
});

test('explicit report questions at a named yard keep the requested shop and month on the first call', async () => {
  const period = {from:'2026-11-01',to:'2026-11-30'};
  for (const [question,location,expected,metric='inspection_due_count',dimension='vehicle'] of [
    ['How many workorders were created by status at DEMO — Chino shop in December 2026?', 'DEMO — Chino shop', {from:'2026-12-01',to:'2026-12-31'}, 'workorder_count','status'],
    ['How many work orders were created by status at North Yard for February 2024?', 'North Yard', {from:'2024-02-01',to:'2024-02-29'}, 'workorder_count','status'],
    ['Which inspections are overdue by vehicle at DEMO — Pomona shop in December 2026?', 'DEMO — Pomona shop', {from:'2026-12-01',to:'2026-12-31'}],
    ['Which inspections are overdue by vehicle at Chino shop in December 2026?', 'Chino shop', {from:'2026-12-01',to:'2026-12-31'}],
    ['Show overdue inspections by vehicle at North Yard', 'North Yard', period],
  ]) {
    let calls=0;
    const result = await interpretAsk({question,period}, {
      env:{OPENAI_API_KEY:'test'},
      fetchImpl:async (_url,request) => {
        calls++;
        const schema=JSON.parse(request.body).text.format.schema;
        // Reproduce the help classification when the provider gets to pick the intent.
        const output=schema.properties.intent ? {intent:{type:'help',topic:null}} : {
          entitySearch:[{kind:'location',text:'Other shop'}],period,currency:null,order:null,
          comparisonPeriod:null,clarification:'Which report?'
        };
        return new Response(JSON.stringify({output_text:JSON.stringify(output)}));
      },
    });
    assert.equal(calls,1);
    assert.equal(result.intent,'report');
    assert.equal(result.clarification,null);
    assert.deepEqual(result.metrics,[metric]);
    assert.deepEqual(result.groupBy,[dimension]);
    assert.deepEqual(result.entitySearch,[{kind:'location',text:location}]);
    assert.deepEqual(result.period,expected);
  }
});

test('overdue inspection routing leaves mixed yards and extra filters on the full planner', async () => {
  for (const suffix of ['at this shop', 'at North Yard and South Yard', 'at Chino shop for trucks', 'at Chino shop compared with last year']) {
    const result = await interpretAsk({question:'Which inspections are overdue by vehicle '+suffix+'?',period:{from:'2026-12-01',to:'2026-12-31'}}, {
      env:{OPENAI_API_KEY:'test'},
      fetchImpl:async () => new Response(JSON.stringify({output_text:JSON.stringify({intent:{type:'help',topic:null}})})),
    });
    assert.equal(result.intent,'help',suffix);
  }
});

test('workorder filters and other dates stay on the general planner', async () => {
  for (const question of [
    'How many workorders were created by status at Chino shop and North Yard?',
    'How many work orders were created by status at Chino shop for trucks?',
    'How many workorders were closed by status at Chino shop in December 2026?',
    'How many workorders were created by status at this shop?',
  ]) {
    const result = await interpretAsk({question,period:{from:'2026-12-01',to:'2026-12-31'}}, {
      env:{OPENAI_API_KEY:'test'},
      fetchImpl:async () => new Response(JSON.stringify({output_text:JSON.stringify({intent:{type:'help',topic:null}})})),
    });
    assert.equal(result.intent,'help');
  }
});

const stockQuestion='Show stock on hand by part at Pomona shop.';
const stockPlan={metric:'stock_on_hand',groupBy:['part'],filters:{},locationIds:['old'],period:{from:'2026-12-19',to:'2026-12-19'}};
const stockProvider = (onCall=()=>{}) => ({
  env:{OPENAI_API_KEY:'test'},now:()=>new Date('2026-12-20T12:00:00Z'),
  fetchImpl:async (_url,request)=>{
    onCall();
    const schema=JSON.parse(request.body).text.format.schema;
    const output=schema.properties.intent ? {intent:{type:'help',topic:null}} : {
      entitySearch:[{kind:'location',text:'Other shop'}],period:stockPlan.period,currency:null,
      comparisonPeriod:null,order:null,clarification:'Which topic?'
    };
    return Response.json({output_text:JSON.stringify(output)});
  }
});
for (const [label,context,location] of [
  ['explicit stock by part',{question:stockQuestion},'Pomona shop'],
  ['stock yard follow-up',{question:'What about Chino shop?',previousPlan:stockPlan},'Chino shop'],
  ['stock yard follow-up after invalid provider output',{question:'What about Chino shop?',failedQuestion:stockQuestion},'Chino shop'],
]) test(label+' uses one call and only the newly named yard',async()=>{
  let calls=0;
  const result=await interpretAsk(context,stockProvider(()=>calls++));
  assert.equal(calls,1);
  assert.equal(result.intent,'report');
  assert.deepEqual(result.metrics,['stock_on_hand']);
  assert.deepEqual(result.groupBy,['part']);
  assert.deepEqual(result.entitySearch,[{kind:'location',text:location}]);
  assert.deepEqual(result.period,{from:'2026-12-20',to:'2026-12-20'});
  assert.equal(result.clarification,null);
});

test('explicit current stock remains scoped when generation hits the token limit',async()=>{
  const result=await interpretAsk({question:stockQuestion},{...stockProvider(),fetchImpl:async()=>Response.json({status:'incomplete',incomplete_details:{reason:'max_output_tokens'}})});
  assert.deepEqual(result.metrics,['stock_on_hand']);
  assert.deepEqual(result.entitySearch,[{kind:'location',text:'Pomona shop'}]);
});

const availableQuestion='show current available stock by part at Chino shop';
for (const [question,entities] of [
  [availableQuestion,[{kind:'location',text:'Chino shop'}]],
  ['show current available stock by part',[]],
]) for (const truncated of [false,true]) test(question+' preserves scope with '+(truncated?'token cutoff':'conflicting scope'),async()=>{
  let calls=0;
  const provider=stockProvider(()=>calls++);
  if (truncated) provider.fetchImpl=async()=>{
    calls++;
    return Response.json({status:'incomplete',incomplete_details:{reason:'max_output_tokens'}});
  };
  const result=await interpretAsk({question},provider);
  assert.equal(calls,1);
  assert.deepEqual(result.metrics,['stock_available']);
  assert.deepEqual(result.groupBy,['part']);
  assert.deepEqual(result.entitySearch,entities);
  assert.deepEqual(result.period,{from:'2026-12-20',to:'2026-12-20'});
  assert.equal(result.clarification,null);
});

test('available stock does not suppress provider refusals or server errors',async()=>{
  for (const [response,code] of [
    [Response.json({status:'incomplete',incomplete_details:{reason:'content_filter'}}),'ASK_PROVIDER_INVALID'],
    [Response.json({}, {status:503}),'ASK_PROVIDER_UNAVAILABLE'],
  ]) await assert.rejects(interpretAsk({question:availableQuestion},{...stockProvider(),fetchImpl:async()=>response}),{code});
});

test('stock routing leaves ambiguous, filtered and unrelated requests to the planner',async()=>{
  for (const context of [
    {question:'What about Chino shop?'},
    {question:'What about overdue invoices at Chino shop?',previousPlan:stockPlan},
    {question:'What about brake pads at Chino shop?',failedQuestion:stockQuestion},
    {question:'What about purchases in Chino shop?',previousPlan:stockPlan},
    {question:'What about Chino shop?',previousPlan:{...stockPlan,metric:'stock_available'}},
    {question:'What about Chino shop?',previousPlan:{...stockPlan,groupBy:['yard']}},
    {question:'What about Chino shop?',failedQuestion:'Show purchases for Pomona shop.'},
    {question:availableQuestion+' and Pomona shop'},
    {question:availableQuestion+' in December 2026'},
    {question:availableQuestion+' for filters'},
    {question:'What about Pomona shop?',failedQuestion:availableQuestion},
    {question:'Show stock on hand by part at Pomona shop and Chino shop.'},
    {question:'Show stock on hand by part at Pomona shop for tires.'},
    {question:'Show stock on hand by part at this yard.'},
    {question:'Show stock on hand by part at Pomona shop in December 2026.'},
    {question:stockQuestion,clarificationContext:{originalQuestion:'What was purchased?'}},
  ]) assert.equal((await interpretAsk(context,stockProvider())).intent,'help');
  await assert.rejects(interpretAsk({question:stockQuestion},{...stockProvider(),fetchImpl:async()=>Response.json({}, {status:401})}),{code:'ASK_PROVIDER_CONFIGURATION'});
});

test('invalid generated dates cannot break a current stock report or carry the previous yard',async()=>{
  const result=await interpretAsk({question:'What about Chino shop?',previousPlan:stockPlan},{
    ...stockProvider(),fetchImpl:async()=>Response.json({output_text:JSON.stringify({
      entitySearch:[{kind:'location',text:'Pomona shop'}],period:{from:'today',to:'today'},
      currency:null,order:null,comparisonPeriod:null,clarification:null,
    })}),
  });
  assert.deepEqual(result.period,{from:'2026-12-20',to:'2026-12-20'});
  assert.deepEqual(result.entitySearch,[{kind:'location',text:'Chino shop'}]);
});

test('explicit workorder status counts, calendar purchases and company archive use one scoped AI call', async t => {
  const month={from:'2026-12-01',to:'2026-12-31'};
  const truncated={...month,to:'2026-12-21'};
  for (const [question,metric,dimension,location,expected=month] of [
    ['show inspection count by yard at Chino shop in December 2026','inspection_count','yard','Chino shop'],
    ['show direct received value by day at Chino shop in December 2026','direct_received_value','day','Chino shop'],
    ['show planned services created by vehicle at Chino shop in December 2026','service_plan_count','vehicle','Chino shop'],
    ['Show planned services created by vehicle in December 2026','service_plan_count','vehicle'],
    ['show workorder count by status at Chino shop in December 2026','workorder_count','status','Chino shop'],
    ['Generate a report of workorder count by status in December 2026','workorder_count','status'],
    ['Show work order counts by status for December 2026','workorder_count','status'],
    ['show received purchase value by day at Chino shop in December 2026','received_value','day','Chino shop'],
    ['Show received purchase value by day in February 2024','received_value','day',null,{from:'2024-02-01',to:'2024-02-29'}],
    ['show Odoo service order count by day across all yards in December 2026','odoo_service_order_count','day'],
    ['show Odoo listed part quantity by part for the whole company in December 2026','odoo_listed_part_quantity','part'],
  ]) await t.test(question, async () => {
    let calls=0;
    const result=await interpretAsk({question,period:truncated},{
      env:{OPENAI_API_KEY:'test'},
      fetchImpl:async (_url,request)=>{
        calls++;
        const schema=JSON.parse(request.body).text.format.schema;
        const scope={entitySearch:[],period:truncated,currency:null,order:null,comparisonPeriod:null,clarification:null};
        const output=!schema.properties.intent ? scope : metric.endsWith('received_value')
          ? {intent:{...scope,type:'report',metrics:[metric],groupBy:[dimension],assetType:null}}
          : {intent:{type:'help',topic:null}};
        return new Response(JSON.stringify({output_text:JSON.stringify(output)}));
      },
    });
    assert.equal(calls,1);
    assert.deepEqual(result.period,expected);
    assert.deepEqual(result.metrics,[metric]);
    assert.deepEqual(result.groupBy,[dimension]);
    assert.deepEqual(result.entitySearch,location?[{kind:'location',text:location}]:[]);
    assert.equal(result.clarification,null);
  });
});

test('extra filters, yard attribution and partial months remain on the general planner',async()=>{
  for(const question of [
    'Show received purchase value by day at Chino shop in December 2026 through December 15',
    'Show planned services created by vehicle and month in December 2026',
    'Show workorder count by status at North Yard and East Yard in December 2026',
    'Show Odoo service order count by day at Chino shop in December 2026',
    'Show Odoo listed part quantity by yard across all yards in December 2026',
    'Show received purchase value by day for this month to date',
  ]){
    const result=await interpretAsk({question,period:{from:'2026-12-01',to:'2026-12-21'}},{
      env:{OPENAI_API_KEY:'test'},
      fetchImpl:async()=>new Response(JSON.stringify({output_text:JSON.stringify({intent:{type:'help',topic:null}})})),
    });
    assert.equal(result.intent,'help',question);
  }
});

test('named month unit cost uses full calendar month and explicit currency before any date clarification',async()=>{
 const period={from:'2026-12-01',to:'2026-12-21'};
 for(const [prefix,metric] of [['received','received_unit_cost'],['minimum received','received_min_unit_cost'],['maximum received','received_max_unit_cost']]) {
  for(const [suffix,location] of [
   [' at Chino shop in December 2026 in USD','Chino shop'],
   [' at Chino shop in USD for December 2026?','Chino shop'],
   [' in USD in December 2026',null],
  ]) {
   const question=`Show ${prefix} unit cost by part${suffix}`;
   let calls=0;
   const result=await interpretAsk({question,period},{
    env:{OPENAI_API_KEY:'test'},fetchImpl:async(_url,request)=>{
     calls++;
     const scope={entitySearch:[],period,currency:null,clarification:'Which dates?',comparisonPeriod:null,order:null};
     const schema=JSON.parse(request.body).text.format.schema;
     const output=schema.properties.intent ? {intent:{type:'report',...scope,metrics:[metric],groupBy:['part'],assetType:null}} : scope;
     return new Response(JSON.stringify({output_text:JSON.stringify(output)}));
    },
   });
   assert.deepEqual(result.period,{from:'2026-12-01',to:'2026-12-31'});
   assert.equal(result.clarification,null);
   assert.equal(result.currency,'USD');
   assert.deepEqual(result.metrics,[metric]);
   assert.equal(calls,1);
   assert.deepEqual(result.groupBy,['part']);
   assert.deepEqual(result.entitySearch,location?[{kind:'location',text:location}]:[]);
  }
 }
});

test('unit cost with explicit partial dates and additional filters stays on the full planner',async()=>{
 for(const question of [
  'Show received unit cost by part at Chino shop in USD for December 2026 through December 15',
  'Show received unit cost by part at Chino shop in USD for December 2026 in CAD',
  'Show received unit cost by part at Chino shop in December 2026 through December 15 in USD',
  'Show received unit cost by part at Chino shop in December 2026 for supplier ABC in USD',
 ]) {
  const period={from:'2026-12-01',to:'2026-12-15'};
  const result=await interpretAsk({question,period},{
   env:{OPENAI_API_KEY:'test'},fetchImpl:async(_url,request)=>{
    assert.ok(JSON.parse(request.body).text.format.schema.properties.intent);
    return new Response(JSON.stringify({output_text:JSON.stringify({intent:{type:'report',metrics:['received_unit_cost'],groupBy:['part'],period,currency:'USD',entitySearch:[{kind:'supplier',text:'ABC'}],comparisonPeriod:null,assetType:null,order:null,clarification:null}})}));
   },
  });
  assert.deepEqual(result.period,period);
  assert.deepEqual(result.entitySearch,[{kind:'supplier',text:'ABC'}]);
 }
});

test('transient provider errors retry once with the original archive scope and a fresh timeout', async () => {
  const question='show Odoo service order count by day across all yards in December 2026';
  const period={from:'2026-12-01',to:'2026-12-31'};
  for (const first of [
    () => new Response('temporarily unavailable',{status:503}),
    () => { throw new DOMException('timed out','AbortError'); },
    () => { throw new TypeError('fetch failed',{cause:{code:'ECONNRESET'}}); },
  ]) {
    const calls=[];
    const plan=await interpretAsk({question,period},{env:{OPENAI_API_KEY:'test'},fetchImpl:async (_url,request)=>{
      calls.push(request);
      if (calls.length===1) return first();
      return Response.json({output_text:JSON.stringify({entitySearch:[],period,currency:null,order:null,comparisonPeriod:null,clarification:null})});
    }});
    assert.equal(calls.length,2);
    assert.equal(calls[1].body,calls[0].body);
    assert.notEqual(calls[1].signal,calls[0].signal);
    assert.deepEqual(plan.metrics,['odoo_service_order_count']);
    assert.deepEqual(plan.groupBy,['day']);
    assert.deepEqual(plan.period,period);
    assert.deepEqual(plan.entitySearch,[]);
  }
});

test('provider retries stop after two calls and skip permanent errors, long backoffs and invalid data', async () => {
  for (const [status,headers,code,count] of [
    [502,{},'ASK_PROVIDER_UNAVAILABLE',2],
    [429,{'retry-after':'30'},'ASK_PROVIDER_UNAVAILABLE',1],
    [401,{},'ASK_PROVIDER_CONFIGURATION',1],
    [200,{},'ASK_PROVIDER_INVALID',1],
  ]) {
    let calls=0;
    await assert.rejects(interpretAsk({question:'List purchases'}, {env:{OPENAI_API_KEY:'test'},fetchImpl:async()=>{
      calls++;
      return new Response('invalid',{status,headers});
    }}),{code});
    assert.equal(calls,count);
  }
});

test('year-only reports replace the selected month and preserve authorized shop lookup',async()=>{
  const period={from:'2026-12-01',to:'2026-12-31'};
  const year={from:'2026-01-01',to:'2026-12-31'};
  for(const [question,groupBy,location] of [
    ['Show workorder count by yard and status across all yards in 2026',['yard','status']],
    ['How many workorders were created at New Jersey in 2026?',[],'New Jersey'],
    ['Show work order counts by status for 2026',['status']],
    ['Show workorder counts in 2026 by shop',['yard']],
  ]){
    let supplied;
    const result=await interpretAsk({question,period},{env:{OPENAI_API_KEY:'test'},fetchImpl:async(_,req)=>{
      const body=JSON.parse(req.body);
      supplied=JSON.parse(body.input[1].content).period;
      const scope={period,entitySearch:[],order:null,currency:null,comparisonPeriod:null,clarification:'Which dates?'};
      const output=body.text.format.schema.properties.intent
        ? {intent:{type:'report',metrics:['workorder_count'],groupBy,assetType:null,...scope}} : scope;
      return new Response(JSON.stringify({output_text:JSON.stringify(output)}));
    }});
    assert.deepEqual(supplied,year,question);
    assert.deepEqual(result.period,year);
    assert.deepEqual(result.groupBy,groupBy);
    assert.deepEqual(result.entitySearch,location?[{kind:'location',text:location}]:[]);
    assert.equal(result.clarification,null);
  }
});

test('general analytics honors a single calendar year without widening qualified ranges',async()=>{
  const period={from:'2026-12-01',to:'2026-12-31'};
  const year={from:'2025-01-01',to:'2025-12-31'};
  for(const [suffix,expected] of [['in 2025',year],['for 2025',year],['in December 2026',period],
    ['in 2025 through May',period],['for Q1 in 2025',period],['in 2024 versus orders in 2025',period],
    ['for unit 2025',period],['in 2025-01-15',period],['',period]]){
    const output={metrics:['received_quantity'],groupBy:[],entitySearch:[],period,currency:null,order:null,clarification:null};
    const result=await interpretAsk({question:'How many parts were received '+suffix,period},{
      env:{OPENAI_API_KEY:'test'},fetchImpl:async()=>new Response(JSON.stringify({output_text:JSON.stringify(output)})),
    });
    assert.deepEqual(result.period,expected,suffix);
  }
});

test('half-year requests keep the planner dates under an active month',async()=>{
  for(const [half,from,to] of [['H1','2025-01-01','2025-06-30'],['H2','2025-07-01','2025-12-31']]){
    const output={metrics:['received_quantity'],groupBy:[],entitySearch:[],period:{from,to},currency:null,order:null,clarification:null};
    const result=await interpretAsk({question:'How many parts were received in '+half+' for 2025?',period:{from:'2026-12-01',to:'2026-12-31'}},{
      env:{OPENAI_API_KEY:'test'},fetchImpl:async()=>new Response(JSON.stringify({output_text:JSON.stringify(output)})),
    });
    assert.deepEqual(result.period,output.period);
  }
});

test('AI quantity reviews use month to date in the question timezone, preserving qualified periods',async()=>{
  const month={from:'2026-12-01',to:'2026-12-31'};
  const question='Were materials on any of the Phoenix tickets this month way out of line?';
  const resolve=async(text,now,period)=>{
    const intent={type:'quantity_review',location:'Phoenix',period};
    const result=await interpretAsk({question:text,timezone:'America/Los_Angeles'},{
      env:{OPENAI_API_KEY:'test'},now:()=>new Date(now),
      fetchImpl:async()=>Response.json({output_text:JSON.stringify({intent})}),
    });
    assert.equal(result.intent,'quantity_review');
    return result.period;
  };
  assert.deepEqual(await resolve(question,'2026-12-27T01:00Z',month),{from:'2026-12-01',to:'2026-12-26'});
  assert.deepEqual(await resolve(question,'2027-01-01T02:00Z',{from:'2027-01-01',to:'2027-01-31'}),month);
  assert.deepEqual(await resolve(question,'2027-01-01T09:00Z',month),{from:'2027-01-01',to:'2027-01-01'});
  for (const phrase of ['in December 2026','last month','this month through December 31','this month vs last month','this month from December 1 to December 31']) {
    assert.deepEqual(await resolve(question.replace('this month',phrase),'2026-12-27T01:00Z',month),month,phrase);
  }
});
