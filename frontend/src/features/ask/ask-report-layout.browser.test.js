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
 try{await open(page);const region=page.getByRole('region',{name:'Report',exact:true});await region.getByRole('heading',{name:title,exact:true}).waitFor();assert.equal(await region.locator('.reports-chart:visible').count(),1,'One primary chart, not repeated chart sections');assert.equal(await region.getByRole('grid').count(),0,'Raw rows are closed initially');await region.getByText('Partial data',{exact:true}).waitFor({timeout:1000});assert.ok(await region.getByText('Unknown',{exact:true}).isVisible());assert.equal(await region.getByText(report.notices[0],{exact:true}).isVisible(),false);await region.getByRole('button',{name:'Export report',exact:true}).click();assert.equal(await page.getByRole('menuitem',{name:'Export CSV',exact:true}).getAttribute('href'),'/api/ask/runs/run/export?format=csv');await page.keyboard.press('Escape');
 await region.locator('summary').filter({hasText:'View details'}).press('Enter');assert.equal(await region.getByRole('grid').count(),1);assert.ok(await region.getByRole('grid').getByText('9,792.19',{exact:false}).isVisible());
 await region.locator('summary').filter({hasText:'About this report'}).press('Enter');assert.ok(await region.getByText(report.notices[0],{exact:true}).isVisible());assert.ok(await region.getByText('America/Los_Angeles',{exact:false}).count());
 await region.locator('summary').filter({hasText:'More charts'}).click();assert.equal(await region.locator('.reports-chart:visible').count(),3);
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
 try{await open(page);const visible=page.locator('.ask-report .reports-chart:visible');assert.equal(await visible.count(),1);assert.match(await visible.innerText(),/Selected period/);assert.doesNotMatch(await visible.innerText(),/Old day/);await page.locator('.ask-report summary').filter({hasText:'More charts'}).click();assert.ok(await page.getByRole('button',{name:'Old day 8',exact:true}).isVisible());}finally{report.charts=original;await page.close();}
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
  await page.getByText('More charts',{exact:true}).click();
  assert.equal(await page.locator('.reports-bar:visible').count(),6);
 }finally{report.charts=original;await page.close();}
});
