import test, {before,after} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {fileURLToPath} from 'node:url';
import {buildSync} from 'esbuild';
import {chromium} from 'playwright';
const title='Known received purchase value by period';
const report={title,scope:{companyName:'QA Company',locations:[{id:'yard',name:'Chino'},{id:'yard2',name:'Pomona'}],period:{from:'2026-11-01',to:'2026-11-30'},comparisonPeriod:{from:'2026-10-01',to:'2026-10-31'},timezone:'America/Los_Angeles'},metrics:[{id:'selected',label:'Known received purchase value · Selected period · 2026-11-01 – 2026-11-30',value:'18116.16',currency:'USD',unknownCount:'5'},{id:'baseline',label:'Known received purchase value · Comparison period · 2026-10-01 – 2026-10-31',value:null,currency:'USD'}],charts:[{id:'single',kind:'bar',title:'One shop',currency:'USD',points:[{key:'x',label:'Chino',value:'8323.97',filter:{locationIds:['yard']}}]},{id:'daily',kind:'bar',title:'Purchases by day',currency:'USD',points:Array.from({length:4},(_,i)=>({key:`day${i}`,label:`Day ${i+1}`,value:String(100+i),grain:'day',filter:{period:{from:`2026-11-0${i+1}`,to:`2026-11-0${i+1}`}}}))},{id:'extra',kind:'bar',title:'Another shop',currency:'USD',points:[{key:'p',label:'Pomona',value:'9792.19',filter:{locationIds:['yard2']}}]}],tables:[{id:'data',title:'Purchase details',columns:[{id:'yard',label:'Yard'},{id:'value',label:'Amount',format:'money'}],rows:[{id:'c',yard:'Chino',value:'8323.97',currency:'USD'},{id:'p',yard:'Pomona',value:'9792.19',currency:'USD'}]}],notices:['Five receipt costs are missing; the total is a known subtotal.','Receipt lines are rounded using the recorded currency precision.'],sources:[{label:'Posted receipts',href:'/receipts'}],asOf:'2026-12-08T21:00:00Z'};
let server,browser,base,kind='report',calls=[];
const {outputFiles}=buildSync({stdin:{contents:`import '../../components/workorders/legacy-mobile-parts-controls.css';import React from 'react';import{createRoot}from'react-dom/client';import{AskWorkspace}from'./AskWorkspace.jsx';createRoot(document.getElementById('root')).render(<AskWorkspace companyId="co" locationIds={['yard']} locations={[{id:'yard',companyId:'co',name:'Chino'}]}/>);`,resolveDir:fileURLToPath(new URL('.',import.meta.url)),loader:'jsx'},bundle:true,write:false,outfile:'/virtual/layout.js',platform:'browser',format:'esm',jsx:'automatic',logLevel:'silent'});
before(async()=>{server=createServer(async(req,res)=>{const url=new URL(req.url,'http://localhost');if(url.pathname.startsWith('/api/ask')){res.setHeader('content-type','application/json');let raw='';for await(const c of req)raw+=c;calls.push({path:url.pathname,body:JSON.parse(raw||'{}')});const result={type:kind,report};let body={};if(url.pathname==='/api/ask/conversations')body={conversations:[{id:'conv',title:'Saved report',companyId:'co'}]};else if(url.pathname==='/api/ask/conversations/conv')body={conversation:{id:'conv',companyId:'co'},messages:[{id:'answer',role:'assistant',text:'Report ready',runId:'run',result}],runs:[{id:'run',conversationId:'conv',status:'complete',result}]};else body={run:{id:'run',conversationId:'conv',status:'complete',result}};res.end(JSON.stringify(body));return;}const asset=outputFiles.find(f=>url.pathname===`/${f.path.split('/').at(-1)}`);res.setHeader('content-type',asset?(url.pathname.endsWith('.css')?'text/css':'text/javascript'):'text/html');res.end(asset?.contents||'<html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/layout.css"></head><body><div id="root"></div><script type="module" src="/layout.js"></script></body></html>');});await new Promise(r=>server.listen(0,'127.0.0.1',r));base=`http://127.0.0.1:${server.address().port}`;browser=await chromium.launch({headless:true});});
after(async()=>{await browser?.close();await new Promise(r=>server.close(r));});
async function open(page){await page.goto(base);if(await page.getByRole('button',{name:'History',exact:true}).count()) await page.getByRole('button',{name:'History',exact:true}).click();await page.getByRole('button',{name:'Saved report',exact:true}).click();await page.getByRole('button',{name:kind==='report'?'View report':'View results',exact:true}).click();}
for(const width of [1440,390,320])test(`report is answer-first with accessible supporting details at ${width}px`,async()=>{
 kind='report';calls=[];const page=await browser.newPage({viewport:{width,height:width<700?844:900},reducedMotion:'reduce'});
 try{await open(page);const region=page.getByRole('region',{name:'Report',exact:true});await region.getByRole('heading',{name:title,exact:true}).waitFor();assert.equal(await region.locator('.reports-chart:visible').count(),3,'All charts are visible');assert.equal(await region.getByRole('grid').count(),1,'Rows open with the report');await region.getByText('Partial data',{exact:true}).waitFor({timeout:1000});assert.ok(await region.getByText('Unknown',{exact:true}).isVisible());assert.equal(await region.getByText(report.notices[0],{exact:true}).isVisible(),true);await region.getByRole('button',{name:/^(Export|Share) report$/}).click();assert.equal(await page.getByRole('menuitem',{name:'Export CSV',exact:true}).getAttribute('href'),'/api/ask/runs/run/export?format=csv');await page.keyboard.press('Escape');
 assert.equal(await region.getByRole('grid').count(),1);assert.ok(await region.getByRole('grid').getByText('9,792.19',{exact:false}).isVisible());
 assert.ok(await region.getByText(report.notices[0],{exact:true}).isVisible());assert.ok(await region.getByText('America/Los_Angeles',{exact:false}).count());
 assert.equal(await region.locator('.reports-chart:visible').count(),3);
 const size=await page.evaluate(()=>({width:innerWidth,page:document.documentElement.scrollWidth}));assert.ok(size.page<=size.width,JSON.stringify(size));
 const exportRows=await region.locator('.ask-report-toolbar>button').evaluateAll(els=>els.map(el=>Math.round(el.getBoundingClientRect().y)));assert.equal(new Set(exportRows).size,1,'Report actions stay on one compact row');
 const targets=await region.locator('summary,.ask-report-toolbar>button').evaluateAll(els=>els.map(el=>el.getBoundingClientRect().height));assert.ok(targets.every(height=>height>=44),JSON.stringify(targets));
 }finally{await page.close();}
});
test('primary chart keeps its original action index after presentation selection',async()=>{kind='report';calls=[];const page=await browser.newPage({viewport:{width:1440,height:900}});try{await open(page);const sent=page.waitForResponse(response=>new URL(response.url()).pathname.endsWith('/messages'));await page.getByText('View exact values',{exact:true}).click();await page.getByRole('button',{name:'Day 3',exact:true}).click();await sent;const action=calls.find(c=>c.path.endsWith('/messages'));assert.equal(action?.body.choiceId,'report:run:1:2');}finally{await page.close();}});
test('record results retain immediate rows without opening report data disclosure',async()=>{kind='record_lookup';const page=await browser.newPage({viewport:{width:390,height:844}});try{await open(page);const region=page.getByRole('region',{name:'Results',exact:true});assert.equal(await region.getByRole('grid').count(),1);assert.equal(await region.locator('summary').filter({hasText:'View details'}).count(),0);assert.ok(await region.getByText(report.notices[0],{exact:true}).isVisible(),'Record coverage and truncation notices remain visible');}finally{kind='report';await page.close();}});

test('a longer comparison series does not replace the selected period primary chart',async()=>{
 const original=report.charts;kind='report';report.charts=[{...original[1],id:'current:daily',title:'Known received purchase value by day · Selected period · 2026-11-01 – 2026-11-30'},{...original[1],id:'baseline:daily',title:'Known received purchase value by day · Comparison period · 2026-10-01 – 2026-10-31',points:Array.from({length:8},(_,i)=>({key:`old${i}`,label:`Old day ${i+1}`,value:'2',filter:{period:{from:'2026-10-01',to:'2026-10-01'}}}))}];
 const page=await browser.newPage({viewport:{width:390,height:844}});
 try{await open(page);const visible=page.locator('.ask-report .reports-chart:visible');assert.equal(await visible.count(),2);assert.match(await visible.first().innerText(),/Selected period/);assert.doesNotMatch(await visible.first().innerText(),/Old day/);assert.ok(await page.getByRole('button',{name:'Old day 8',exact:true}).isVisible());}finally{report.charts=original;await page.close();}
});

test('archive and fill evidence caveats stay visible without structured partial metadata',async()=>{
 const previous={...report};kind='report';
 const cases=[{id:'odoo_service_order_count',definition:{metric:'odoo_service_order_count'},notice:'No successful Odoo history sync is recorded.'},{id:'baseline:fill_events',definition:{metrics:['received_value','fill_events']},notice:'Some fill entries need review after their workorder source changed. They are excluded from these confirmed totals; open Fill history to reconcile them.'}];
 try{for(const entry of cases){report.definition=entry.definition;report.metrics=[{id:entry.id,label:'Recorded count',value:'5',unit:'orders',unknownCount:'0'}];report.charts=[];report.tables=[{id:entry.id,title:'Evidence',columns:[{id:'value',label:'Count'}],rows:[{id:'one',value:'5'}]}];report.notices=[entry.notice];const page=await browser.newPage({viewport:{width:390,height:844}});try{await open(page);const region=page.getByRole('region',{name:'Report',exact:true});assert.ok(await region.getByText(entry.notice,{exact:true}).isVisible(),entry.id);}finally{await page.close();}}}finally{Object.assign(report,previous);delete report.definition;}
});

test('saved Ask daily totals render as columns and keyboard actions keep the source index',async()=>{
 kind='report';calls=[];
 const page=await browser.newPage({viewport:{width:390,height:844}});
 try {
  await open(page);
  const chart=page.locator('.ask-report .reports-chart:visible');
  assert.equal(await chart.locator('.reports-day-bar').count(),4);
  const slider=chart.getByRole('slider');
  await slider.press('Home');
  await slider.press('ArrowRight');
  assert.match(await slider.getAttribute('aria-valuetext'),/Day 2.*101/);
  const sent=page.waitForResponse(response=>new URL(response.url()).pathname.endsWith('/messages'));
  await slider.press('Enter');
  assert.equal(calls.filter(c=>c.path.endsWith('/messages')).length,0);
  await page.getByRole('button',{name:'Ask about this value'}).click();
  await sent;
  assert.equal(calls.find(c=>c.path.endsWith('/messages')).body.choiceId,'report:run:1:1');
 }finally{await page.close();}
});

test('price trends leave unknown values open and category comparisons stay horizontal',async()=>{
 const original=report.charts;
 kind='report';
 report.charts=[{...original[1],id:'received_unit_cost:USD:day:[]',points:original[1].points.map((p,i)=>({...p,value:i===1?null:p.value}))},
  {...original[0],points:Array.from({length:6},(_,i)=>({key:String(i),label:'Shop '+i,value:String(i)}))}];
 const page=await browser.newPage();
 try{
  await open(page);
  const chart=page.locator('.ask-report .reports-chart:visible').first();
  assert.equal(await chart.locator('.reports-line-chart circle').count(),3);
  assert.equal((await chart.locator('path').getAttribute('d')).match(/M/g).length,2);
  assert.equal(await page.locator('.reports-chart:visible').count(),2);
  assert.equal(await page.locator('.reports-bar:visible').count(),6);
 }finally{report.charts=original;await page.close();}
});

for (const width of [1440,390,320]) test(`Ask inspects before sending a report action at ${width}px`,async()=>{
 kind='report';calls=[];
 const page=await browser.newPage({viewport:{width,height:860},hasTouch:width<700,isMobile:width<700,reducedMotion:width===320?'reduce':'no-preference'});
 page.setDefaultTimeout(3000);
 const point=report.charts[1].points[2];
 const original={...point};
 Object.assign(point,{receiptCount:'3',supplierCount:'2'});
 try {
  await open(page);
  const bar=page.locator('.reports-chart:visible .reports-day-bar').nth(2);
  if(width<700) await bar.tap(); else await bar.click();
  assert.equal(calls.filter(c=>c.path.endsWith('/messages')).length,0);
  const tip=page.getByRole('tooltip');
  assert.match(await tip.innerText(),/Day 3[\s\S]*USD 102[\s\S]*3 posted receipts[\s\S]*2 suppliers/);
  const box=await tip.boundingBox();
  assert.ok(box.x>=0 && box.x+box.width<=width);
  await page.getByRole('button',{name:'Next value'}).click();
  assert.match(await tip.innerText(),/Day 4/);
  await page.getByRole('button',{name:'Previous value'}).click();
  const sent=page.waitForResponse(r=>r.url().endsWith('/messages'));
  await page.getByRole('button',{name:'Ask about this value'}).click();
  await sent;
  assert.deepEqual(calls.filter(c=>c.path.endsWith('/messages')).map(c=>c.body.choiceId),['report:run:1:2']);
 } finally {report.charts[1].points[2]=original;await page.close();}
});

for (const width of [1920, 390]) test(`purchase overview fits the opening viewport at ${width}`, async () => {
 const original = {...report};
 const page = await browser.newPage({viewport:{width,height:844}});
 try {
  kind='report';
  report.charts=[report.charts[1]];
  report.metrics=[report.metrics[0]];
  report.purchaseHighlights=[
   {label:'Largest PO',name:'PO-301',currency:'USD',value:'100.00'},
   {label:'Most received',name:'Air filter',value:'6',unit:'ea'},
   {label:'Top supplier',name:'Truck Supply',currency:'USD',value:'100.00'},
   {label:'PO creator',name:'QA Office'},
  ];
  await open(page);
  const plot = await page.locator('.reports-time-chart').boundingBox();
  assert.ok(plot.width<=640 && plot.height<=185, JSON.stringify(plot));
  for(const text of ['PO-301','Air filter','Truck Supply','QA Office','Day 4']) {
   const box=await page.locator('.report-highlights').getByText(text,{exact:true}).boundingBox({timeout:1500});
   assert.ok(box && box.y>=0 && box.y+box.height<=844,JSON.stringify({text,box}));
  }
  assert.ok(await page.getByRole('grid').isVisible());
 } finally {delete report.purchaseHighlights;Object.assign(report,original);await page.close();}
});

test('a broad purchase request asks for focus before sending and preserves the period', async () => {
 const page=await browser.newPage({viewport:{width:390,height:844}});
 page.setDefaultTimeout(2000);
 try {
  kind='report';calls=[];await open(page);
  await page.getByRole('button',{name:'Back to conversation'}).click();
  await page.getByRole('textbox',{name:'Your question'}).fill('Purchase report for last month');
  await page.locator('.ask-composer button[type=submit]').click();
  assert.equal(calls.filter(c=>c.path.endsWith('/messages')).length,0);
  const sent=page.waitForResponse(r=>r.url().endsWith('/messages'));
  await page.getByRole('button',{name:'Quantity by part'}).click();
  await sent;
  assert.match(calls.find(c=>c.path.endsWith('/messages')).body.text,/last month.*received purchase quantity by part/i);
 }finally{await page.close();}
});

for (const width of [1440,390]) test(`invoice overview and tailored question at ${width}px without a chart`, async () => {
 const metric='outstanding_balance';
 const invoiceReport={
  ...report, definition:{metric,groupBy:['customer']},
  scope:{locations:[{name:'QA yard'}],period:report.scope.period},
  title:'Outstanding invoice balance',metrics:[{id:metric,label:'Outstanding balance',value:'415.00',currency:'USD'}],
  charts:[],notices:[],tables:[{id:metric,title:'Balances',columns:[{id:'customer',label:'Customer'},{id:'value',label:'Balance',format:'money'}],
   rows:[{customer:'North Fleet',currency:'USD',value:'300.00'},{customer:'East Fleet',currency:'USD',value:'115.00'}]}]
 };
 const page=await browser.newPage({viewport:{width,height:844},reducedMotion:'reduce'});
 try {
  const result={type:'report',report:invoiceReport};
  await page.route('**/api/ask/conversations/conv', route => route.fulfill({json:{
   conversation:{id:'conv',companyId:'co'},
   messages:[{id:'invoice-answer',role:'assistant',text:'Report ready',runId:'run',result}],
   runs:[{id:'run',conversationId:'conv',status:'complete',result}]
  }}));
  await open(page);
  const region=page.getByRole('region',{name:'Report',exact:true});
  await region.getByRole('heading',{name:invoiceReport.title,exact:true}).waitFor();
  const facts=region.locator('.report-highlights').filter({hasText:'North Fleet'});
  await facts.waitFor();
  assert.match(await facts.innerText(),/USD 300.00/);
  const fit=await facts.boundingBox();
  assert.ok(fit.y>=0 && fit.y+fit.height<=844 && fit.x+fit.width<=width);
  assert.ok(await region.getByRole('grid').isVisible());
  assert.equal(await region.locator('.reports-chart:visible').count(),0);
  await page.getByRole('button',{name:'Back to conversation'}).click();
  await page.getByRole('textbox',{name:'Your question'}).fill('Invoice report for last month');
  await page.locator('.ask-composer button[type=submit]').click();
  assert.match(await page.locator('.ask-focus p').innerText(),/invoice|financial/i);
  const [sent]=await Promise.all([
   page.waitForResponse(r=>r.url().endsWith('/conversations/conv/messages') && r.request().method()==='POST'),
   page.getByRole('button',{name:'Outstanding balance',exact:true}).click()
  ]);
  assert.ok(sent.ok());
  assert.match(sent.request().postDataJSON().text,/last month.*outstanding invoice balance by customer/i);
 }finally{await page.close();}
});

for(const width of [1440,390]) test(`all supported grouped measures expose highlights without disclosure at ${width}px`,async()=>{
 const {reportMeasures}=await import('../reports/report-insights.js');
 const original={...report};
 const page=await browser.newPage({viewport:{width,height:844},reducedMotion:'reduce'});
 page.setDefaultTimeout(3000);
 try {
  kind='report';
  for(const id of Object.keys(reportMeasures)) {
   const axis=/invoice|payment|balance/.test(id)?'customer':/stock|received|consumed|listed/.test(id)?'part':'vehicle';
   const title=id.replaceAll('_',' ');
   const money=/cost|balance|charges|collected|value/.test(id);
   const meta=money?{currency:'USD'}:{unit:'ea'};
   const rows=['A','B'].map((name,i)=>({[axis]:name,value:String(10+i),...meta}));
   Object.assign(report,{definition:{metric:id,groupBy:[axis]},title,scope:{period:original.scope.period,locations:[{name:'Chino'}]},
     metrics:[{id,label:title,value:'21',...meta}],notices:[],charts:[{id,kind:'bar',title:title+' by '+axis,...meta,points:rows.map(row=>({...row,label:row[axis],key:row[axis]}))}],
     tables:[{id,title,columns:[{id:axis,label:axis},{id:'value',label:'Value'}],rows}]});
   await open(page);
   const facts=page.locator('.report-highlights');
   const box=await facts.boundingBox();
   assert.ok(box && box.y>=0 && box.y+box.height<=844 && box.x+box.width<=width+1,id+' '+JSON.stringify(box));
   assert.ok(await facts.locator('strong').isVisible(),id);
   assert.ok(await page.getByRole('grid').isVisible(),id);
  }
 } finally {delete report.definition;Object.assign(report,original);await page.close();}
});

test('grouped prices keep unit rankings and incomplete coverage above all detail rows in a laptop pane', async () => {
 const page=await browser.newPage({viewport:{width:1366,height:768}});
 page.setDefaultTimeout(3000);
 const id='received_unit_cost',title='Weighted recorded unit price';
 const rows=Array.from({length:102},(_,i)=>({part:'Filter '+i,pricePartId:String(i),pricePart:'Filter '+i,unit:i===0?'CAD / ea':'USD / ea',value:i===1?null:String(i)}));
 const result={type:'report',report:{title,definition:{metric:id,groupBy:['part']},scope:{period:report.scope.period},notices:['One receipt has a missing unit price.'],
  metrics:rows.map((r,i)=>({...r,id:id+':'+i,label:title+' · '+r.part})),
  charts:rows.map((r,i)=>({id:id+':'+i,kind:'bar',title:title+' · '+r.part,unit:r.unit,points:[{...r,key:String(i),label:r.part,filter:i===100 ? undefined : {partId:String(i)}}]})),
  tables:[{id,title,columns:[{id:'part',label:'Part'},{id:'value',label:'Price'}],rows}]}};
 try {
  kind='report';calls=[];
  await page.route('**/api/ask/conversations/conv',route=>route.fulfill({json:{conversation:{id:'conv',companyId:'co'},messages:[{id:'prices',role:'assistant',text:'Report ready',runId:'run',result}],runs:[{id:'run',conversationId:'conv',status:'complete',result}]}}));
  await open(page);
  await page.addStyleTag({content:'.ask-workspace{width:1086px;height:572px;margin-top:166px}'});
  await page.locator('.ask-report .reports-chart').first().waitFor();
  assert.equal(await page.locator('.ask-report .reports-chart').count(),2);
  assert.equal(await page.getByRole('grid').getByRole('row').count(),103);
  const pane=await page.locator('.ask-report-pane').boundingBox();
  const blocks=await page.locator('.ask-report-partial,.ask-metrics,.report-highlights,.reports-chart').evaluateAll(els=>els.map(el=>[el.className,el.getBoundingClientRect().bottom]));
  for(const [name,end] of blocks) assert.ok(end<=pane.y+pane.height+1,name+' '+end);
  assert.match(await page.locator('.ask-report-partial').innerText(),/missing unit price/);
  assert.match(await page.locator('.report-highlights').innerText(),/Filter 101/);
  const bar=page.locator('.reports-chart').filter({hasText:'USD / ea'}).locator('.chart-bar-row').first();
  await page.setViewportSize({width:390,height:844});
  await page.setViewportSize({width:1366,height:768});
  await page.locator('.ask-history-rail').waitFor({state:'attached'});
  assert.ok(await page.getByRole('button',{name:'New conversation',exact:true}).isVisible());
  assert.ok(await page.getByRole('navigation',{name:'Conversation history'}).isVisible());
  const unavailable=page.locator('.chart-bar-row').filter({hasText:'Filter 100'});
  await unavailable.press('Enter');
  await page.getByRole('tooltip').waitFor();
  assert.equal(await page.getByRole('button',{name:'Ask about this value'}).count(),0);
  await page.keyboard.press('Escape');
  await bar.focus();await bar.press('Enter');
  assert.equal(await page.getByRole('button',{name:'Ask about this value'}).count(),1);
  const sent=page.waitForRequest(req=>req.url().endsWith('/messages'));
  await page.getByRole('button',{name:'Ask about this value'}).click();
  assert.equal((await sent).postDataJSON().choiceId,'report:run:101:0');
 } finally {await page.close();}
});

test('short phone in embedded Ask can reach a purchase choice and the composer',async()=>{
 const page=await browser.newPage({viewport:{width:375,height:667},hasTouch:true,isMobile:true});
 page.setDefaultTimeout(3000);
 try {
  kind='report';await open(page);
  await page.getByRole('button',{name:'Back to conversation'}).tap();
  await page.addStyleTag({content:'.ask-workspace{height:370px;width:310px;margin-top:215px}'});
  await page.getByRole('textbox',{name:'Your question'}).fill('Purchase report for last month');
  await page.locator('.ask-composer button[type=submit]').tap();
  const choice=page.getByRole('button',{name:'Spend by date',exact:true});
  const bounds=await choice.boundingBox(),area=await page.locator('.ask-focus').boundingBox();
  assert.ok(bounds.y+44<=area.y+area.height,JSON.stringify({bounds,area}));
  const sent=page.waitForRequest(req=>req.url().endsWith('/messages'));
  await choice.tap();
  assert.match((await sent).postDataJSON().text,/last month.*purchase value by day/);
 }finally{await page.close();}
});

test('missing purchase values explain the gap beside the known trend without plotting a zero axis', async()=>{
 const page=await browser.newPage({viewport:{width:1366,height:768}});
 page.setDefaultTimeout(3000);
 const original={...report};
 try{
  kind='report';
  const id='received_value';
  report.definition={metric:id,groupBy:['day']};
  report.scope={period:original.scope.period};
  report.metrics=[{id:id+':USD',label:title,currency:'USD',value:'400'},{id:id+':Unknown',label:title,value:null}];
  report.notices=['Known amounts exclude missing costs.'];
  report.charts=[{...original.charts[1],id:id+':USD:day'}, {id:id+':Unknown:day',title:'By day',kind:'column',points:[{key:'2026-11-09',label:'Nov 9',grain:'day',value:null}]}];
  report.purchaseHighlights=Array.from({length:6},(_,i)=>({label:'Purchased part '+i,name:'Heavy truck filter',unit:'ea',value:'123.00'}));
  await open(page);
  await page.addStyleTag({content:'.ask-workspace{width:1086px;height:572px;margin-top:166px}'});
  await page.locator('.ask-report .reports-chart').first().waitFor();
  assert.equal(await page.locator('.reports-time-chart').count(),1);
  assert.match(await page.locator('.reports-chart').last().innerText(),/Nov 9[\s\S]*Unknown/);
  const pane=await page.locator('.ask-report-pane').boundingBox();
  const box=await page.locator('.ask-overview').boundingBox();
  assert.ok(box.y+box.height<=pane.y+pane.height,JSON.stringify({box,pane}));
 }finally{delete report.definition;delete report.purchaseHighlights;Object.assign(report,original);await page.close();}
});

test('combined repair costs share coverage and keep three named charts visible', async () => {
  const previous = { ...report };
  const measures = [
    ['repair_known_parts_cost', 'Known actual repair parts cost', '125.00'],
    ['repair_known_labor_cost', 'Known actual internal labor cost', null],
    ['repair_known_vendor_cost', 'Known net outside repair cost', null],
  ];
  const rows = Array.from({length: 4}, (_, i) => ({
    id: String(i), vehicle: 'Truck ' + i, jobs: '2', completeJobs: '0',
    currency: 'USD', unknownCount: '2', partsAmount: '125.00', laborAmount: null, vendorAmount: null,
  }));
  Object.assign(report, {
    title: measures.map(([, label]) => label).join(' and '),
    scope: { ...previous.scope, comparisonPeriod: undefined },
    definition: { metrics: measures.map(([id]) => id), groupBy: ['vehicle'] },
    notices: [],
    metrics: measures.map(([id, label, value]) => ({id, label, value: value && '500.00', currency: 'USD'})),
    charts: measures.map(([id, label, value]) => ({
      id: id + ':USD:vehicle:[]', title: label + ' by vehicle', kind: 'bar', currency: 'USD',
      points: rows.map(row => ({key: row.id, label: row.vehicle, value})),
    })),
    tables: measures.map(([id, title, value]) => ({
      id, title, columns: [{id:'vehicle',label:'Vehicle'},{id:'value',label:'Cost'}],
      rows: rows.map(row => ({ ...row, value })),
    })),
  });
  const page = await browser.newPage({viewport:{width:1366,height:768}});
  try {
    await page.addInitScript(() => document.addEventListener('DOMContentLoaded', () => {
      const root = document.getElementById('root');
      root.style.cssText = 'height:565px;max-width:1060px';
    }));
    await open(page);
    const pane = page.locator('.ask-report-pane');
    const charts = pane.locator('.reports-chart');
    for (const width of [1366, 390, 320]) {
      await page.setViewportSize({width,height:width <= 390 ? 844 : 768});
      const facts = await pane.locator('.report-highlights dt').allTextContents();
      for (const label of ['Fully costed jobs', 'Known parts', 'Known labor', 'Known outside repairs']) {
        assert.equal(facts.filter(text => text === label).length, 1, label);
      }
      assert.ok(facts.some(text => text.startsWith('Highest parts cost')));
      const headings = await charts.locator('h3').allTextContents();
      assert.equal(headings.length, 3);
      for (const name of [/parts/i,/labor/i,/outside/i]) assert.ok(headings.some(text => name.test(text)));
      assert.ok(await pane.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
      const sizes = await charts.evaluateAll(nodes => nodes.map(chart => {
        const unit = document.createRange();
        unit.selectNodeContents(chart.querySelector('header > span'));
        const list = chart.querySelector('ol');
        return {
          unitLines: unit.getClientRects().length,
          clipped: list.scrollHeight > list.clientHeight + 1,
        };
      }));
      assert.deepEqual(sizes, Array.from({length: 3}, () => ({unitLines: 1, clipped: false})));
      if (width > 1000) {
        const bottom = await pane.evaluate(el => Math.min(innerHeight, el.getBoundingClientRect().bottom));
        const ends = await charts.evaluateAll(list => list.map(el => el.getBoundingClientRect().bottom));
        assert.ok(ends.every(y => y <= bottom + 1), JSON.stringify({ends, bottom}));
      }
    }
  } finally {
    Object.assign(report, previous);
    if (!previous.definition) delete report.definition;
    await page.close();
  }
});

test('due inspection labels agree with each count in the summary, chart, preview and highlights', async () => {
  kind = 'report';
  const previous = { ...report };
  const id = 'inspection_due_count', unit = 'inspections', label = 'Inspections currently due';
  const points = ['Truck A', 'Truck B', 'Truck C'].map(key => ({ key, label: key, value: '1' }));
  Object.assign(report, {
    title: label,
    metrics: [{ id, label, unit, value: '3' }],
    charts: [{ id, title: 'By vehicle', unit, kind: 'bar', points }],
    tables: [{ id, title: label, columns: [{ id: 'vehicle', label: 'Vehicle' }, { id: 'value', label }],
      rows: points.map(p => ({ id: p.key, vehicle: p.label, unit, value: p.value })) }],
  });
  try {
    for (const width of [1440, 390]) {
      const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: width === 390 });
      try {
        await open(page);
        const region = page.locator('.ask-report');
        const bars = region.locator('.chart-bar-row');
        await bars.first().waitFor({ timeout: 3000 });
        assert.equal(await region.locator('.ask-metrics dd').innerText(), '3 inspections');
        assert.equal(await bars.getByText('1 inspection', { exact: true }).count(), 3);
        assert.equal(await region.locator('.report-highlights strong').first().innerText(), '1 inspection');
        if (width === 390) await bars.first().tap();
        else await bars.first().hover();
        assert.equal(await page.getByRole('tooltip').locator('strong').first().innerText({ timeout: 3000 }), '1 inspection');
      } finally { await page.close(); }
    }
  } finally { Object.assign(report, previous); }
});

test('report count labels use singular nouns only for one counted item', async () => {
  kind = 'report';
  const previous = { ...report };
  const cases = [['plans', 'plan'], ['orders', 'order'], ['workorders', 'workorder'], ['fills', 'fill'], ['jobs', 'job']];
  const metrics = cases.flatMap(([unit]) => ['1','2'].map(value => ({id:unit+value, label:unit, value, unit})));
  metrics.push({id:'volume', label:'Volume', value:'1', unit:'gal'});
  Object.assign(report, {metrics, charts:[], tables:[]});
  const page = await browser.newPage();
  try {
    await open(page);
    const values = page.locator('.ask-metrics dd');
    await values.first().waitFor({timeout:3000});
    assert.deepEqual(await values.allInnerTexts(), [...cases.flatMap(([unit, singular]) => ['1 '+singular,'2 '+unit]), '1 gal']);
  } finally { await page.close(); Object.assign(report, previous); }
});

test('usage dollars show cents on the summary, chart, tooltip, highlight and table', async () => {
  kind = 'report';
  const previous = { ...report };
  const id = 'consumed_known_cost', label = 'Known actual part cost', currency = 'USD';
  const points = ['224.0000000','353.5000000'].map((value,i) => ({key:String(i),label:'Part '+i,value}));
  Object.assign(report, {
    title:label, scope:{...report.scope, currency},
    metrics:[{id:id+':USD',label,currency,value:'577.5000000'}],
    charts:[{id:id+':USD:part',title:'By part',currency,kind:'bar',points}],
    tables:[{id,title:label,columns:[{id:'part',label:'Part'},{id:'value',label,format:'money'}],
      rows:points.map(p => ({id:p.key,part:p.label,value:p.value,unit:currency}))}],
  });
  try {
    for (const width of [1440,390]) {
      const page = await browser.newPage({viewport:{width,height:900},hasTouch:width===390});
      try {
        await open(page);
        const region = page.locator('.ask-report'), bar = region.locator('.chart-bar-row').first();
        await bar.waitFor({timeout:3000});
        assert.equal(await region.locator('.ask-metrics dd').innerText(),'USD 577.50');
        assert.match(await bar.innerText(), /USD 224\.00\b/);
        assert.match(await region.locator('.report-highlights').innerText(), /USD 353\.50\b/);
        assert.match(await region.locator('.ask-table').innerText(), /USD 224\.00\b/);
        assert.doesNotMatch(await region.innerText(), /USD \d+\.\d{3}/);
        if (width===390) await bar.tap();
        else {
          await region.locator('.chart-bar-row').last().hover({timeout:2500});
          assert.equal(await page.getByRole('tooltip').locator('strong').first().innerText(),'USD 353.50');
          await bar.hover({timeout:2500});
        }
        assert.equal(await page.getByRole('tooltip').locator('strong').first().innerText({timeout:3000}),'USD 224.00');
      } finally { await page.close(); }
    }
  } finally { Object.assign(report, previous); }
});
