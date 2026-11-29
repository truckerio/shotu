import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {fileURLToPath} from 'node:url';
import {after,before,test} from 'node:test';
import {buildSync} from 'esbuild';
import {chromium} from 'playwright';

// Render the real workspace, identity editor and receiving controls. Only the
// HTTP data is a fixture; stock ownership and refresh use the production hooks.
const {outputFiles}=buildSync({stdin:{contents:`
import React from 'react';import {createRoot} from 'react-dom/client';
import {InventoryWorkspace} from './InventoryWorkspace.jsx';
createRoot(document.getElementById('root')).render(<InventoryWorkspace actorId='actor'/>);
`,resolveDir:fileURLToPath(new URL('.',import.meta.url)),loader:'jsx'},bundle:true,write:false,outfile:'/virtual/app.js',platform:'browser',format:'esm',jsx:'automatic',logLevel:'silent',define:{'process.env.NODE_ENV':'"test"'}});
let server,browser,base;
let receivingReserved=false;
let quantity=0,version=1,description='Original filter',putAway=false;
const mutations=[];
const shop={id:'shop',name:'Audit Shop',companyId:'company',company_id:'company',canManage:true,canManageCompany:true};
function part(){return {companyId:'company',catalogPartId:'part',partNumber:'AUDIT-FILTER',description,uomCode:'pc',trackingMode:'quantity',version,manufacturer:'',referenceNumbers:[],editableFields:['description','partNumber','manufacturer','category','barcode','referenceNumbers','uomCode','trackingMode'],quantityOnHand:quantity,quantityReserved:0,quantityAvailable:quantity,locationCount:quantity?1:0,issues:[],locations:[{locationId:'shop',locationName:'Audit Shop',quantityOnHand:quantity,quantityReserved:0,quantityAvailable:quantity,issues:[]}]};}
before(async()=>{
 server=createServer(async(req,res)=>{
  const url=new URL(req.url,'http://localhost');
  if(url.pathname.startsWith('/api/')){
   let body='';for await(const chunk of req)body+=chunk;
   if(req.method==='POST')mutations.push({path:url.pathname,body:JSON.parse(body||'{}')});
   let data={prices:{internal:{},selling:{}},purchaseCost:{},purchaseOrders:{}};
   if(url.pathname==='/api/office/template')data={locations:[{location:shop}]};
   else if(url.pathname.endsWith('/browse-locations'))data={locations:[shop]};
   else if(url.pathname==='/api/office/inventory/stock')data={items:[part()],total:1,hasMore:false,counts:{all:1,available:quantity?1:0,out:quantity?0:1,reserved:0}};
   else if(req.method==='PATCH'&&url.pathname.endsWith('/parts/part')){description=JSON.parse(body).description;version++;const {quantityOnHand,quantityReserved,quantityAvailable,locationCount,issues,locations,...identity}=part();data={part:identity};}
   else if(req.method==='POST'&&url.pathname.endsWith('/direct-receipts')){quantity+=5;data={status:'posted',receipt:{id:'receipt',locationName:'Audit Shop',lines:[{quantity:5,uomCode:'pc'}]}};}
   else if(req.method==='POST'&&url.pathname.endsWith('/positions/moves')){putAway=true;data={operation:{id:'move'}};}
   else if(url.pathname.endsWith('/positions'))data={trackingMode:'quantity',uomCode:'pc',positions:[{id:'receiving',positionId:'receiving',code:'SYS-RECEIVING',name:'Receiving',kind:'area',usage:'receiving',systemKey:'receiving',isActive:true,canStore:true,isPickable:true,quantity:putAway?0:quantity,available:putAway||receivingReserved?0:quantity,version:1},{id:'bin',positionId:'bin',code:'BIN-1',name:'Storage',kind:'bin',usage:'storage',isActive:true,canStore:true,isPickable:true,quantity:putAway?quantity:0,available:putAway?quantity:0,version:null}]};
   else if(url.pathname.endsWith('/selling-policy'))data={policy:null,availableBatches:[],locationRates:[]};
   res.setHeader('content-type','application/json');res.end(JSON.stringify(data));return;
  }
  const asset=outputFiles.find(file=>url.pathname===`/${file.path.split('/').at(-1)}`);
  res.setHeader('content-type',asset?(url.pathname.endsWith('.css')?'text/css':'text/javascript'):'text/html');
  res.end(asset?.contents||'<html><head><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>');
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));base=`http://127.0.0.1:${server.address().port}`;
 browser=await chromium.launch({headless:true});
});
after(async()=>{await browser?.close();await new Promise(resolve=>server?.close(resolve));});
test('an open part refreshes its summary after receiving stock following a Details save',async()=>{
 const page=await browser.newPage({viewport:{width:1280,height:1000}});page.setDefaultTimeout(5000);page.on('pageerror',error=>console.error('PAGEERROR',error.message));
 try{
  await page.goto(base);
  await page.locator('[aria-label^="Open details for AUDIT-FILTER"]').click();
  const detail=page.locator('.secondary-detail-dialog');
  await detail.getByRole('button',{name:'Details',exact:true}).click();
  await detail.getByRole('textbox',{name:'Part name',exact:true}).fill('Saved filter');
  await Promise.all([page.waitForResponse(r=>r.url().includes('/inventory/stock?')&&r.url().includes('catalogPartId')),detail.getByRole('button',{name:'Save',exact:true}).click()]);
  await detail.getByRole('button',{name:'Stock',exact:true}).click();
  await detail.getByRole('button',{name:'Add stock',exact:true}).click();
  const arrival=page.getByRole('dialog').last();
  await arrival.getByRole('spinbutton',{name:'Received quantity for line 1'}).fill('5');
  await arrival.getByRole('textbox',{name:'Reason for no purchase order'}).fill('Audit arrival');
  await arrival.getByRole('checkbox',{name:/physically arrived/}).check();
  await arrival.getByRole('button',{name:'Receive stock',exact:true}).click();
  await arrival.getByText('Received 5 pc at Audit Shop.',{exact:true}).waitFor();
  await arrival.getByRole('button',{name:'Done',exact:true}).click();
  await detail.locator('.inventory-part-stock-overview .inventory-detail-metrics').getByText('5 pc',{exact:true}).first().waitFor();
  assert.deepEqual(await detail.locator('.inventory-part-stock-overview .inventory-detail-metrics strong').allTextContents(),['5 pc','5 pc','0 pc']);
  await detail.getByRole('button',{name:'Details',exact:true}).click();
  assert.equal(await detail.getByRole('textbox',{name:'Part name',exact:true}).inputValue(),'Saved filter');
  await detail.getByRole('button',{name:'Stock',exact:true}).click();
  await detail.getByRole('button',{name:/Audit Shop.*available/}).click();
  await detail.getByText('5 pc in receiving · 0 pc ready to pick',{exact:true}).waitFor();
  await detail.getByRole('button',{name:'Put away',exact:true}).click();
  await detail.locator('button[aria-label="Source position"]').click();
  await page.getByRole('option',{name:/SYS-RECEIVING/}).click();
  await detail.locator('button[aria-label="Destination position"]').click();
  await page.getByRole('option',{name:/BIN-1/}).click();
  await detail.getByRole('spinbutton',{name:'Quantity',exact:true}).fill('5');
  await detail.getByRole('button',{name:'Save placement',exact:true}).click();
  await detail.locator('.part-position-list').getByText('BIN-1 · Storage',{exact:true}).waitFor();
  await Promise.all([page.waitForResponse(r=>r.url().endsWith('/parts/part/locations/shop/positions')),detail.getByRole('button',{name:'Back to location',exact:true}).click()]);
  await detail.locator('.inventory-part-location-balance').getByText('5 pc',{exact:true}).first().waitFor();
  assert.equal(await detail.getByText('5 pc in receiving · 0 pc ready to pick',{exact:true}).count(),0);
  const move=mutations.find(entry=>entry.path.endsWith('/positions/moves'));
  assert.equal(move.body.fromPositionId,'receiving');assert.equal(move.body.toPositionId,'bin');assert.equal(move.body.quantity,5);
  assert.equal(quantity,5,'Put-away changes physical location, never adds stock twice');
 }catch(error){console.error((await page.locator('body').innerText()).slice(0,4500));throw error;}finally{await page.close();}
});

test('fully reserved Receiving stock does not offer an unavailable put-away action',async()=>{
 quantity=5;putAway=false;receivingReserved=true;
 const page=await browser.newPage({viewport:{width:1280,height:1000}});
 try {
  await page.goto(base);
  await page.locator('[aria-label^="Open details for AUDIT-FILTER"]').click();
  const detail=page.locator('.secondary-detail-dialog');
  await detail.getByRole('button',{name:'Stock',exact:true}).click();
  await detail.getByRole('button',{name:/Audit Shop.*available/}).click();
  await detail.getByText('5 pc in receiving · 0 pc ready to pick',{exact:true}).waitFor();
  assert.equal(await detail.getByRole('button',{name:'Put away',exact:true}).count(),0);
 }finally{receivingReserved=false;await page.close();}
});
