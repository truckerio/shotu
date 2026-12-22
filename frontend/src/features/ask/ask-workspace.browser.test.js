import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import { chromium } from "playwright";

const { outputFiles } = buildSync({ stdin: { contents: `import React,{useState} from 'react'; import {createRoot} from 'react-dom/client'; import {AskWorkspace} from './AskWorkspace.jsx'; function App(){const [company,setCompany]=useState('co');return <><button onClick={()=>setCompany('other')}>Switch company</button><AskWorkspace variant={location.search==="?panel"?"panel":"workspace"} locations={[{id:'yard',name:'Chino',companyId:company},{id:'yard2',name:'Pomona',companyId:company}]} companyId={company} locationIds={['yard']} period={{from:'2026-12-01',to:'2026-12-07'}} currency="USD" initialFilters={{partId:'part-1',supplierId:'supplier-1'}}/></>};createRoot(document.getElementById('root')).render(<App/>);`, resolveDir: fileURLToPath(new URL('.', import.meta.url)), loader: 'jsx' }, bundle:true, write:false, outfile:'/virtual/ask.js',platform:'browser',format:'esm',jsx:'automatic',logLevel:'silent' });
let server, browser, base, messages = [], run = null, calls = [], conversationData = {id:'conv',title:'Usage',companyId:'co'};
async function openHistory(page) { const button = page.getByRole('button', {name:'History', exact:true}); if (await button.count()) await button.click(); }
const report = {title:'Recorded usage',scope:{companyName:'QA',locations:[{id:'yard',name:'Chino'}],period:{from:'2026-12-01',to:'2026-12-07'},timezone:'UTC'},metrics:[{id:'qty',label:'Quantity',value:'12.50',unit:'gal'}],charts:[{id:'daily',title:'Daily usage',kind:'bar',unit:'gal',points:[{key:'day',label:'December 6',value:'12.50',grain:'day',filter:{from:'2026-12-06',to:'2026-12-06'}}]}],tables:[{id:'rows',title:'Details',columns:[{id:'name',label:'Part'},{id:'quantity',label:'Quantity'}],rows:[{id:'one',name:'DEF',quantity:'12.50',href:'/records/one'}]}],notices:['Recorded data only'],sources:[{label:'Receipt',href:'/records/one'}],asOf:'2026-12-08T00:00:00Z'};
before(async () => { server=createServer(async(req,res)=>{ const url=new URL(req.url,'http://localhost'); if(url.pathname.startsWith('/api/ask')){let raw='';for await(const c of req)raw+=c;const body=JSON.parse(raw||'{}');calls.push({path:url.pathname,method:req.method,body});res.setHeader('content-type','application/json');if(url.pathname==='/api/ask/conversations' && req.method==='GET') return res.end(JSON.stringify({conversations:messages.length?[{id:'conv',title:'Usage',companyId:'co'}]:[]}));if(url.pathname==='/api/ask/conversations' && req.method==='POST') return res.end(JSON.stringify({conversation:{id:'conv',title:'Usage',companyId:'co'}}));if(url.pathname==='/api/ask/conversations/conv' && req.method==='GET') return res.end(JSON.stringify({conversation:conversationData,messages,runs:run?[run]:[]}));if(url.pathname.endsWith('/messages')) { messages.push({id:`m${messages.length}`,role:'user',text:body.text});run={id:'run',conversationId:'conv',status:'working',progress:'Working'};return res.end(JSON.stringify({run})); }if(url.pathname==='/api/ask/runs/run' && req.method==='GET'){run={...run,status:'complete',result:{type:'report',report}};messages.push({id:`m${messages.length}`,role:'assistant',text:'Here is your report.',runId:'run',result:{type:'report',report,choices:[{id:'received',label:'Received'}]}});return res.end(JSON.stringify({run}));} res.statusCode=404;return res.end('{}');}const asset=outputFiles.find(file=>url.pathname===`/${file.path.split('/').at(-1)}`);res.setHeader('content-type',asset?(url.pathname.endsWith('.css')?'text/css':'text/javascript'):'text/html');res.end(asset?.contents||'<html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/ask.css"></head><body><div id="root"></div><script type="module" src="/ask.js"></script></body></html>');});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));base=`http://127.0.0.1:${server.address().port}`;browser=await chromium.launch({headless:true});});
after(async()=>{await browser?.close();await new Promise(resolve=>server?.close(resolve));});
test('conversation persists, renders report and preserves follow-up context on phone',async()=>{messages=[];run=null;calls=[];const page=await browser.newPage({viewport:{width:390,height:844}});try{await page.goto(base);await page.getByLabel('Your question').fill('Show usage');await page.getByRole('button',{name:'Ask',exact:true}).click();await page.getByRole('button',{name:'View report'}).waitFor();assert.deepEqual(calls.find(c=>c.method==='POST'&&c.path.endsWith('/conversations')).body.locationIds,['yard']);assert.deepEqual(calls.find(c=>c.method==='POST'&&c.path.endsWith('/conversations')).body.initialFilters,{partId:'part-1',supplierId:'supplier-1'});assert.equal(calls.find(c=>c.method==='POST'&&c.path.endsWith('/conversations')).body.currency,'USD');await page.getByRole('button',{name:'View report'}).click();await page.getByRole('heading',{name:'Recorded usage'}).waitFor();await page.waitForFunction(()=>document.activeElement?.textContent==='Recorded usage');assert.ok(await page.getByText('12.50 gal',{exact:true}).count() >= 1);assert.equal(await csvHref(page),'/api/ask/runs/run/export?format=csv');await page.getByRole('button',{name:'December 6'}).click();await page.waitForFunction(()=>document.body.textContent.includes('Working'));assert.equal(calls.filter(c=>c.path.endsWith('/messages')).at(-1).body.text,'Show December 6');assert.equal(calls.filter(c=>c.path.endsWith('/messages')).at(-1).body.choiceId,'report:run:0:0');await page.getByRole('button',{name:'View report'}).last().waitFor();await page.getByRole('button',{name:'View report'}).last().click();await page.getByRole('button',{name:'Back to conversation'}).click();await page.waitForFunction(()=>document.activeElement?.textContent==='View report');await page.getByRole('button',{name:'Received'}).click();await page.waitForFunction(()=>document.body.textContent.includes('Working'));assert.equal(calls.filter(c=>c.path.endsWith('/messages')).at(-1).body.choiceId,'received');await page.reload();await openHistory(page);await page.getByRole('button',{name:'Usage'}).click();await page.getByText('Show usage').waitFor();}finally{await page.close();}});
test('opening an older report shows the selected report rather than the newest one',async()=>{messages=[{id:'old',role:'assistant',text:'First report',runId:'old-run',result:{type:'report',report:{...report,title:'First report'}}},{id:'new',role:'assistant',text:'Second report',runId:'new-run',result:{type:'report',report:{...report,title:'Second report'}}}];run={id:'new-run',conversationId:'conv',status:'complete'};const page=await browser.newPage({viewport:{width:390,height:844}});try{await page.goto(base);await openHistory(page);await page.getByRole('button',{name:'Usage'}).click();await page.getByRole('button',{name:'View report'}).first().click();await page.getByRole('heading',{name:'First report',exact:true}).waitFor({timeout:2000});assert.match(await csvHref(page),/old-run/);}finally{await page.close();}});
test('a late pause cannot overwrite a new conversation',async()=>{messages=[{id:'m',role:'user',text:'Earlier question'}];run={id:'run',conversationId:'conv',status:'working'};const page=await browser.newPage();try{await page.route('**/api/ask/runs/run/pause',async route=>{await new Promise(resolve=>setTimeout(resolve,500));await route.fulfill({json:{run:{id:'run',conversationId:'conv',status:'paused'}}});});await page.goto(base);await openHistory(page);await page.getByRole('button',{name:'Usage'}).click();await page.getByRole('button',{name:'Pause'}).click();await page.getByRole('button',{name:'New chat'}).click();await page.waitForTimeout(750);assert.equal(await page.getByText('Paused',{exact:false}).count(),0);assert.equal(await page.getByText('Earlier question').count(),0);}finally{await page.close();}});

test('history scope and row currencies reflect the saved conversation and report',async()=>{conversationData={id:'conv',title:'Usage',companyId:'co',locationIds:['yard'],period:{from:'2025-01-01',to:'2025-01-31'}};messages=[{id:'m',role:'assistant',text:'Financial report',runId:'run',result:{type:'report',plan:{locationIds:['yard'],period:{from:'2025-01-01',to:'2025-01-31'},filters:{}},report:{...report,title:'Financial report',tables:[{id:'money',title:'Amounts',columns:[{id:'name',label:'Name'},{id:'value',label:'Amount',format:'money'}],rows:[{id:'u',name:'US',value:'1234.50',currency:'USD'},{id:'e',name:'Europe',value:'20.00',currency:'EUR'}]}]}}}];run={id:'run',conversationId:'conv',status:'complete'};const page=await browser.newPage();try{await page.goto(base);await openHistory(page);await page.getByRole('button',{name:'Usage'}).click();await page.getByRole('button',{name:'View report'}).click();await page.getByText('2025-01-01 – 2025-01-31').waitFor();await page.locator('.ask-report-pane').getByText('USD 1,234.50',{exact:true}).waitFor();await page.locator('.ask-report-pane').getByText('EUR 20.00',{exact:true}).waitFor();}finally{conversationData={id:'conv',title:'Usage',companyId:'co'};await page.close();}});
test('a failed status poll can be retried without losing the conversation',async()=>{messages=[];run=null;let first=true;const page=await browser.newPage();try{await page.route('**/api/ask/runs/run',async route=>{if(first){first=false;await route.fulfill({status:503,json:{error:{message:'Status unavailable'}}});}else await route.continue();});await page.goto(base);await page.getByLabel('Your question').fill('Show usage');await page.getByRole('button',{name:'Ask',exact:true}).click();await page.getByRole('alert').getByText('Status unavailable').waitFor();await page.getByRole('button',{name:'Try again'}).click();await page.getByRole('button',{name:'View report'}).waitFor();assert.equal(await page.getByText('Show usage').count(),1);}finally{await page.close();}});

test('company switch clears old history while new list is delayed',async()=>{messages=[{id:'m',role:'user',text:'Private question'}];run=null;const page=await browser.newPage();try{await page.route('**/api/ask/conversations?companyId=other',async route=>{await new Promise(resolve=>setTimeout(resolve,1200));await route.fulfill({json:{conversations:[]}})});await page.goto(base);await openHistory(page);await page.getByRole('button',{name:'Usage'}).waitFor();await page.getByLabel('Your question').fill('Private company A draft');await page.getByRole('button',{name:'Switch company'}).click();await page.waitForFunction(()=>!document.querySelector('.ask-history')?.textContent.includes('Usage'));assert.equal(await page.getByLabel('Your question').inputValue(),'');assert.equal(await page.getByRole('button',{name:'Ask',exact:true}).isDisabled(),true);await openHistory(page);assert.equal(await page.getByRole('button',{name:'Usage'}).count(),0);}finally{await page.close();}});

test('report toolbar omits Refresh and exports the saved report',async()=>{messages=[{id:'m',role:'assistant',text:'Report',runId:'run',result:{type:'report',report}}];run={id:'run',conversationId:'conv',status:'complete'};calls=[];const page=await browser.newPage();try{await page.goto(base);await openHistory(page);await page.getByRole('button',{name:'Usage'}).click();await page.getByRole('button',{name:'View report'}).click();assert.equal(await page.getByRole('button',{name:'Refresh',exact:true}).count(),0);assert.equal(await csvHref(page),'/api/ask/runs/run/export?format=csv');assert.equal(calls.filter(c=>c.path.endsWith('/messages')).length,0);}finally{await page.close();}});

test('record results export the saved query and show company-wide scope without report date assumptions',async()=>{
 messages=[{id:'records',role:'assistant',text:'Matching customers',runId:'run',result:{type:'record_lookup',recordQuery:{kind:'customer',query:'QA',mode:'list',customer:null},report:{...report,title:'Matching customers',scope:{companyId:'co',companyName:'QA',locations:[]},metrics:[],charts:[]}}}];run={id:'run',conversationId:'conv',status:'complete'};calls=[];
 const page=await browser.newPage();try{
  await page.goto(base);await openHistory(page);await page.getByRole('button',{name:'Usage'}).click();await page.getByRole('button',{name:'View results'}).click();
  await page.getByRole('button',{name:'View results',exact:true}).waitFor();
  assert.match(await page.getByLabel('Conversation scope').innerText(),/Company-wide/);
  assert.doesNotMatch(await page.getByLabel('Conversation scope').innerText(),/2026-12|USD|Part selected/);
  assert.equal(await page.getByRole('button',{name:'Refresh',exact:true}).count(),0);
  assert.equal(await csvHref(page),'/api/ask/runs/run/export?format=csv');
 }finally{await page.close();}
});

test('record sources open app identities and download protected invoice PDFs with recoverable failures',async()=>{
 const id='11111111-1111-4111-8111-111111111111',co='22222222-2222-4222-8222-222222222222';
 const customer={kind:'customer',id,companyId:co}, invoice={kind:'invoice',id,companyId:co};
 messages=[{id:'records',role:'assistant',text:'Records',runId:'run',result:{type:'record_lookup',report:{...report,title:'Records',metrics:[],charts:[],sources:[],tables:[{id:'customers',title:'Customers',columns:[{id:'name',label:'Customer'}],rows:[{id:'customer',name:'QA customer',target:customer}]},{id:'invoices',title:'Invoices',columns:[{id:'name',label:'Invoice'}],rows:[{id:'invoice',name:'INV-QA',target:invoice}]}]}}}];run={id:'run',conversationId:'conv',status:'complete'};
 const page=await browser.newPage();let requests=0;
 try{
  await page.route('**/api/customer-documents/export',async route=>{
   assert.equal(route.request().method(),'POST');assert.deepEqual(route.request().postDataJSON(),{revisionId:id});requests++;
   await route.fulfill(requests===1?{status:503,json:{error:{message:'PDF temporarily unavailable'}}}:{status:200,contentType:'application/pdf',headers:{'content-disposition':'attachment; filename="QA-invoice.pdf"'},body:'%PDF-1.7\nQA invoice\n'});
  });
  await page.goto(base);await openHistory(page);await page.getByRole('button',{name:'Usage'}).click();await page.getByRole('button',{name:'View results'}).click();
  const href=await page.getByRole('link',{name:'QA customer',exact:true}).getAttribute('href');assert.ok(href.includes(`customerId=${id}`));assert.ok(!href.includes('/api/'));
  await page.getByRole('button',{name:'INV-QA · PDF',exact:true}).click();await page.getByRole('alert').getByText('PDF temporarily unavailable',{exact:true}).waitFor();
  const downloaded=page.waitForEvent('download');await page.getByRole('button',{name:'INV-QA · PDF',exact:true}).click();assert.equal((await downloaded).suggestedFilename(),'QA-invoice.pdf');
  assert.equal(requests,2);assert.equal(await page.getByRole('alert').count(),0);
 }finally{await page.close();}
});
test('rejects a loaded conversation from another company',async()=>{conversationData={id:'conv',title:'Usage',companyId:'other'};messages=[{id:'private',role:'user',text:'Other company private data'}];run=null;const page=await browser.newPage();try{await page.goto(base);await openHistory(page);await page.getByRole('button',{name:'Usage'}).click();await page.getByRole('alert').getByText('This conversation is unavailable for the selected company.').waitFor();assert.equal(await page.getByText('Other company private data').count(),0);}finally{conversationData={id:'conv',title:'Usage',companyId:'co'};await page.close();}});
test('charts without a complete point filter are not actionable',async()=>{const partial={...report,charts:[{...report.charts[0],points:[{key:'x',label:'Unscoped',value:'1'}]}]};messages=[{id:'m',role:'assistant',text:'Report',runId:'run',result:{type:'report',report:partial}}];run={id:'run',conversationId:'conv',status:'complete'};const page=await browser.newPage();try{await page.goto(base);await openHistory(page);await page.getByRole('button',{name:'Usage'}).click();await page.getByRole('button',{name:'View report'}).click();await page.getByText('Unscoped').waitFor();assert.equal(await page.getByRole('button',{name:'Unscoped'}).count(),0);}finally{await page.close();}});

test('conversation scope chips follow the newest validated plan, not the original scope or viewed report',async()=>{conversationData={id:'conv',title:'Usage',companyId:'co',locationIds:['yard'],period:{from:'2026-12-01',to:'2026-12-09'},currency:'USD'};messages=[{id:'old',role:'assistant',text:'Old report',runId:'old-run',result:{type:'report',plan:{locationIds:['yard'],period:{from:'2026-12-01',to:'2026-12-09'},filters:{},currency:'USD'},report:{...report,title:'Old report'}}},{id:'new',role:'assistant',text:'New report',runId:'new-run',result:{type:'report',plan:{locationIds:['yard','yard2'],period:{from:'2026-11-01',to:'2026-11-01'},filters:{partId:'part-1'},currency:'EUR'},report:{...report,title:'New report'}}}];run={id:'new-run',conversationId:'conv',status:'complete'};const page=await browser.newPage();try{await page.goto(base);await openHistory(page);await page.getByRole('button',{name:'Usage'}).click();const scope=page.getByLabel('Conversation scope');await scope.getByText('2026-11-01 – 2026-11-01').waitFor({timeout:2000});assert.match(await scope.innerText(),/Chino, Pomona/);assert.match(await scope.innerText(),/EUR/);await page.getByRole('button',{name:'View report'}).first().click();assert.match(await scope.innerText(),/2026-11-01/);}finally{conversationData={id:'conv',title:'Usage',companyId:'co'};await page.close();}});

test('phone report actions stay readable below a long heading and scope',async()=>{
  const longReport={...report,title:'Known received purchase value and recorded quantity',scope:{...report.scope,companyName:'Maintenance company',locations:[{id:'yard',name:'Maintenance shop'}]}};
  messages=[{id:'phone',role:'assistant',text:'Report',runId:'run',result:{type:'report',report:longReport}}];run={id:'run',conversationId:'conv',status:'complete'};
  const page=await browser.newPage({viewport:{width:389,height:844}});
  try{
    await page.goto(base);await openHistory(page);await page.getByRole('button',{name:'Usage'}).click();await page.getByRole('button',{name:'View report'}).click();
    const geometry=await page.locator('.ask-report > header').evaluate(header=>{
      const title=header.firstElementChild.getBoundingClientRect(), actions=header.querySelector('.ask-report-toolbar').getBoundingClientRect();
      const labels=[...header.querySelectorAll('.ask-report-toolbar button')].map(button=>button.getAttribute('aria-label'));
      const controls=[...header.querySelectorAll('.ask-report-toolbar button')].map(el=>{const r=el.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom};});
      return {titleBottom:title.bottom,actionsTop:actions.top,labels,controls,viewport:innerWidth,scroll:document.documentElement.scrollWidth};
    });
    assert.ok(geometry.actionsTop>=geometry.titleBottom,JSON.stringify(geometry));
    assert.deepEqual(geometry.labels,['Export report']);
    assert.equal(geometry.controls.length,1);
    assert.ok(geometry.controls.every(rect=>rect.bottom-rect.top>=44),JSON.stringify(geometry));
    assert.ok(geometry.controls.every(rect=>rect.left>=0&&rect.right<=geometry.viewport),JSON.stringify(geometry));
    assert.ok(geometry.scroll<=geometry.viewport+1,JSON.stringify(geometry));
  }finally{await page.close();}
});

test('Odoo sources reauthorize the selected run and show read-only service-order evidence on a phone', async () => {
  const cachedTarget = {
    kind: 'odoo_service_order',
    id: '11111111-1111-4111-8111-111111111111',
    companyId: '22222222-2222-4222-8222-222222222222',
    assetId: '33333333-3333-4333-8333-333333333333',
    record: 'SRO-QA',
    status: 'Cached status',
    date: '2025-12-01',
    dateEvidence: 'Recorded date',
    serviceLines: ['Cached private line'],
  };
  const authorizedTarget = {
    ...cachedTarget, status: 'Done', date: '2026-12-03', serviceLines: ['Authorized service line'],
  };
  const source = { label: 'SRO-QA evidence', target: cachedTarget };
  const cachedResult = {
    type: 'record_lookup',
    sources: [{ ...source, label: 'Conversation evidence' }],
    report: {
      ...report, title: 'Odoo service orders', metrics: [], charts: [], sources: [source],
      tables: [{
        id: 'odoo', title: 'Imported history', columns: [{ id: 'record', label: 'Order' }],
        rows: [{ id: cachedTarget.id, record: cachedTarget.record, target: cachedTarget }],
      }],
    },
  };
  messages = [{ id: 'odoo', role: 'assistant', text: 'Service history', runId: 'a01', result: cachedResult }];
  run = { id: 'b02', conversationId: 'conv', status: 'complete' };
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(3000);
  let reads = 0;
  try {
    await page.route('**/api/ask/runs/a01', async route => {
      assert.equal(route.request().method(), 'GET');
      reads++;
      if (reads === 2) return route.fulfill({ status: 403, json: { error: 'Access denied' } });
      const target = reads === 4 ? { ...authorizedTarget, assetId: cachedTarget.companyId } : authorizedTarget;
      const result = reads <= 2
        ? { report: { tables: [{ rows: [{ target }] }] } }
        : reads === 3 ? { report: { sources: [{ target }] } } : { sources: [{ target }] };
      await route.fulfill({ json: { run: { id: 'a01', status: 'complete', result: { type: 'record_lookup', ...result } } } });
    });
    await page.goto(base);
    await openHistory(page);
    await page.getByRole('button', { name: 'Usage' }).click();
    await page.getByRole('button', { name: 'View results' }).click();
    await page.waitForFunction(() => document.activeElement?.textContent === 'Odoo service orders');
    const result = page.getByRole('region', { name: 'Results' });
    const order = result.getByRole('button', { name: 'SRO-QA', exact: true });
    await result.getByRole('row').last().focus();
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction(() => document.activeElement?.textContent === 'SRO-QA');
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Odoo service order' });
    try { await dialog.getByText('Authorized service line', { exact: true }).waitFor(); }
    catch (error) { console.error('Odoo evidence diagnostic', { reads, focus: await page.evaluate(() => document.activeElement?.outerHTML), body: await page.locator('body').innerText() }); throw error; }
    await dialog.getByText('SRO-QA', { exact: true }).waitFor();
    await dialog.getByText('Recorded date', { exact: true }).waitFor();
    await dialog.getByText('2026-12-03', { exact: true }).waitFor();
    await dialog.getByText('Done', { exact: true }).waitFor();
    await dialog.getByText(/installation and consumption are unverified/i).waitFor();
    assert.equal(await dialog.getByText('Cached private line').count(), 0);
    assert.equal(await dialog.getByRole('link').count(), 0);
    const bounds = await dialog.boundingBox();
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 390 && bounds.height <= 844);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    await page.waitForFunction(() => document.activeElement?.textContent === 'SRO-QA', undefined, { timeout: 2000 });

    await order.click();
    await dialog.getByRole('alert').getByText('This service order is unavailable.').waitFor();
    assert.equal(await dialog.getByText('Authorized service line').count(), 0);
    assert.equal(await dialog.getByText('Cached private line').count(), 0);
    await dialog.getByRole('button', { name: 'Close details' }).click();
    await dialog.waitFor({ state: 'hidden' });
    await result.getByText('Sources (1)', { exact: true }).click();
    await result.getByRole('button', { name: 'SRO-QA evidence' }).click();
    await dialog.getByText('Authorized service line', { exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: 'Back to conversation' }).click();
    const conversation = page.getByRole('region', { name: 'Ask conversation' });
    await conversation.getByText('Sources (1)', { exact: true }).click();
    await conversation.getByRole('button', { name: 'Conversation evidence' }).click();
    await dialog.getByRole('alert').getByText('This service order is unavailable.').waitFor();
    assert.equal(await dialog.getByText('Authorized service line').count(), 0);

    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    await conversation.getByRole('button', { name: 'Conversation evidence' }).click();
    await dialog.getByText('Authorized service line', { exact: true }).waitFor();
    assert.equal(reads, 5);
  } finally {
    await page.close();
  }
});

test('report scope shows the applied comparison dates, vehicle type and part family label', async () => {
  const scoped = {
    ...report, scope: {
      ...report.scope, comparisonPeriod: { from: '2026-11-01', to: '2026-11-07' },
      assetType: 'Truck', family: 'Diesel exhaust fluid',
    },
  };
  messages = [{ id: 'scope', role: 'assistant', runId: 'a01', result: { type: 'report', report: scoped } }];
  run = { id: 'a01', conversationId: 'conv', status: 'complete' };
  const page = await browser.newPage();
  try {
    await page.goto(base);
    await openHistory(page);
    await page.getByRole('button', { name: 'Usage' }).click();await page.getByRole('button',{name:'View report'}).click();
    const reportScope = page.getByLabel('Report filters');
    await reportScope.getByText('Comparison 2026-11-01 – 2026-11-07').waitFor({ timeout: 2000 });
    assert.match(await reportScope.innerText(), /Vehicle type · Truck/);
    assert.match(await reportScope.innerText(), /Part family · Diesel exhaust fluid/);
  } finally {
    await page.close();
  }
});

test('record source links navigate from the results table on the first click',async()=>{
 const id='11111111-1111-4111-8111-111111111111',co='22222222-2222-4222-8222-222222222222',yard='33333333-3333-4333-8333-333333333333';
 messages=[{id:'linked',role:'assistant',text:'Part result',runId:'run',result:{type:'record_lookup',report:{...report,title:'Parts',metrics:[],charts:[],sources:[],tables:[{id:'parts',title:'Parts',columns:[{id:'name',label:'Part'}],rows:[{id, name:'QA SOURCE PART',target:{kind:'part',id,companyId:co,locationId:yard}}]}]}}}];run={id:'run',conversationId:'conv',status:'complete'};
 const page=await browser.newPage({viewport:{width:390,height:844}});
 try{
  await page.goto(base);await openHistory(page);await page.getByRole('button',{name:'Usage'}).click();await page.getByRole('button',{name:'View results'}).click();
  await page.locator('.ask-report-pane').getByRole('link',{name:'QA SOURCE PART',exact:true}).click();
  await page.waitForURL(url=>url.searchParams.get('partId')===id,{timeout:2000});
  assert.equal(new URL(page.url()).searchParams.get('inventorySection'),'stock');
 }finally{await page.close();}
});

test('desktop chat uses a persistent history rail and fills its available height', async () => {
  messages=[{id:'m',role:'user',text:'Saved question'}]; run=null;
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  try {
    await page.goto(base);
    await page.addStyleTag({content:'#root { height: 800px; display: flex; flex-direction: column } .ask-workspace { flex: 1; min-height: 0 }'});
    const history=page.getByRole('navigation',{name:'Conversation history'});
    await history.waitFor({timeout:2000});
    const geometry=await page.evaluate(()=>{const box=s=>document.querySelector(s).getBoundingClientRect().toJSON();return {history:box('.ask-history'),conversation:box('.ask-conversation'),workspace:box('.ask-workspace'),composer:box('.ask-composer')}});
    assert.ok(geometry.history.right <= geometry.conversation.left + 1,JSON.stringify(geometry));
    assert.ok(geometry.composer.bottom >= geometry.workspace.bottom - 20,JSON.stringify(geometry));
  } finally { await page.close(); }
});

test('compact history dialog returns focus and chat fits the viewport', async () => {
  messages=[{id:'m',role:'user',text:'Saved question'}]; run=null;
  for (const width of [768,390,320]) {
    const page=await browser.newPage({viewport:{width,height:844}});
    try {
      await page.goto(base);
      await page.addStyleTag({content:'#root { height: 800px; display: flex; flex-direction: column } .ask-workspace { flex: 1; min-height: 0 }'});
      const trigger=page.getByRole('button',{name:'History',exact:true});
      await trigger.click();
      const dialog=page.getByRole('dialog',{name:'Conversation history'});
      await dialog.getByRole('button',{name:'Usage'}).waitFor();
      await page.keyboard.press('Escape');
      await dialog.waitFor({state:'hidden'});
      await page.waitForFunction(() => document.activeElement?.textContent === 'History');
      assert.equal(await trigger.evaluate(el=>document.activeElement===el),true);
      await trigger.click();
      await dialog.getByRole('button',{name:'Usage'}).click();
      await page.getByText('Saved question').waitFor();
      await page.waitForFunction(() => document.activeElement === document.querySelector('.ask-composer textarea'));
      const bounds=await page.getByLabel('Your question').boundingBox();
      assert.ok(bounds.x>=0 && bounds.x+bounds.width<=width && bounds.y+bounds.height<=844,JSON.stringify({width,bounds}));
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    } finally { await page.close(); }
  }
});


test('desktop report can close and reopen without losing its conversation', async () => {
  messages=[{id:'m',role:'assistant',text:'Report',runId:'run',result:{type:'report',report}}];run={id:'run',conversationId:'conv',status:'complete'};
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  try {
    await page.goto(base); await page.getByRole('button',{name:'Usage'}).click();await page.getByRole('button',{name:'View report'}).click();
    await page.getByRole('heading',{name:'Recorded usage'}).waitFor();
    await page.getByRole('button',{name:'Back to conversation'}).click();
    assert.equal(await page.getByRole('heading',{name:'Recorded usage'}).count(),0);
    await page.getByRole('button',{name:'View report'}).click();
    await page.getByRole('heading',{name:'Recorded usage'}).waitFor();
  } finally {await page.close();}
});

test('Enter sends, Shift+Enter adds a newline, and composing Enter does not send', async () => {
  messages=[]; run=null; calls=[];
  const page=await browser.newPage({viewport:{width:390,height:844}});
  try {
    await page.goto(base);
    const input=page.getByLabel('Your question');
    await input.fill('First line');
    await input.press('Shift+Enter');
    await input.type('Second line');
    assert.equal(await input.inputValue(),'First line\nSecond line');
    await input.evaluate(element => element.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true,isComposing:true})));
    await page.waitForTimeout(150);
    assert.equal(calls.filter(call=>call.method==='POST').length,0);
    assert.equal(await input.inputValue(),'First line\nSecond line');
    await input.press('Enter');
    await page.waitForFunction(() => document.body.textContent.includes('Working'));
    const sent=calls.filter(call=>call.path.endsWith('/messages') && call.method==='POST');
    assert.equal(sent.length,1);
    assert.equal(sent[0].body.text,'First line\nSecond line');
  } finally {await page.close();}
});

test('an arriving answer does not scroll away from older messages being read', async () => {
  messages=Array.from({length:30},(_,i)=>({id:`older-${i}`,role:i%2?'assistant':'user',text:`Older message ${i} ${'long text '.repeat(12)}`}));
  run={id:'run',conversationId:'conv',status:'working',progress:'Working'};
  const page=await browser.newPage({viewport:{width:390,height:844}});
  let releasePoll, startedPoll;
  const pollStarted=new Promise(resolve=>{startedPoll=resolve;});
  const gate=new Promise(resolve=>{releasePoll=resolve;});
  try {
    await page.route('**/api/ask/runs/run',async route=>{
      startedPoll(); await gate;
      messages.push({id:'arriving',role:'assistant',text:'New answer arrived'});
      run={id:'run',conversationId:'conv',status:'complete'};
      await route.fulfill({json:{run}});
    });
    await page.goto(base);
    await page.addStyleTag({content:'#root {height:800px;display:flex;flex-direction:column} .ask-workspace {flex:1;min-height:0}'});
    await openHistory(page);
    await page.getByRole('button',{name:'Usage'}).click();
    await page.getByText('Older message 0', {exact:false}).waitFor();
    await pollStarted;
    const before=await page.locator('.ask-messages').evaluate(element=>{element.scrollTop=35;return {top:element.scrollTop,remaining:element.scrollHeight-element.clientHeight-element.scrollTop};});
    assert.ok(before.remaining>80,JSON.stringify(before));
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
    releasePoll();
    await page.getByText('New answer arrived').waitFor({state:'attached'});
    const after=await page.locator('.ask-messages').evaluate(element=>element.scrollTop);
    assert.ok(Math.abs(after-before.top)<=1,JSON.stringify({before,after}));
  } finally {releasePoll();await page.close();}
});

for (const width of [1440,390]) test('history keeps compact rows with its new action above the scroll at '+width+'px', async () => {
  messages=[]; run=null;
  const page=await browser.newPage({viewport:{width,height:844}});
  const title='How do I review purchases and repair costs for all of our trucks across every shop this month?';
  try {
    await page.route('**/api/ask/conversations?companyId=co',route=>route.fulfill({json:{conversations:Array.from({length:50},(_,i)=>({id:'history-'+i,title:title+' '+i,companyId:'co'}))}}));
    await page.goto(base);
    await page.addStyleTag({content:'#root {height:800px;display:flex;flex-direction:column} .ask-workspace {flex:1;min-height:0}'});
    await openHistory(page);
    const host=width>1100?page.locator('.ask-history-rail'):page.getByRole('dialog',{name:'Conversation history'});
    const list=host.getByRole('navigation',{name:'Conversation history'});
    const first=list.getByRole('button',{name:title+' 0',exact:true});
    await first.waitFor();
    const row=await first.evaluate(element=>{const style=getComputedStyle(element);return {whiteSpace:style.whiteSpace,overflow:style.textOverflow,fontSize:parseFloat(style.fontSize),height:element.getBoundingClientRect().height};});
    assert.equal(row.whiteSpace,'nowrap');
    assert.equal(row.overflow,'ellipsis');
    assert.ok(row.fontSize<=14 && row.height>=(width>1100?34:44) && row.height<=(width>1100?36:48),JSON.stringify(row));
    assert.equal(await first.getAttribute('title'),title+' 0');
    const action=host.getByRole('button',{name:'New chat',exact:true});
    const before=await action.boundingBox();
    const scrolled=await list.evaluate(element=>{element.scrollTop=element.scrollHeight;return {top:element.scrollTop,visible:element.clientHeight,total:element.scrollHeight};});
    assert.ok(scrolled.top>0,JSON.stringify(scrolled));
    const after=await action.boundingBox();
    assert.ok(Math.abs(before.y-after.y)<=1 && after.y+after.height<=844,JSON.stringify({before,after}));
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  } finally {await page.close();}
});

for (const width of [1440,390]) test('untitled saved chats cannot look like the new-conversation action at '+width+'px', async () => {
  messages=[{id:'saved',role:'user',text:'Saved untitled question'}]; run=null; calls=[];
  const page=await browser.newPage({viewport:{width,height:844}});
  try {
    await page.route('**/api/ask/conversations?companyId=co',route=>route.fulfill({json:{conversations:[{id:'conv',title:'New conversation',companyId:'co'}]}}));
    await page.goto(base);
    await openHistory(page);
    const host=width>1100?page.locator('.ask-history-rail'):page.getByRole('dialog',{name:'Conversation history'});
    const list=host.getByRole('navigation',{name:'Conversation history'});
    await list.getByRole('button',{name:'Untitled chat',exact:true}).waitFor({timeout:2000});
    assert.equal(await list.getByRole('button',{name:'New chat',exact:true}).count(),0);
    assert.equal(await host.getByRole('button',{name:'New chat',exact:true}).count(),1);
    await list.getByRole('button',{name:'Untitled chat',exact:true}).click();
    await page.getByText('Saved untitled question',{exact:true}).waitFor();
    assert.ok(calls.some(call=>call.path==='/api/ask/conversations/conv' && call.method==='GET'));
    if(width>1100) await page.locator('.ask-history-rail > button').click();
    else await page.getByRole('region',{name:'Ask conversation'}).getByRole('button',{name:'New conversation',exact:true}).click();
    await page.getByRole('heading',{name:'What would you like to know?',exact:true}).waitFor();
    assert.equal(await page.getByText('Saved untitled question',{exact:true}).count(),0);
    assert.equal(calls.filter(call=>call.method==='POST').length,0);
  } finally {await page.close();}
});

for (const width of [1440,390]) test('overflowing history titles loop left seamlessly on hover and reset at '+width+'px', async () => {
  messages=[]; run=null;
  const page=await browser.newPage({viewport:{width,height:844}});
  const title='Show every purchase, repair and service cost for all trucks and trailers across every shop for the entire year';
  try {
    await page.route('**/api/ask/conversations?companyId=co',route=>route.fulfill({json:{conversations:[{id:'long',title,companyId:'co'},{id:'short',title:'Purchases',companyId:'co'}]}}));
    await page.goto(base); await openHistory(page);
    const row=page.getByRole('navigation',{name:'Conversation history'}).getByRole('button',{name:title,exact:true});
    await row.hover();
    await page.waitForFunction(()=>document.querySelector('.ask-history-title-text')?.getAnimations({subtree:true}).length>0,{},{timeout:1500});
    const motion=await row.evaluate(element=>{
      const text=element.querySelector('.ask-history-title-text');
      const animation=text.getAnimations()[0]; animation.pause();
      const {duration,delay}=animation.effect.getTiming();
      const x=()=>new DOMMatrix(getComputedStyle(text).transform).m41;
      const samples = [0,.25,.5,.75,.9999,1,1.75,2.75].map(t => {
        animation.currentTime=delay+duration*t;
        return x();
      });
      return {samples,duration,delay,step:text.getBoundingClientRect().width,copy:getComputedStyle(text,'::after').content};
    });
    const {samples,step,duration,delay,copy}=motion;
    assert.equal(copy,JSON.stringify(title));
    assert.equal(delay,0);
    assert.ok(step*1000/duration>=70 && step*1000/duration<=90);
    for (const [i,fraction] of [0,.25,.5,.75,1,0,.75,.75].entries())
      assert.ok(Math.abs(samples[i]+step*fraction)<1,JSON.stringify(motion));
    await page.getByRole('navigation',{name:'Conversation history'}).getByRole('button',{name:'Purchases',exact:true}).hover();
    assert.equal(await row.evaluate(el=>el.getAnimations({subtree:true}).length),0);
    assert.equal(await page.getByRole('button',{name:'Purchases',exact:true}).evaluate(el=>el.getAnimations({subtree:true}).length),0);
    await row.focus();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Shift+Tab");
    await page.waitForFunction(()=>document.activeElement?.getAnimations({subtree:true}).length>0);
    await page.emulateMedia({reducedMotion:'reduce'});
    assert.equal(await row.evaluate(el=>el.getAnimations({subtree:true}).length),0);
    assert.equal(await row.locator('.ask-history-title-text').evaluate(el=>getComputedStyle(el).display),'inline');
    assert.equal(await row.getAttribute('title'),title);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  } finally {await page.close();}
});

async function csvHref(page) {
  await page.getByRole('button',{name:/^(Export|Share) report$/}).click();
  const href=await page.getByRole('menuitem',{name:'Export CSV',exact:true}).getAttribute('href');
  await page.keyboard.press('Escape');return href;
}

for (const width of [1440,1280,1024,390,320]) test('chat pins and independent disclosures at '+width+'px', async () => {
  messages=[]; run=null; calls=[];
  const page=await browser.newPage({viewport:{width,height:844},hasTouch:width<=1024});
  page.setDefaultTimeout(2500);
  let ownerId='user-a', pinnedAt=null, fail=true;
  const title='QA repair costs for the entire truck fleet across all locations and all recorded dates';
  const thread=()=>({id:'conv',title,companyId:'co',pinnedAt,updatedAt:'2026-12-20'});
  try {
    await page.route('**/api/ask/conversations?companyId=co',r=>r.fulfill({json:{ownerId,conversations:[thread(),{id:'two',title:'Second',companyId:'co',updatedAt:'2026-12-19'}]}}));
    await page.route('**/api/ask/conversations/conv/pin',r=>{
      if(fail) return r.fulfill({status:503,json:{message:'Pin failed'}});
      pinnedAt=r.request().postDataJSON().pinned?'2026-12-21':null;
      return r.fulfill({json:{conversation:thread()}});
    });
    await page.goto(base);
    await page.getByLabel('Your question').fill('Keep this draft');
    await openHistory(page);
    const nav=page.getByRole('navigation',{name:'Conversation history'});
    const toggle=name=>nav.getByRole('button',{name,exact:true});
    const row=toggle(title);
    await row.waitFor();
    if(width>1100){
      const rail=await page.locator('.ask-history-rail').boundingBox();
      assert.ok(rail.width>=260 && rail.width<=280);
      assert.ok((await row.locator('.ask-history-title').boundingBox()).width>=208);
    } else {
      assert.ok((await row.boundingBox()).height>=44);
      assert.ok((await row.locator('.ask-history-title').boundingBox()).height<=41);
      assert.equal(await row.evaluate(el=>el.getAnimations({subtree:true}).length),0);
    }
    await toggle('Pin chat').first().click();
    await nav.getByRole('alert').waitFor();
    assert.equal(await toggle('Unpin chat').count(),0);
    fail=false;
    await toggle('Pin chat').first().click();
    await toggle('Unpin chat').waitFor();
    assert.equal(await row.count(),1);
    assert.equal(calls.filter(c=>c.path.endsWith('/conv')).length,0);
    assert.equal(await page.getByLabel('Your question').inputValue(),'Keep this draft');
    await toggle('Recents').click();
    assert.equal(await toggle('Second').count(),0);
    assert.equal(await row.count(),1);
    await toggle('Pinned').click();
    await page.reload(); await openHistory(page);
    await toggle('Pinned').waitFor();
    for(const name of ['Pinned','Recents']) assert.equal(await toggle(name).getAttribute('aria-expanded'),'false');
    await toggle('Pinned').click();
    await toggle('Unpin chat').click();
    await toggle('Unpin chat').waitFor({state:'detached'});
    if(await toggle('Recents').getAttribute('aria-expanded')==='false') await toggle('Recents').click();
    await row.waitFor();
    assert.deepEqual(await nav.locator('.ask-history-title').allTextContents(),[title,'Second']);
    await toggle('Recents').click();
    ownerId='user-b';
    await page.reload(); await openHistory(page);
    await row.waitFor();
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  } finally { await page.close(); }
});

test('late initial history cannot remove a newly submitted chat from Recents', async () => {
  messages=[]; run=null; calls=[];
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  page.setDefaultTimeout(4000);
  let release, requests=0;
  const delayed=new Promise(resolve=>{release=resolve;});
  try {
    await page.route('**/api/ask/conversations?companyId=co',async route=>{
      const initial=++requests===1;
      if(initial) await delayed;
      await route.fulfill({json:{ownerId:'qa',conversations:initial?[]:[conversationData]}});
    });
    await page.goto(base);
    await page.getByText('Loading conversations…').waitFor();
    await page.getByLabel('Your question').fill('Show usage');
    await page.getByRole('button',{name:'Ask',exact:true}).click();
    await page.getByRole('button',{name:'View report',exact:true}).waitFor();
    const row=page.getByRole('button',{name:'Usage',exact:true});
    await row.waitFor();
    const received=page.waitForResponse(r=>r.url().includes('/conversations?companyId=co'));
    release();
    await (await received).finished();
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    assert.equal(await row.count(),1);
  } finally { release(); await page.close(); }
});
test('pause reconciles a race with completion and never resends the question',async()=>{
  messages=[{id:'m',role:'user',text:'Earlier question'}];
  run={id:'run',conversationId:'conv',status:'working'};
  const page=await browser.newPage();
  try {
    await page.route('**/api/ask/runs/run/pause',route=>{
      run={...run,status:'complete'};
      messages.push({id:'a',role:'assistant',text:'Already finished',runId:'run'});
      return route.fulfill({status:409,json:{code:'ASK_RUN_STATE',error:'This run cannot be changed now.'}});
    });
    await page.goto(base);
    await openHistory(page);
    await page.getByRole('button',{name:'Usage'}).click();
    await page.getByRole('button',{name:'Pause',exact:true}).click();
    await page.getByText('Already finished').waitFor({timeout:3000});
    assert.equal(await page.getByRole('alert').count(),0);
    assert.equal(await page.getByRole('button',{name:'Resume'}).count(),0);
    assert.equal(await page.locator('.ask-message--user').count(),1);
  } finally { await page.close(); }
});

test('paused history can resume a held answer after a failed resume',async()=>{
  messages=[{id:'m',role:'user',text:'Saved question'}];
  run={id:'run',conversationId:'conv',status:'paused'};
  const page=await browser.newPage();
  let resumes=0;
  try {
    await page.route('**/api/ask/runs/run/resume',route=>{
      if (++resumes===1) return route.fulfill({status:503,json:{error:'Please try again'}});
      run={...run,status:'complete'};
      messages.push({id:'a',role:'assistant',text:'Held answer',runId:'run'});
      return route.fulfill({json:{run}});
    });
    await page.goto(base);
    await openHistory(page);
    await page.getByRole('button',{name:'Usage'}).click();
    const resume=page.getByRole('button',{name:'Resume',exact:true});
    await resume.click({timeout:3000});
    assert.match(await page.getByRole('alert').innerText({timeout:2500}),/Please try again/);
    await resume.click();
    await page.getByText('Held answer').waitFor({timeout:3000});
    assert.equal(await page.locator('.ask-message--assistant').count(),1);
    assert.equal(resumes,2);
  } finally { await page.close(); }
});

import { ASK_CAPABILITIES } from '../../../../src/server/modules/ask/ask-analytics.service.js';
import { RECORD_KINDS } from '../../../../src/server/modules/ask/ask-record-query.js';

for (const width of [1440,390,320]) for (const variant of ['workspace','panel']) {
  test(`inline answers cover every measure and record in ${variant} at ${width}`, async () => {
    const page = await browser.newPage({viewport:{width,height:844},hasTouch:width<500});
    page.setDefaultTimeout(3500);
    run = null;
    const answers = [
      ...Object.entries(ASK_CAPABILITIES).map(([id,definition]) => ({
        type:'report', plan:{metrics:[id]}, report:{...report,title:definition.label,
          metrics:[{id,label:definition.label,value:'42',unit:'ea'}],tables:[],charts:[]}
      })),
      ...RECORD_KINDS.map(kind => ({
        type:'record_lookup',recordQuery:{kind,mode:'list'}, report:{...report,title:kind,metrics:[],charts:[],
          tables:[{id:kind,title:kind,columns:[{id:kind==='vehicle_history'?'record':'name',label:'Name'},{id:'status',label:'Status'}],
            rows:Array.from({length:7},(_,i)=>({id:String(i),[kind==='vehicle_history'?'record':'name']:kind+' QA '+i,status:'Open',href:'/records/'+i}))}]}
      }))
    ];
    messages = answers.map((result,i)=>({id:'m'+i,runId:'run'+i,role:'assistant',text:result.report.title,result}));
    try {
      await page.goto(base+'?'+variant);
      await openHistory(page);
      await page.getByRole('button',{name:'Usage'}).click();
      const chat = page.locator('.ask-message--assistant');
      await chat.last().waitFor();
      assert.equal(await page.locator('.ask-report-pane').count(),0);
      const texts = await chat.allInnerTexts();
      assert.equal(texts.length,answers.length);
      for(const [i,result] of answers.entries()) {
        assert.ok(texts[i].includes(result.recordQuery ? result.recordQuery.kind+' QA 0' : '42'),texts[i]);
      }
      assert.equal(await page.locator('.ask-messages').evaluate(el=>el.scrollWidth>el.clientWidth+1),false);
      const last=chat.last();
      assert.doesNotMatch(await last.innerText(),/QA 6/);
      await last.getByRole('button',{name:/Show (all|more|next)/}).click();
      assert.match(await last.innerText(),/QA 6/);
      assert.equal(await last.getByRole('link',{name:/QA 6/}).getAttribute('href'),'/records/6');
    } finally { await page.close(); messages=[]; }
  });
}
test('ordinary purchases bypass report setup, explicit report opens only on new reply',async()=>{
  const page=await browser.newPage();
  page.setDefaultTimeout(4000);
  messages=[];run=null;calls=[];
  try {
    await page.goto(base);
    const input=page.getByLabel('Your question');
    await input.fill('Show me purchases this month');
    await input.press('Enter');
    assert.equal(await page.locator('.ask-focus').count(),0);
    await page.getByRole('button',{name:'View report'}).waitFor();
    assert.equal(await page.locator('.ask-report-pane').count(),0);
    await input.fill('Make a report');
    await input.press('Enter');
    await page.getByRole('heading',{name:'Recorded usage'}).waitFor();
    await page.getByRole('button',{name:'Back to conversation'}).click();
    assert.match(await page.locator('.ask-message--assistant').first().innerText(),/12\.5/);
  } finally {await page.close();}
});

for (const width of [1440,390]) for (const variant of ['workspace','panel']) {
  test(`explicit report opens on completion and ordinary answers stay in chat in ${variant} at ${width}`,async()=>{
    const page=await browser.newPage({viewport:{width,height:844},hasTouch:width===390});
    page.setDefaultTimeout(4500);
    messages=[];run=null;
    try {
      await page.goto(base+'?'+variant);
      const input=page.getByLabel('Your question');
      await input.fill('Generate a full report of usage by day');
      await input.press('Enter');
      await page.getByRole('heading',{name:'Recorded usage'}).waitFor();
      await page.getByRole('button',{name:'Back to conversation'}).click();
      await input.fill('Show usage without a report');
      await input.press('Enter');
      await page.locator('.ask-message--assistant').nth(1).waitFor();
      assert.equal(await page.locator('.ask-report-pane').count(),0);
      assert.match(await page.locator('.ask-message--assistant').last().innerText(),/12\.5/);
    }finally{await page.close();run=null;messages=[];}
  });
}

for (const variant of ['workspace','panel']) test('phone keeps purchase IDs and dates readable in '+variant, async () => {
  const page = await browser.newPage({viewport:{width:390,height:844},hasTouch:true});
  page.setDefaultTimeout(5000);
  run = null;
  const result = {type:'record_lookup', recordQuery:{kind:'purchase'}, report:{...report,
    title:'Purchase orders',metrics:[],charts:[],tables:[{id:'purchase',columns:[
      {id:'number',label:'Purchase order'},{id:'supplier',label:'Supplier'},{id:'created',label:'Created (UTC)'}
    ], rows:['PO-DC844D7D','PO-45F84D45'].map(number=>({number,supplier:'DEMO Regional Truck Supply',created:'2026-12-06',href:'/orders/'+number}))}]}};
  messages = [{id:'po',runId:'run',role:'assistant',text:'Purchase orders',result}];
  try {
    await page.goto(base+'?'+variant);
    await openHistory(page);
    await page.getByRole('button',{name:'Usage'}).click();
    // Available message width inside the Reports shell at 390px.
    await page.addStyleTag({content:".ask-message--assistant { max-width: 247px; font-family: Arial, sans-serif; }"});
    const row = page.locator('.ask-inline-table tbody tr').first();
    for (const cell of [row.getByRole('link'),row.locator('td').last()]) {
      const lines = await cell.evaluate(el=>{
        const range = document.createRange();
        range.selectNodeContents(el);
        return new Set([...range.getClientRects()].map(box=>box.top)).size;
      });
      assert.equal(lines,1);
    }
    await page.addStyleTag({content:".ask-message--assistant { max-width: 222px; }"});
    const labelFits = await row.locator('td').nth(1).evaluate(cell=>{
      const label = getComputedStyle(cell,'::before');
      const canvas = document.createElement('canvas').getContext('2d');
      canvas.font = label.fontSize + ' ' + label.fontFamily;
      return parseFloat(label.width) + 1 >= canvas.measureText(cell.dataset.label).width;
    });
    assert.ok(labelFits, 'Supplier label should fit on one line');
    assert.ok(await page.locator('.ask-messages').evaluate(el=>el.scrollWidth <= el.clientWidth+1));
  } finally { await page.close(); messages=[]; }
});

for (const variant of ['workspace','panel']) for (const width of [390,1440]) {
  test(`purchase list and details agree on amounts in ${variant} at ${width}`, async()=>{
    const page=await browser.newPage({viewport:{width,height:844},hasTouch:width===390});
    page.setDefaultTimeout(4000);
    const result={type:'record_lookup',recordQuery:{kind:'purchase',mode:'list'},report:{
      ...report,title:'Purchase orders',metrics:[],charts:[],tables:[{
        id:'purchase',title:'Purchase orders',
        columns:['number','supplier','status','created','total'].map(id=>({id,label:id,format:id==='total'?'money':undefined})),
        rows:['494','176','1998'].map((total,i)=>({id:String(i),number:'PO-100'+i,supplier:'Regional Truck Supply',
          status:i?'Received':'Ordered',created:'2026-12-06',total,currency:'USD',href:'/order/'+i,
          invoiceLinks:i===1 ? [{label:'Invoice B',href:'/api/office/invoice-extractions/b/source'},{label:'Invoice C',href:'/api/office/inventory/purchasing/1/bills/c'}] : []}))
      }]}};
    messages=[{id:'q',role:'user',text:'Show me purchases this month'},{id:'a',runId:'po',role:'assistant',text:'Purchase orders',result}];
    run=null;
    try {
      await page.goto(base+'?'+variant);
      await openHistory(page);
      await page.getByRole('button',{name:'Usage'}).click();
      const reply=page.locator('.ask-message--assistant');
      await reply.waitFor();
      assert.match(await reply.innerText(),/2,668\.00 USD/);
      for (const [i,amount] of ['494.00','176.00','1,998.00'].entries()) {
        const row=reply.locator('tbody tr').nth(i);
        assert.ok((await row.innerText()).includes(amount+' USD'));
        assert.equal(await row.getByRole('link',{name:'PO-100'+i}).getAttribute('href'),'/order/'+i);
      }
      assert.equal(await reply.getByRole('link',{name:/Invoice [BC]/}).count(),2);
      const invoice=reply.locator('tbody tr').nth(1).getByRole('link',{name:'Invoice B'});
      assert.equal(await invoice.getAttribute('href'),'/api/office/invoice-extractions/b/source');
      assert.equal(await invoice.getAttribute('target'),'_blank');
      const popup=page.waitForEvent('popup');
      await invoice.click();
      const tab=await popup;
      assert.equal(new URL(tab.url()).pathname,'/api/office/invoice-extractions/b/source');
      await tab.close();
      assert.ok(await page.locator('.ask-messages').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
      await reply.getByRole('button',{name:'View results'}).click();
      const details=page.locator('.ask-report');
      await details.waitFor();
      assert.equal(await details.getByRole('link',{name:'Invoice B'}).count(),1);
      assert.match(await details.innerText(),/2,668\.00 USD/);
    }finally{await page.close();messages=[];}
  });
}

test('receipt summaries keep matching order and original invoice links beside the answer', async()=>{
  const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true});
  page.setDefaultTimeout(4000);
  const invoice={label:'Invoice A',href:'/api/office/invoice-extractions/a/source'};
  const result={type:'report',plan:{metric:'received_value',groupBy:[]},report:{
    ...report,title:'Received purchases',metrics:[{id:'value',label:'Received',value:'45.00',currency:'USD'}],
    purchaseOrders:[{id:'p',number:'PO-55',href:'/order/55',invoiceLinks:[invoice,{label:'Invoice B',href:'/api/office/invoice-extractions/b/source'}]}]
  }};
  messages=[{id:'q',role:'user',text:'How much did we receive?'},{id:'a',runId:'po',role:'assistant',text:'Received purchases',result}];
  run=null;
  try {
    await page.goto(base);
    await openHistory(page);
    await page.getByRole('button',{name:'Usage'}).click();
    const reply=page.locator('.ask-message--assistant');
    for (const section of [reply,page.locator('.ask-report')]) {
      await section.waitFor();
      assert.equal(await section.getByRole('link',{name:'PO-55'}).getAttribute('href'),'/order/55');
      assert.equal(await section.getByRole('link',{name:'Invoice A'}).getAttribute('href'),invoice.href);
      assert.equal(await section.getByRole('link',{name:'Invoice B'}).count(),1);
      if (section===reply) await reply.getByRole('button',{name:'View report'}).click();
    }
  } finally {await page.close();messages=[];}
});

for (const variant of ['workspace','panel']) {
  test('phone receipt links stay readable below the reference in '+variant,async()=>{
    const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true});
    page.setDefaultTimeout(4000);
    const result={type:'record_lookup',recordQuery:{kind:'receipt',mode:'list'},report:{
      ...report,title:'Stock receipts',metrics:[],charts:[],tables:[{id:'receipt',title:'Stock receipts',
        columns:['reference','status','lines','posted'].map(id=>({id,label:id})),
        rows:['B1 · complete','A2 · balance'].map((label,i)=>({
          reference:'DEMO delivery '+label,status:'Posted',lines:1,posted:'2026-12-06',href:'/receipt/'+i,
          purchaseOrders:[{id:'p',number:'PO-45F84D45',href:'/order/55'}]
        }))}]}};
    messages=[{id:'q',role:'user',text:'List stock receipts'},{id:'a',runId:'receipt',role:'assistant',text:'Stock receipts',result}];
    run=null;
    try {
      await page.goto(base+'?'+variant);
      await openHistory(page);
      await page.getByRole('button',{name:'Usage'}).click();
      const row=page.locator('.ask-message--assistant tbody tr').first();
      const ref=await row.getByRole('link',{name:/DEMO delivery/}).boundingBox();
      const order=row.getByRole('link',{name:'PO-45F84D45'});
      const box=await order.boundingBox();
      assert.ok(box.y>=ref.y+ref.height-1,'order has a separate line');
      assert.equal(await order.evaluate(a=>{
        const range=document.createRange(); range.selectNodeContents(a);
        return new Set([...range.getClientRects()].map(rect=>rect.top)).size;
      }),1);
    } finally {await page.close();messages=[];}
  });
}

for (const variant of ['workspace','panel']) for (const width of [390,1440]) {
  test(`contributing records open from Ask and report in ${variant} at ${width}`,async()=>{
    const page=await browser.newPage({viewport:{width,height:844},hasTouch:width===390});
    page.setDefaultTimeout(3000);
    const recordLinks=Array.from({length:7},(_,i)=>({label:'WO-10'+i,href:'/?workorder=job'+i}));
    const result={type:'report',report:{...report,recordLinks,metrics:[{id:'workorder_count',label:'Workorders',value:'7'}],tables:[]}};
    messages=[{id:'q',role:'user',text:'How many workorders?'},{id:'a',role:'assistant',runId:'work',text:'Workorders',result}];
    run=null;
    try {
      await page.goto(base+'?'+variant);
      await openHistory(page);await page.getByRole('button',{name:'Usage'}).click();
      const reply=page.locator('.ask-message--assistant');
      await reply.waitFor();
      assert.equal(await reply.getByRole('link',{name:'WO-100'}).count(),1);
      await reply.getByRole('button',{name:/Show .*more records/}).click();
      assert.equal(await reply.getByRole('link',{name:'WO-106'}).getAttribute('href'),'/?workorder=job6');
      assert.ok(await reply.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
      if (variant==='panel') {
        await reply.getByRole('link',{name:'WO-106'}).click();
        await page.waitForURL('**/?workorder=job6');
        return;
      }
      await reply.getByRole('button',{name:'View report'}).click();
      const first=page.locator('.ask-report').getByRole('link',{name:'WO-100'});
      await first.click();
      await page.waitForURL('**/?workorder=job0');
    } finally {await page.close();messages=[];}
  });
}
test('invoice payment answers offer original receipt as well as invoice',async()=>{
  const page=await browser.newPage({viewport:{width:390,height:844}});
  const id='11111111-1111-4111-8111-111111111111',companyId='22222222-2222-4222-8222-222222222222';
  const result={type:'record_lookup',recordQuery:{kind:'payment'},report:{...report,title:'Invoice payments',tables:[{id:'payment',columns:[{id:'number',label:'Invoice'},{id:'kind',label:'Entry'}],rows:[{id:companyId,number:'INV-1',kind:'Receipt',target:{kind:'invoice',id,companyId}}]}]}};
  messages=[{id:'reply',role:'assistant',text:'Payment',runId:'a',result}];run=null;
  try {
    await page.goto(base+'?panel');await openHistory(page);await page.getByRole('button',{name:'Usage'}).click();
    const reply=page.locator('.ask-message--assistant');await reply.waitFor();
    assert.equal(await reply.getByRole('link',{name:'Receipt PDF'}).count(),1);
    assert.equal(await reply.getByRole('link',{name:'Receipt PDF'}).getAttribute('href'),'/api/customer-documents/revisions/'+id+'/payments/export?receiptId='+companyId);
    assert.equal(await reply.getByRole('button',{name:/INV-1.*PDF/}).count(),1);
  } finally {await page.close();messages=[];}
});

for (const width of [390, 1440]) {
  test(`report links identify the unit or date instead of repeating the yard at ${width}`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 844 } });
    const group = (id, field, value, href) => ({
      id, title: id, columns: [{ id: "yard", label: "Yard" }, { id: field, label: field }, { id: "value", label: "Count" }],
      rows: [{ yard: "All selected yards", [field]: value, value: "2", href }],
    });
    const tables = [
      group("inspection_due_count", "vehicle", "Truck 17", "/?view=units&unitId=17"),
      group("received_value", "day", "2026-12-09", "/?reportView=purchases&reportFrom=2026-12-09"),
      group("workorder_count", "status", "Closed", "/?adminView=operations"),
    ];
    messages = [{ id: "answer", role: "assistant", text: "Summary", runId: "report", result: { type: "report", report: { ...report, tables } } }];
    run = null;
    try {
      await page.goto(base);
      await openHistory(page);
      await page.getByRole("button", { name: "Usage" }).click();
      await page.getByRole("button", { name: "View report" }).click();
      const links = page.locator(".ask-report .ask-table a");
      assert.deepEqual(await links.evaluateAll(nodes => nodes.map(node => [node.textContent, node.getAttribute("href")])), [
        ["Truck 17", tables[0].rows[0].href], ["2026-12-09", tables[1].rows[0].href],
      ]);
    } finally { await page.close(); messages = []; }
  });
}

test('related records distinguish extra links from the number contributing to the total', async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const recordLinks = [{label:'WO-1',href:'/?workorder=one'}, {label:'WO-2',href:'/?workorder=two'}];
  const tables = [{ id: 'repair_total_cost', title:'Repairs',
    columns:[{id:'vehicle',label:'Vehicle'},{id:'value',label:'Cost',format:'money'}],
    rows:[{vehicle:'Truck 1',value:'25',currency:'USD',href:recordLinks[0].href}] }];
  messages = [{id:'a',role:'assistant',text:'Repairs',runId:'repairs',result:{type:'report',report:{...report,recordLinks,tables}}}];
  run = null;
  try {
    await page.goto(base);
    await openHistory(page);
    await page.getByRole('button',{name:'Usage'}).click();
    const answer=page.locator('.ask-message--assistant');
    await answer.waitFor();
    assert.equal(await answer.locator('a[href="/?workorder=one"]').count(),1);
    assert.equal(await answer.locator('a[href="/?workorder=two"]').count(),1);
    assert.equal(await answer.locator('.ask-related-records strong').innerText(),'Other records (1)');
  } finally { await page.close(); messages=[]; }
});
