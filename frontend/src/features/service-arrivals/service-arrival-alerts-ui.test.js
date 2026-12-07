import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';
import { chromium } from 'playwright';
const {outputFiles}=buildSync({stdin:{contents:`import React,{useState} from 'react';import{createRoot}from'react-dom/client';import{ServiceArrivalAlerts}from './ServiceArrivalAlerts.jsx';function App(){const[c,set]=useState('first');return <><button onClick={()=>set('second')}>Change company</button><ServiceArrivalAlerts companyId={c} onReview={a=>document.querySelector('#result').textContent=a.sourceWorkorderId}/><div id="result"/></>};createRoot(document.getElementById('root')).render(<App/>);`,resolveDir:fileURLToPath(new URL('.',import.meta.url)),loader:'jsx'},bundle:true,write:false,outfile:'/virtual/app.js',platform:'browser',format:'esm',jsx:'automatic',logLevel:'silent',define:{'process.env.NODE_ENV':'"test"'}});
test('alerts review the authorized workorder and reset when company changes',async()=>{
 const server=createServer((req,res)=>{ if(req.url.startsWith('/api/')){res.setHeader('content-type','application/json');const company=new URL(req.url,'http://local').searchParams.get('companyId');res.end(JSON.stringify({alerts:company==='first'?[{id:'a',unitName:'QA UNIT',description:'Check brakes',kind:'presence',sourceWorkorderId:'wo-source'}]:[]}));}else if(req.url==='/app.js'){res.setHeader('content-type','text/javascript');res.end(outputFiles.find(f=>f.path.endsWith('/app.js')).contents);}else{res.setHeader('content-type','text/html');res.end('<div id="root"></div><script type="module" src="/app.js"></script>');}});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const browser=await chromium.launch({headless:true});
 try{const page=await browser.newPage();page.setDefaultTimeout(3000);await page.goto(`http://127.0.0.1:${server.address().port}`);await page.getByText(/QA UNIT/).waitFor();assert.equal(await page.getByRole('button',{name:'Dismiss'}).count(),0);await page.getByRole('button',{name:'Review work'}).click();assert.equal(await page.locator('#result').textContent(),'wo-source');await page.getByRole('button',{name:'Change company'}).click();assert.equal(await page.getByText(/QA UNIT/).count(),0);}finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
});
