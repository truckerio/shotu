import test, {before,after} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {fileURLToPath} from 'node:url';
import {buildSync} from 'esbuild';
import {chromium} from 'playwright';
import {aggregateAskRows,askSourceHref} from './ask-presentation.service.js';
const plan={locationIds:['qa-yard'],currency:'USD',period:{from:'2026-11-01',to:'2026-11-30'},filters:{partId:'oil',supplierId:'supplier'}};
const title='Received purchases';
const report={title,scope:{companyName:'QA',locations:[{id:'qa-yard',name:'QA shop'}],period:plan.period},metrics:[],charts:[],notices:[],sources:[],tables:[]};
function receiptRows(locationIds=plan.locationIds){
 const rows=aggregateAskRows([{id:'receipt',yardId:'qa-yard',yard:'QA shop',day:'2026-11-29',supplier:'QA Supplier',supplierId:'supplier',unit:'USD',value:'20',unknownCount:'0'}],['day','supplier'],'received_value');
 return rows.map(row=>({...row,href:askSourceHref('received_value',{...plan,locationIds},row)}));
}
function setRows(locationIds){report.tables=[{id:'received_value',title,columns:[{id:'yard',label:'Yard'},{id:'value',label:'Amount'}],rows:receiptRows(locationIds)}];}
let server,browser,base,kind='report',calls=[];
const {outputFiles}=buildSync({stdin:{contents:`import '../../components/workorders/legacy-mobile-parts-controls.css';import React from 'react';import{createRoot}from'react-dom/client';import{AskWorkspace}from'./AskWorkspace.jsx';createRoot(document.getElementById('root')).render(<AskWorkspace companyId="co" locationIds={['yard']} locations={[{id:'yard',companyId:'co',name:'Chino'}]}/>);`,resolveDir:fileURLToPath(new URL('../../../../frontend/src/features/ask/',import.meta.url)),loader:'jsx'},bundle:true,write:false,outfile:'/virtual/layout.js',platform:'browser',format:'esm',jsx:'automatic',logLevel:'silent'});
before(async()=>{server=createServer(async(req,res)=>{const url=new URL(req.url,'http://localhost');if(url.pathname.startsWith('/api/ask')){res.setHeader('content-type','application/json');let raw='';for await(const c of req)raw+=c;calls.push({path:url.pathname,body:JSON.parse(raw||'{}')});const result={type:kind,report};let body={};if(url.pathname==='/api/ask/conversations')body={conversations:[{id:'conv',title:'Saved report',companyId:'co'}]};else if(url.pathname==='/api/ask/conversations/conv')body={conversation:{id:'conv',companyId:'co'},messages:[{id:'answer',role:'assistant',text:'Report ready',runId:'run',result}],runs:[{id:'run',conversationId:'conv',status:'complete',result}]};else body={run:{id:'run',conversationId:'conv',status:'complete',result}};res.end(JSON.stringify(body));return;}const asset=outputFiles.find(f=>url.pathname===`/${f.path.split('/').at(-1)}`);res.setHeader('content-type',asset?(url.pathname.endsWith('.css')?'text/css':'text/javascript'):'text/html');res.end(asset?.contents||'<html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/layout.css"></head><body><div id="root"></div><script type="module" src="/layout.js"></script></body></html>');});await new Promise(r=>server.listen(0,'127.0.0.1',r));base=`http://127.0.0.1:${server.address().port}`;browser=await chromium.launch({headless:true});});
after(async()=>{await browser?.close();await new Promise(r=>server.close(r));});
async function open(page){await page.goto(base);if(await page.getByRole('button',{name:'History',exact:true}).count()) await page.getByRole('button',{name:'History',exact:true}).click();await page.getByRole('button',{name:'Saved report',exact:true}).click();await page.getByRole('button',{name:kind==='report'?'View report':'View results',exact:true}).click();}

for(const width of [1440,390])test(`receipt source click retains the selected shop and filters at ${width}px`,async()=>{
 setRows(['qa-yard']);kind='report';
 const page=await browser.newPage({viewport:{width,height:844}});
 try{
  await open(page);
  await page.locator('.ask-report summary').filter({hasText:'View details'}).click();
  const source=page.getByRole('grid').getByRole('link',{name:'All selected yards',exact:true});
  await Promise.all([page.waitForURL(url=>url.searchParams.get('inventorySection')==='reports'),source.click()]);
  const url=new URL(page.url());
  for(const [key,value] of Object.entries({reportLocation:'qa-yard',reportCurrency:'USD',reportFrom:'2026-11-29',reportTo:'2026-11-29',reportPart:'oil',reportSupplier:'supplier'})) assert.equal(url.searchParams.get(key),value,key);
 }finally{await page.close();}
});
test('a multi-yard aggregate has no misleading single-shop receipt link',async()=>{
 setRows(['qa-yard','other-yard']);const page=await browser.newPage({viewport:{width:390,height:844}});
 try{await open(page);await page.locator('.ask-report summary').filter({hasText:'View details'}).click();assert.equal(await page.getByRole('grid').getByRole('link').count(),0);}finally{await page.close();}
});
