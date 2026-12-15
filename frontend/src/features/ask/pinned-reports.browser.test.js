import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';
import { chromium } from 'playwright';
const {outputFiles}=buildSync({stdin:{contents:`import React,{useEffect,useState} from 'react';import{createRoot}from'react-dom/client';import{ReportsWorkspace}from'../reports/ReportsWorkspace.jsx';import{ReportPinButton}from'./ReportToolbar.jsx';function App(){const[demoPinned,setDemoPinned]=useState(false);const initial=[{id:'yard',companyId:'co',name:'QA yard'}];const [locations,setLocations]=useState(new URLSearchParams(location.search).has('asyncShops')?[]:initial);useEffect(()=>{const timer=setTimeout(()=>setLocations(initial),200);return()=>clearTimeout(timer);},[]);if(new URLSearchParams(location.search).has('pinMotion'))return <ReportPinButton pinned={demoPinned} onClick={()=>setDemoPinned(value=>!value)}/>;return <><button onClick={()=>setLocations([{id:'yard',companyId:'other',name:'Other company yard'}])}>Switch company</button><ReportsWorkspace locations={locations}/></>;}createRoot(document.getElementById('root')).render(<App/>);`,resolveDir:fileURLToPath(new URL('.',import.meta.url)),loader:'jsx'},bundle:true,write:false,outfile:'/virtual/pins.js',platform:'browser',format:'esm',jsx:'automatic',logLevel:'silent'});
const report={title:'Received value',scope:{companyName:'QA',locations:[{id:'yard',name:'QA yard'}],period:{from:'2026-12-01',to:'2026-12-14'},timezone:'UTC'},metrics:[{id:'value',label:'Value',value:'25',currency:'USD'}],charts:[{id:'received_value:USD:day:[]',kind:'column',title:'Daily purchases',currency:'USD',points:[
 {key:'2026-12-01',label:'Dec 1',grain:'day',value:'25',receiptCount:'2',supplierCount:'1',filter:{currency:'USD'}}
]}],tables:[]};
let browser,server,base,pins=[],calls=[],opens=0,denySave=false;
before(async()=>{server=createServer(async(req,res)=>{const url=new URL(req.url,'http://localhost');let raw='';for await(const c of req)raw+=c;const body=JSON.parse(raw||'{}');if(url.pathname.startsWith('/api/')){calls.push({path:url.pathname,method:req.method,body});res.setHeader('content-type','application/json');const send=value=>res.end(JSON.stringify(value));if(url.pathname==='/api/ask/pins'&&req.method==='GET')return send({pins});if(url.pathname==='/api/ask/pins'&&req.method==='POST'){if(denySave){res.statusCode=400;return send({error:{message:'Choose another name'}});}pins=[{id:'pin-one',sourceRunId:body.runId,name:body.name,companyId:'co',datePolicy:body.datePolicy,period:report.scope.period,timezone:'UTC',updatedAt:'one'}];return send({pin:pins[0]});}if(url.pathname==='/api/ask/pins/pin-one'&&req.method==='PATCH'){pins=[{...pins[0],...body,updatedAt:String(Date.now())}];return send({pin:pins[0]});}if(url.pathname==='/api/ask/pins/pin-one'&&req.method==='DELETE'){pins=[];return send({deleted:true});}if(url.pathname.endsWith('/pin-one/runs')){opens++;return send({run:{id:'fresh-'+opens,status:'working'},resolvedPeriod:report.scope.period,timezone:'UTC'});}if(url.pathname.startsWith('/api/ask/runs/fresh-')){return send({run:{id:url.pathname.split('/').at(-1),status:'complete',result:{type:'report',report:{...report,metrics:[{id:'value',label:'Value',value:String(25+opens),currency:'USD'}]}}}});}if(url.pathname==='/api/ask/conversations')return send({conversations:[{id:'conv',title:'Saved question'}]});if(url.pathname==='/api/ask/conversations/conv')return send({conversation:{id:'conv',companyId:'co'},messages:[{id:'message',role:'assistant',text:'Your result',runId:'source-run',result:{type:'report',plan:{companyId:'co'},report}}],runs:[{id:'source-run',status:'complete'}]});if(url.pathname==='/api/office/reports/run')return send({result:{title:'Built in',kind:'received_purchase_lines',rows:[],effectiveScope:{},coverage:{}}});return send({});}const asset=outputFiles.find(file=>url.pathname===`/${file.path.split('/').at(-1)}`);res.setHeader('content-type',asset?(url.pathname.endsWith('.css')?'text/css':'text/javascript'):'text/html');res.end(asset?.contents||'<html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/pins.css"></head><body><div id="root"></div><script type="module" src="/pins.js"></script></body></html>');});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));base=`http://127.0.0.1:${server.address().port}`;browser=await chromium.launch({headless:true});});
after(async()=>{await browser?.close();await new Promise(resolve=>server?.close(resolve));});
test('pin sheet, existing selector, fresh reopen, edit and unpin work on phone and keyboard',async()=>{pins=[];calls=[];opens=0;const page=await browser.newPage({viewport:{width:390,height:844}});page.setDefaultTimeout(5000);page.on('pageerror',e=>console.error(e.message));try{await page.goto(base);await page.getByRole('tab',{name:'Ask',exact:true}).click();await page.getByRole('button',{name:'History',exact:true}).click();await page.getByRole('button',{name:'Saved question'}).click();await page.getByRole('button',{name:'View report'}).click();await page.getByRole('button',{name:'Pin report'}).click();const dialog=page.getByRole('dialog',{name:'Pin report'});await dialog.getByLabel('Name',{exact:true}).fill('Oil this month');assert.equal(await dialog.getByRole('radio',{name:'Fixed dates',exact:true}).isChecked(),true);await dialog.getByRole('radio',{name:'Rolling dates'}).check();await dialog.locator('.dropdown-select button').click();await page.getByRole('option',{name:'This month',exact:true}).click();denySave=true;await dialog.getByRole('button',{name:'Pin report'}).click();await dialog.getByRole('alert').getByText('Choose another name').waitFor();denySave=false;await dialog.getByRole('button',{name:'Pin report'}).click();await dialog.waitFor({state:'hidden'});assert.deepEqual(calls.find(c=>c.path==='/api/ask/pins'&&c.method==='POST').body,{name:'Oil this month',runId:'source-run',datePolicy:{kind:'rolling',preset:'this_month'}});await page.getByRole('tab',{name:'Reports',exact:true}).click();const selectView=async name=>{await page.keyboard.press('Escape');await page.locator('.reports-view .dropdown-select button').click();await page.getByRole('option',{name,exact:true}).click();};await selectView('Oil this month');await page.getByRole('status').getByText('Loading fresh report…').waitFor();await page.getByRole('heading',{name:'Oil this month',exact:true}).waitFor();
 const pinnedChart=page.locator('.ask-report .reports-chart');
 await pinnedChart.getByRole('slider').press('Enter');
 assert.match(await pinnedChart.getByRole('tooltip').innerText(),/2 posted receipts/);
 assert.equal(await pinnedChart.getByRole('button',{name:'Ask about this value'}).count(),0);
 await page.keyboard.press('Escape');
 await (await exportItem(page,'CSV')).waitFor();assert.match(await (await exportItem(page,'CSV')).getAttribute('href'),/fresh-1/);await selectView('Purchases');await selectView('Oil this month');await (await exportItem(page,'CSV')).waitFor();assert.match(await (await exportItem(page,'CSV')).getAttribute('href'),/fresh-2/);await page.keyboard.press('Escape');await page.getByRole('button',{name:'More report options'}).click();await page.getByRole('menuitem',{name:'Edit report'}).focus();await page.keyboard.press('Enter');const edit=page.getByRole('dialog',{name:'Edit pinned report'});await edit.getByLabel('Name',{exact:true}).fill('Renamed report');await edit.getByRole('radio',{name:'Fixed dates',exact:true}).check();await edit.getByRole('button',{name:'Save changes'}).click();await page.getByRole('heading',{name:'Renamed report',exact:true}).waitFor();await page.reload();await selectView('Renamed report');await (await exportItem(page,'CSV')).waitFor();assert.ok(opens>=4);const openCalls=calls.filter(c=>c.path.endsWith('/pin-one/runs'));assert.equal(new Set(openCalls.map(c=>c.body.clientMessageId)).size,openCalls.length);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);await page.keyboard.press('Escape');await page.getByRole('button',{name:'Unpin report',exact:true}).click();await page.getByRole('heading',{name:'Built in'}).waitFor();assert.equal(pins.length,0);}catch(e){console.error(await page.locator('body').innerText());throw e;}finally{denySave=false;await page.close();}});

test('rolling configuration is unavailable for a comparison and fixed dates stay locked', async () => {
  const page = await browser.newPage({viewport:{width:390,height:844}});
  page.setDefaultTimeout(5000);
  try {
    await page.route('**/api/ask/conversations/conv', route => route.fulfill({json:{conversation:{id:'conv',companyId:'co'},messages:[{id:'comparison',role:'assistant',text:'Comparison',runId:'source-run',result:{type:'report',plan:{companyId:'co',comparisonPeriod:{from:'2026-11-01',to:'2026-11-14'}},report}}],runs:[{id:'source-run',status:'complete'}]}}));
    await page.goto(base+'?reportTab=ask');
    await page.getByRole('button',{name:'History',exact:true}).click();
    await page.getByRole('button',{name:'Saved question'}).click();
    await page.getByRole('button',{name:'View report'}).click();
    await page.getByRole('button',{name:'Pin report'}).click();
    const sheet = page.getByRole('dialog',{name:'Pin report'});
    assert.equal(await sheet.getByRole('radio',{name:'Rolling dates'}).isDisabled(), true);
    assert.equal(await sheet.getByLabel('Pinned report from').first().isDisabled(), true);
    assert.equal(await sheet.getByLabel('Pinned report to').first().isDisabled(), true);
    await sheet.getByText('Comparisons keep fixed dates so both periods remain the same.').waitFor();
    await page.keyboard.press('Escape');
    await sheet.waitFor({state:'hidden'});
    await page.waitForFunction(()=>document.activeElement?.getAttribute('aria-label')==='Pin report');
  } finally { await page.close(); }
});

test('unavailable pins and open failures are explicit and built-in filters survive a late response', async () => {
  pins=[{id:'pin-one',name:'Saved report',companyId:'co',datePolicy:{kind:'fixed',period:report.scope.period},period:report.scope.period,timezone:'UTC',updatedAt:'late'}];
  const page=await browser.newPage({viewport:{width:390,height:844}});
  page.setDefaultTimeout(5000);
  try {
    await page.route('**/api/ask/pins/pin-one/runs', async route=>{await new Promise(resolve=>setTimeout(resolve,300));await route.fulfill({status:403,json:{error:{message:'This report is unavailable'}}});});
    await page.goto(base+'?reportPin=pin-one&reportView=purchases&reportSupplier=supplier-one&reportFrom=2026-11-01&reportTo=2026-11-30');
    await page.getByRole('alert').getByText('This report is unavailable',{exact:false}).waitFor();
    await page.getByRole('button',{name:'Try again'}).click();
    await page.locator('.reports-view .dropdown-select button').click();
    await page.getByRole('option',{name:'Purchases',exact:true}).click();
    await page.getByRole('heading',{name:'Built in'}).waitFor();
    await page.waitForTimeout(400);
    assert.equal(await page.getByRole('alert').count(),0);
    assert.equal(new URL(page.url()).searchParams.get('reportSupplier'),'supplier-one');
    assert.equal(new URL(page.url()).searchParams.get('reportFrom'),'2026-11-01');
    assert.equal(new URL(page.url()).searchParams.has('reportPin'),false);
    pins=[];
    await page.goto(base+'?reportPin=removed-pin');
    await page.getByRole('alert').getByText('This pinned report is unavailable. Choose another report.',{exact:false}).waitFor();
    await page.getByRole('button',{name:'Back to reports'}).click();
    await page.getByRole('heading',{name:'Built in'}).waitFor();
  } finally {await page.close();}
});

for (const status of ['partially_complete', 'unavailable']) {
  test(`terminal ${status} explains missing results and offers retry, edit and unpin`, async () => {
    pins=[{id:'pin-one',name:'Terminal report',companyId:'co',datePolicy:{kind:'fixed',period:report.scope.period},period:report.scope.period,timezone:'UTC',updatedAt:'terminal'}];
    const page=await browser.newPage({viewport:{width:390,height:844}});
    page.setDefaultTimeout(1500);
    let attempts=0;
    try {
      await page.route('**/api/ask/pins/pin-one/runs', route=>{attempts++;return route.fulfill({json:{run:{id:'terminal-run',status,result:{type:'unavailable',text:'Required source data is unavailable.'}}}});});
      await page.goto(base+'?reportPin=pin-one');
      await page.getByRole('alert').getByText('Required source data is unavailable.',{exact:false}).waitFor();
      await page.getByRole('button',{name:'More report options'}).click();assert.equal(await page.getByRole('menuitem',{name:'Edit report',exact:true}).isVisible(),true);await page.keyboard.press('Escape');
      assert.equal(await page.getByRole('button',{name:'Unpin report',exact:true}).isVisible(),true);
      await page.getByRole('button',{name:'Try again',exact:true}).click();
      await page.waitForFunction(()=>document.querySelector('[role="alert"]'));
      assert.equal(attempts,2);
    } finally {await page.close();}
  });
}

test('a delayed unpin of A cannot close the currently selected B report', async () => {
  const original={id:'pin-one',name:'Report A',companyId:'co',datePolicy:{kind:'fixed',period:report.scope.period},period:report.scope.period,timezone:'UTC',updatedAt:'race'};
  pins=[original,{...original,id:'pin-two',name:'Report B'}];
  const page=await browser.newPage({viewport:{width:390,height:844}});
  page.setDefaultTimeout(2500);
  let releaseDelete,deleteStarted;
  const started=new Promise(resolve=>{deleteStarted=resolve;});
  const held=new Promise(resolve=>{releaseDelete=resolve;});
  try {
    await page.route('**/api/ask/pins/pin-one', async route=>{
      if(route.request().method()!=='DELETE')return route.continue();
      deleteStarted();await held;pins=pins.filter(pin=>pin.id!=='pin-one');await route.fulfill({json:{deleted:true}});
    });
    await page.route('**/api/ask/pins/pin-two/runs', route=>route.fulfill({json:{run:{id:'run-b',status:'complete',result:{type:'report',report}}}}));
    await page.goto(base+'?reportPin=pin-one');
    await page.keyboard.press('Escape');await page.getByRole('button',{name:'Unpin report',exact:true}).click();
    await started;
    await page.locator('.reports-view .dropdown-select button').click();
    await page.getByRole('option',{name:'Report B',exact:true}).click();
    await page.getByRole('heading',{name:'Report B',exact:true}).waitFor();
    releaseDelete();
    await page.waitForTimeout(250);
    assert.equal(new URL(page.url()).searchParams.get('reportPin'),'pin-two');
    assert.equal(await page.getByRole('heading',{name:'Report B',exact:true}).isVisible(),true);
  } finally {releaseDelete();await page.close();}
});

test('URL pin survives asynchronous shop hydration and reload but clears for a real company switch', async () => {
  pins=[{id:'pin-one',name:'Hydrated report',companyId:'co',datePolicy:{kind:'rolling',preset:'this_month'},period:report.scope.period,timezone:'UTC',updatedAt:'hydrate'}];
  const page=await browser.newPage({viewport:{width:390,height:844}});
  page.setDefaultTimeout(2500);
  try {
    await page.goto(base+'?asyncShops=1&reportPin=pin-one');
    await (await exportItem(page,'CSV')).waitFor();
    assert.equal(new URL(page.url()).searchParams.get('reportPin'),'pin-one');
    const before=opens;
    await page.reload();
    await (await exportItem(page,'CSV')).waitFor();
    assert.ok(opens>before);
    assert.equal(new URL(page.url()).searchParams.get('reportPin'),'pin-one');
    await page.keyboard.press('Escape');await page.getByRole('button',{name:'Switch company',exact:true}).click();
    await page.getByRole('heading',{name:'Built in'}).waitFor();
    assert.equal(new URL(page.url()).searchParams.has('reportPin'),false);
    assert.equal(await page.getByRole('heading',{name:'Hydrated report',exact:true}).count(),0);
  } finally {await page.close();}
});

test('PDF failure stays in the pinned report and the PDF menu retries successfully by keyboard', async () => {
  pins=[{id:'pin-one',name:'PDF recovery report',companyId:'co',datePolicy:{kind:'fixed',period:report.scope.period},period:report.scope.period,timezone:'UTC',updatedAt:'pdf'}];
  const page=await browser.newPage({viewport:{width:390,height:844},reducedMotion:'reduce'});
  const share=page.getByRole('button',{name:'Share report',exact:true});
  const menu=page.getByRole('menu',{name:'Share report',exact:true});
  let attempts=0, releaseSuccess;
  const successHeld = new Promise(resolve => { releaseSuccess=resolve; });
  try {
    await page.route('**/api/ask/runs/*/export?format=pdf', async route=>{
      attempts++;
      if(attempts===1)return route.fulfill({status:503,json:{error:{message:'The PDF could not be prepared. Please try again.'}}});
      await successHeld;
      return route.fulfill({status:200,headers:{'content-type':'application/pdf','content-disposition':'attachment; filename="report.pdf"'},body:minimalPdf()});
    });
    await page.goto(base+'?reportPin=pin-one');
    let pdf=(await exportItem(page,'PDF'));
    await pdf.waitFor();
    const originalUrl=page.url();
    const href=await pdf.getAttribute('href');
    await pdf.focus();await page.keyboard.press('Enter');
    await page.getByRole('alert').getByText('The PDF could not be prepared. Please try again.',{exact:false}).waitFor();
    assert.equal(page.url(),originalUrl);
    await page.getByRole('heading',{name:'PDF recovery report',exact:true}).waitFor();
    pdf=await exportItem(page,'PDF');assert.equal(await pdf.getAttribute('href'),href);
    const download=page.waitForEvent('download');
    download.catch(()=>{});
    const retry=page.waitForRequest('**/api/ask/runs/*/export?format=pdf');
    await pdf.focus();await page.keyboard.press('Enter');
    await retry;
    await menu.waitFor({state:'hidden'});
    await share.press('ArrowDown');
    pdf=menu.getByRole('menuitem',{name:'Export PDF',exact:true});
    assert.equal(await pdf.getAttribute('aria-disabled'),'true');
    await page.keyboard.press('Escape');
    await menu.waitFor({state:'hidden'});
    assert.equal(attempts,2);
    releaseSuccess();
    assert.equal((await download).suggestedFilename(),'report.pdf');
    await page.locator('.ask-report-toolbar button[aria-label="Share report"]:not([aria-busy="true"])').waitFor();
    assert.equal(attempts,2);
    assert.equal(page.url(),originalUrl);
    assert.equal(await page.getByRole('alert').count(),0);
    await share.press('ArrowDown');
    await pdf.waitFor();
    const rect=await pdf.boundingBox();
    assert.ok(rect && rect.height>=44 && rect.width>=44);
  } finally {releaseSuccess();await page.close();}
});

function minimalPdf() {
  const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>'];
  let content='%PDF-1.4\n',offsets=[0];
  for(let index=0;index<objects.length;index++){offsets.push(Buffer.byteLength(content));content+=`${index+1} 0 obj\n${objects[index]}\nendobj\n`;}
  const xref=Buffer.byteLength(content);
  content+=`xref\n0 4\n0000000000 65535 f \n${offsets.slice(1).map(offset=>String(offset).padStart(10,'0')+' 00000 n ').join('\n')}\ntrailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(content);
}

test('a late PDF failure cannot replace a newly selected pinned report', async () => {
  const original={id:'pin-one',name:'PDF A',companyId:'co',datePolicy:{kind:'fixed',period:report.scope.period},period:report.scope.period,timezone:'UTC',updatedAt:'pdf-race'};
  pins=[original,{...original,id:'pin-two',name:'PDF B'}];
  const page=await browser.newPage({viewport:{width:390,height:844}});
  page.setDefaultTimeout(2500);
  let releaseFailure, requestStarted;
  const held=new Promise(resolve=>{releaseFailure=resolve;});
  const started=new Promise(resolve=>{requestStarted=resolve;});
  try {
    await page.route('**/api/ask/runs/*/export?format=pdf', async route=>{requestStarted();await held;await route.fulfill({status:503,json:{error:{message:'Old report PDF failed'}}});});
    await page.route('**/api/ask/pins/pin-two/runs', route=>route.fulfill({json:{run:{id:'pdf-b',status:'complete',result:{type:'report',report}}}}));
    await page.goto(base+'?reportPin=pin-one');
    await (await exportItem(page,'PDF')).click();
    await started;
    await page.locator('.reports-view .dropdown-select button').click();
    await page.getByRole('option',{name:'PDF B',exact:true}).click();
    await page.getByRole('heading',{name:'PDF B',exact:true}).waitFor();
    releaseFailure();await page.waitForTimeout(150);
    assert.equal(new URL(page.url()).searchParams.get('reportPin'),'pin-two');
    assert.equal(await page.getByRole('alert').count(),0);
    const download=page.waitForRequest('**/api/ask/runs/pdf-b/export?format=pdf');
    await (await exportItem(page,'PDF')).click();
    await download;
  } finally {releaseFailure();await page.close();}
});

test('shared report card exposes compact keyboard menus and truthful same-geometry pin state', async () => {
  pins=[{id:'pin-one',name:'Toolbar report',companyId:'co',datePolicy:{kind:'fixed',period:report.scope.period},period:report.scope.period,timezone:'UTC',updatedAt:'toolbar'}];
  const page=await browser.newPage({viewport:{width:390,height:844},reducedMotion:'reduce'});
  page.setDefaultTimeout(2000);
  try {
    await page.goto(base+'?reportPin=pin-one');
    await page.getByRole('heading',{name:'Toolbar report',exact:true}).waitFor();
    assert.equal(await page.getByRole('button',{name:'Refresh',exact:true}).count(),0);
    const pin=page.getByRole('button',{name:'Unpin report',exact:true});
    assert.equal(await pin.getAttribute('aria-pressed'),'true');
    const rect=await pin.boundingBox();assert.ok(rect.width>=44 && rect.height>=44);
    assert.equal(await pin.locator('svg').getAttribute('data-report-pin'),'');
    assert.equal(await page.locator('.ask-report').evaluate(el=>parseFloat(getComputedStyle(el).borderRadius)>0),true);
    await page.getByRole('button',{name:'Share report',exact:true}).focus();await page.keyboard.press('Enter');
    await page.getByRole('menuitem',{name:'Export CSV',exact:true}).waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('button',{name:'More report options',exact:true}).click();
    await page.getByRole('menuitem',{name:'Edit report',exact:true}).click();
    await page.getByRole('dialog',{name:'Edit pinned report'}).waitFor();
  } finally {await page.close();}
});

async function exportItem(page, format) {
  const item=page.getByRole('menuitem',{name:`Export ${format}`,exact:true});
  if(!await item.isVisible()) await page.getByRole('button',{name:'Share report',exact:true}).click();
  await item.waitFor();
  return item;
}

test('Ask restores persisted pin state and failed unpin preserves the saved pin', async () => {
  pins=[{id:'pin-one',sourceRunId:'source-run',name:'Saved Ask',companyId:'co',datePolicy:{kind:'fixed',period:report.scope.period},period:report.scope.period,timezone:'UTC',updatedAt:'saved'}];
  const page=await browser.newPage({viewport:{width:390,height:844}});
  page.setDefaultTimeout(2500);
  let denyDelete=true;
  try {
    await page.route('**/api/ask/pins/pin-one', route=>{
      if(route.request().method()!=='DELETE') return route.continue();
      if(denyDelete) return route.fulfill({status:503,json:{error:{message:'Could not remove saved report'}}});
      pins=[];return route.fulfill({json:{deleted:true}});
    });
    const open=async()=>{
      await page.goto(base+'?reportTab=ask');
      await page.getByRole('button',{name:'History',exact:true}).click();
      await page.getByRole('button',{name:'Saved question'}).click();
      await page.getByRole('button',{name:'View report'}).click();
    };
    await open();
    const pin=page.getByRole('button',{name:'Unpin report',exact:true});
    assert.equal(await pin.getAttribute('aria-pressed'),'true');
    await pin.click();
    await page.getByRole('alert').getByText('Could not remove saved report').waitFor();
    assert.equal(await pin.getAttribute('aria-pressed'),'true');
    assert.equal(pins.length,1);
    await open();
    assert.equal(await pin.getAttribute('aria-pressed'),'true');
    denyDelete=false;await pin.click();
    await page.getByRole('button',{name:'Pin report',exact:true}).waitFor();
    assert.equal(pins.length,0);
  } finally {await page.close();}
});

test('pushpin keeps identical artwork with distinct insert and pull motion and honors reduced motion', async () => {
  const page=await browser.newPage({viewport:{width:390,height:844},reducedMotion:'no-preference'});
  try {
    await page.goto(base+'?pinMotion=1');
    const artwork=await page.locator('[data-report-pin]').evaluate(svg=>[...svg.querySelectorAll('path')].map(path=>path.getAttribute('d')));
    assert.ok(artwork.length>0);
    await page.getByRole('button',{name:'Pin report',exact:true}).evaluate(button=>{button.click();return getComputedStyle(button.querySelector('svg')).animationName;});
    // React commits after the event before Playwright observes the next control.
    const unpin=page.getByRole('button',{name:'Unpin report',exact:true});
    await unpin.waitFor();
    assert.equal(await unpin.locator('svg').evaluate(svg=>getComputedStyle(svg).animationName),'ask-pin-insert');
    assert.deepEqual(await unpin.locator('svg').evaluate(svg=>[...svg.querySelectorAll('path')].map(path=>path.getAttribute('d'))),artwork);
    await unpin.click();
    const pin=page.getByRole('button',{name:'Pin report',exact:true});
    assert.equal(await pin.locator('svg').evaluate(svg=>getComputedStyle(svg).animationName),'ask-pin-pull');
    assert.deepEqual(await pin.locator('svg').evaluate(svg=>[...svg.querySelectorAll('path')].map(path=>path.getAttribute('d'))),artwork);
    await page.emulateMedia({reducedMotion:'reduce'});
    await pin.click();
    assert.equal(await unpin.locator('svg').evaluate(svg=>getComputedStyle(svg).animationName),'none');
  } finally {await page.close();}
});

for (const width of [1440, 390]) test(`shared report keeps team access and preview actions usable at ${width}px`, async () => {
  const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
  let role = "owner";
  let version = 1;
  let grant;
  const current = () => ({ id: "team-report", name: "Team purchases", role, companyId: "co", version });
  const measure = value => ({ ...report, metrics: [{id:"value",label:"Value",value:value.toFixed(2),currency:"USD"}] });
  page.setDefaultTimeout(5000);
  await page.route(/\/api\/ask\/shared-reports(?:\/|\?|$)/, async route => {
    const path = new URL(route.request().url()).pathname;
    const method = route.request().method();
    if (path.endsWith("/access") && method === "POST") {
      grant = route.request().postDataJSON();
      return route.fulfill({ json: { delivery: "not_configured" } });
    }
    if (path.endsWith("/access")) return route.fulfill({json:{members:grant ? [{userId:"viewer",email:grant.email,role:grant.role}] : []}});
    if (path.endsWith("/preview")) {
      assert.deepEqual(route.request().postDataJSON(), {question:"Group this by week",version:1});
      return route.fulfill({json:{previewId:"draft",report:measure(28)}});
    }
    if (path.endsWith("/apply")) {
      assert.deepEqual(route.request().postDataJSON(), {previewId:"draft",version:1});
      version += 1;
    }
    const response = path.endsWith("shared-reports") ? {reports:[current()]} : {shared:current(),report:measure(version === 1 ? 25 : 28)};
    return route.fulfill({json:response});
  });
  try {
    await page.goto(base+"?reportShared=team-report");
    const reportCard = page.getByRole("region", {name:"Report",exact:true});
    const share = reportCard.getByRole("button", {name:"Share report",exact:true});
    await reportCard.getByRole("heading",{name:"Team purchases"}).waitFor();
    await share.press("Enter");
    assert.equal(await page.getByRole("menuitem",{name:"Export CSV"}).getAttribute("href"),"/api/ask/shared-reports/team-report/export?format=csv&version=1");
    assert.equal(await page.locator(".ask-share-popover").evaluate(el=>getComputedStyle(el).animationName),"none");
    await page.getByRole("menuitem",{name:"Email",exact:true}).click();
    const access = page.getByRole("dialog", {name:"Share report"});
    await access.getByRole("textbox", {name:"Teammate email"}).fill("teammate@example.invalid");
    await access.getByRole("button", {name:"Can view Access"}).click();
    await page.getByRole("option", {name:"Can edit",exact:true}).click();
    await access.getByRole("button", {name:"Send email"}).click();
    await access.getByRole("status").getByText(/Email is unavailable/).waitFor();
    assert.deepEqual(grant,{email:"teammate@example.invalid",role:"edit",notify:true});
    assert.match(await access.getByRole("link",{name:"Open shared report"}).getAttribute("href"),/reportShared=team-report/);
    await access.getByRole("button", {name:"Close details"}).click();

    role = "edit";
    await page.reload();
    await page.getByRole("textbox", {name:"Ask to edit this report"}).fill("Group this by week");
    await page.getByRole("button", {name:"Preview changes"}).click();
    const preview = page.getByRole("dialog", {name:"Preview changes"});
    await preview.getByText("USD 28.00",{exact:true}).waitFor();
    assert.equal(version,1);
    await preview.getByRole("button", {name:"Apply changes"}).click();
    await reportCard.getByText("USD 28.00",{exact:true}).waitFor();
    await share.click();
    assert.equal(await page.getByRole("menuitem",{name:"Email",exact:true}).count(),0);
    await page.keyboard.press("Escape");

    role = "view";
    await page.reload();
    await reportCard.getByText("USD 28.00",{exact:true}).waitFor();
    assert.equal(await page.getByRole("textbox",{name:"Ask to edit this report"}).count(),0);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  } catch (failure) { console.error(await page.locator("body").innerText()); throw failure; } finally { await page.close(); }
});
