import assert from 'node:assert/strict';
import {after,before,test} from 'node:test';
import {createServer} from 'node:http';
import {fileURLToPath} from 'node:url';
import {buildSync} from 'esbuild';
import {chromium} from 'playwright';

const {outputFiles}=buildSync({stdin:{contents:`
import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import {useCreateLocationController} from './useCreateLocationController.js';
let resolveLocations;
const pending=new Promise(resolve=>resolveLocations=resolve);
const request=()=>pending;
const locations={locations:[{location:{id:'chino',name:'Chino'},laborProduct:{productId:'shop-default',name:'Shop default labor',uomCode:'hr'}},{location:{id:'pomona',name:'Pomona'}}]};
const saved={locationId:'chino',laborProduct:{productId:'saved-labor',name:'Saved diagnostic labor',uomCode:'hr'},laborHours:'1',laborPriceSelection:'selling_price',unitNo:'SAVED-TRUCK'};
function App(){
 const [form,setForm]=useState({locationId:'',laborProduct:null,laborHours:'',laborPriceSelection:''});
 const [resets,setResets]=useState(0);
 const controller=useCreateLocationController({actorRole:'office',workspace:'generator',currentForm:form,request,
  onFormPatch:(update,options={})=>setForm(current=>{const {patch,resetDraftBaseline}=typeof update==='function'?update(current):{patch:update,...options};if(resetDraftBaseline)setResets(n=>n+1);return {...current,...patch};})});
 return <><button onClick={async()=>{await Promise.resolve();if(location.search.includes('draft-first')){setForm(saved);resolveLocations(locations);}else{resolveLocations(locations);setForm(saved);}}}>Restore saved draft</button>
 <button onClick={()=>resolveLocations(locations)}>Load locations</button><button onClick={()=>controller.selectLocation('pomona')}>Choose Pomona</button>
 <output aria-label="Current form">{JSON.stringify(form)}</output><output aria-label="Baseline resets">{resets}</output></>;
}
createRoot(document.getElementById('root')).render(<App/>);`,resolveDir:fileURLToPath(new URL('.',import.meta.url)),loader:'jsx'},bundle:true,write:false,format:'esm',platform:'browser',jsx:'automatic',logLevel:'silent'});
let server,browser,base;
before(async()=>{server=createServer((req,res)=>{res.setHeader('content-type',req.url==='/app.js'?'text/javascript':'text/html');res.end(req.url==='/app.js'?outputFiles[0].text:'<!doctype html><div id="root"></div><script type="module" src="/app.js"></script>');});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));base=`http://127.0.0.1:${server.address().port}`;browser=await chromium.launch({headless:true});});
after(async()=>{await browser?.close();await new Promise(resolve=>server?.close(resolve));});

for(const order of ['context-first','draft-first']) test('location loading preserves saved labor and price selection with '+order,async()=>{
 const page=await browser.newPage();
 try{
  await page.goto(base+'?'+order);
  await page.getByRole('button',{name:'Restore saved draft'}).click();
  await page.waitForFunction(()=>JSON.parse(document.querySelector('output').textContent).locationId==='chino');
  const form=JSON.parse(await page.getByLabel('Current form').textContent());
  assert.equal(form.laborProduct?.productId,'saved-labor',JSON.stringify(form));
  assert.equal(form.laborHours,'1');assert.equal(form.laborPriceSelection,'selling_price');
  assert.equal(form.locationName,'Chino');assert.equal(form.unitNo,'SAVED-TRUCK');
  assert.equal(await page.getByLabel('Baseline resets').textContent(),'0');
  await page.getByRole('button',{name:'Choose Pomona'}).click();
  const changed=JSON.parse(await page.getByLabel('Current form').textContent());
  assert.equal(changed.locationId,'pomona');assert.equal(changed.laborProduct,null);
 }finally{await page.close();}
});


test('a fresh Create form still adopts its location labor default and baseline',async()=>{
 const page=await browser.newPage();
 try{
  await page.goto(base);
  await page.getByRole('button',{name:'Load locations'}).click();
  await page.waitForFunction(()=>JSON.parse(document.querySelector('output').textContent).locationId==='chino');
  const form=JSON.parse(await page.getByLabel('Current form').textContent());
  assert.equal(form.laborProduct?.productId,'shop-default');
  assert.equal(form.locationName,'Chino');
  assert.equal(await page.getByLabel('Baseline resets').textContent(),'1');
 }finally{await page.close();}
});
