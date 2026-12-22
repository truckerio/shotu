import assert from "node:assert/strict";
import { before, after, test } from "node:test";
import { createServer } from "node:http";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import { chromium } from "playwright";

// Render the actual Office route and its production children; APIs use disposable fixtures.
const { outputFiles } = buildSync({ stdin: { contents: `
import React from 'react'; import {createRoot} from 'react-dom/client';
import '../../typography.css'; import '../../styles.css'; import './office.css';
import '../../styles/workspace-consistency.css';
import {OfficeWorkspace} from './OfficeWorkspace.jsx'; import {AskAssistantProvider} from '../../app/AskAssistant.jsx';
const count=Number(new URLSearchParams(location.search).get('qaCount')||0);
const drafts=Array.from({length:count},(_,i)=>({id:'d-'+i,ownerId:'qa',payload:{formData:{unitNo:'DRAFT-'+(i+1),mechanicConcern:'QA repair'}}}));
const actor={id:'qa',role:'office',name:'QA Office',companyId:'qa-company',companyName:'QA company',companyIds:['qa-company']};
createRoot(document.getElementById('root')).render(<AskAssistantProvider actor={actor}><OfficeWorkspace drafts={drafts} actor={actor} inspectionAccess={{canRead:true,canWrite:true}}/></AskAssistantProvider>);
`, resolveDir: fileURLToPath(new URL('.', import.meta.url)), loader:'jsx' }, bundle:true, loader:{'.svg':'dataurl'}, write:false, outfile:'/virtual/office.js', format:'esm', platform:'browser', jsx:'automatic', logLevel:'silent', define:{'process.env.NODE_ENV':'"test"'} });
let server, browser, base, artifacts;
before(async()=>{
 artifacts=await mkdtemp(join(tmpdir(),'office-viewport-'));
 server=createServer(async(req,res)=>{
  const url=new URL(req.url,'http://localhost');
  if(url.pathname.startsWith('/api/')){
   for await(const chunk of req) {};
   const count=Number(req.headers['x-qa-count']||0);
   const workorders=Array.from({length:count},(_,i)=>({id:'wo-'+i,serial:'QA-'+(i+1),unitNumber:'TRUCK-'+(i+1),repairRequest:'Needs shop review',status:'mechanic_done',lifecycle:'mechanic_done',locationName:'QA shop'}));
   const customers=Array.from({length:count},(_,i)=>({id:'c-'+i,name:'Customer '+(i+1),address:'QA address',contacts:[]}));
   let body={};
   if(url.pathname==='/api/office/dashboard')body={done:workorders,open:[],active:[],mechanics:[]};
   if(url.pathname==='/api/customers')body={customers};
   if(url.pathname==='/api/inspections/queue-options')body={locations:[],mechanics:[]};
   if(url.pathname==='/api/inspections')body={items:Array.from({length:Math.min(count,20)},(_,i)=>({id:'i-'+i,inspectionNumber:'INSP-'+(i+1),unitNo:'TRUCK-'+(i+1),unitType:'truck',status:'queued',progress:{completed:0,total:1}})),total:Math.min(count,20),page:1,pageCount:1};
   if(url.pathname.includes('part-requests'))body={items:[],total:0,pageCount:1};
   if(url.pathname==='/api/vehicles/directory')body={items:Array.from({length:count},(_,i)=>({id:'u-'+i,unitNo:'UNIT-'+(i+1),unitType:'truck',tagNames:[]})),total:count,page:1,pageCount:1};
   if(url.pathname==='/api/inspections/i-0')body={inspection:{id:'i-0',inspectionNumber:'INSP-1',unitNo:'TRUCK-1',unitType:'truck',status:'completed',version:1,templateSnapshot:{label:'QA inspection',sections:[{key:'checks',title:'Vehicle checks',items:Array.from({length:50},(_,i)=>({key:'check-'+i,label:'Vehicle check '+(i+1),type:'pass_fail'}))}]},responses:[]}};
   res.setHeader('content-type','application/json');res.end(JSON.stringify(body));return;
  }
  const asset=outputFiles.find(f=>url.pathname==='/'+f.path.split('/').at(-1));
  res.setHeader('content-type',asset?(url.pathname.endsWith('.css')?'text/css':'text/javascript'):'text/html');
  res.end(asset?.contents||'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><link rel="stylesheet" href="/office.css"><script type="module" src="/office.js"></script>');
 });
 await new Promise(r=>server.listen(0,'127.0.0.1',r));base='http://127.0.0.1:'+server.address().port;
 browser=await chromium.launch({headless:true});
});
after(async()=>{await browser?.close();await new Promise(r=>server?.close(r));console.log('Office viewport artifacts: '+artifacts);});
const selectors={workorders:'.office-primary-work-surface',customers:'.office-primary-work-surface',inspections:'.office-inspection-work-surface',units:'.units-workspace .operational-collection-surface',drafts:'.office-layout'};
async function open(mode,size,count=0){
 const page=await browser.newPage({viewport:size,extraHTTPHeaders:{'x-qa-count':String(count)}});
 page.setDefaultTimeout(8000);
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto(base+'/?view='+ (mode==='workorders'?'':mode)+(mode==='inspections'?'&inspectionView=list':'')+'&qaCount='+count);
 await page.locator(selectors[mode]).first().waitFor();
 await page.waitForFunction(()=>!document.body.textContent.includes('Loading workorders')&&!document.body.textContent.includes('Loading customers…'));
 await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
 assert.deepEqual(errors,[]);
 return page;
}
for(const size of [{width:1440,height:900},{width:1024,height:768},{width:1714,height:1210},{width:820,height:600}])
 for(const mode of ['workorders','customers','inspections','units','drafts'])
  for(const count of [0,mode==='inspections'?20:60])
   test(mode+' fills '+size.width+'x'+size.height+' count '+count,async()=>{
    const page=await open(mode,size,count);
    try{
     const geometry=await page.locator(selectors[mode]).first().evaluate(e=>({box:e.getBoundingClientRect().toJSON(),height:innerHeight,width:innerWidth,scrollHeight:document.documentElement.scrollHeight,scrollWidth:document.documentElement.scrollWidth}));
     assert.ok(geometry.scrollHeight<=geometry.height+1,'Outer page grew: '+JSON.stringify(geometry));
     assert.ok(geometry.scrollWidth<=geometry.width+1,'Outer page too wide');
     assert.ok(geometry.box.bottom>=geometry.height-20&&geometry.box.bottom<=geometry.height+1,'Card does not fill window: '+JSON.stringify(geometry));
     if(count&&['workorders','customers','inspections','drafts','units'].includes(mode)){
      const last=page.locator(mode==='workorders'?'.mechanic-work-row':mode==='customers'?'.customers-workspace .operational-collection-row':mode==='drafts'?'.workorder-draft-row':mode==='units'?'.units-row':'.inspection-table .operational-collection-row').last();
      await last.scrollIntoViewIfNeeded();
      const box=await last.boundingBox();assert.ok(box.y>=0&&box.y+box.height<=size.height+1,'Last row clipped');
      assert.equal(await page.evaluate(()=>scrollY),0,'Scrolling row moved document');
     }
     if(size.width===1440&&!count)await page.screenshot({path:join(artifacts,mode+'.png')});
    }finally{await page.close();}
   });
for(const mode of ['workorders','customers','inspections'])test(mode+' preserves phone scrolling',async()=>{
 const page=await open(mode,{width:390,height:844},60);
 try{
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  await page.mouse.wheel(0,1500);await page.waitForFunction(()=>scrollY>0);
 }finally{await page.close();}
});

test('Completed inspection detail reaches its final check and returns to queue',async()=>{
 const page=await open('inspections',{width:1024,height:600},20);
 try{
  await page.locator('.inspection-row').first().click();
  const complete=page.getByText('Vehicle check 50',{exact:true});
  await complete.waitFor();await complete.scrollIntoViewIfNeeded();
  const box=await complete.boundingBox();assert.ok(box.y>=0&&box.y+box.height<=601,'Final checklist item clipped');
  assert.equal(await page.evaluate(()=>scrollY),0);
  await page.getByRole('button',{name:'Back to inspections: QA inspection'}).click();
  await page.getByRole('table',{name:'Inspections',exact:true}).waitFor();
 }finally{await page.close();}
});
test('Inspection create form remains reachable inside desktop frame',async()=>{
 const page=await open('inspections',{width:820,height:600});
 try{
  await page.getByRole('button',{name:'Create inspection',exact:true}).click();
  const cancel=page.getByRole('button',{name:'Cancel',exact:true});
  await cancel.waitFor();await cancel.scrollIntoViewIfNeeded();
  const box=await cancel.boundingBox();assert.ok(box.y>=0&&box.y+box.height<=601,'Form actions clipped');
  assert.equal(await page.evaluate(()=>scrollY),0);
  await cancel.click();await page.getByRole('table',{name:'Inspections',exact:true}).waitFor();
 }finally{await page.close();}
});

for (const width of [320, 390]) test('Floating Ask clears Office mobile navigation at '+width+'px',async()=>{
 const page=await open('workorders',{width,height:844});
 try {const nav=page.getByRole('navigation',{name:'Office workspace'}).filter({visible:true});assert.equal(await nav.getByRole('button',{name:'Ask',exact:true}).count(),0);
 const ask=page.getByRole('button',{name:'Ask',exact:true});await ask.waitFor({timeout:2000});
 const icon=await ask.boundingBox();
 assert.ok(icon.y+icon.height < (await nav.boundingBox()).y);
 const boxes=await nav.locator('button:visible').evaluateAll(buttons=>buttons.map(button=>button.getBoundingClientRect().toJSON()));assert.ok(boxes.every(box=>box.width>=44&&box.height>=44));await ask.click();await page.getByRole('dialog',{name:'Ask assistant'}).waitFor();} finally {await page.close();}
});

for (const width of [390, 1440]) {
  test(`Ask operations links override saved Units only on explicit routes at ${width}px`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 844 } });
    page.setDefaultTimeout(5000);
    try {
      await page.route('**/api/workorder-preferences', route => route.fulfill({
        json: { preferences: { savedFilters: { office: { activeTab: 'units' } } } },
      }));
      for (const [path, expected] of [
        ['/', 'units'],
        ['/?adminView=operations', 'workorders'],
        ['/?adminView=operations&inspectionView=list', 'inspections'],
      ]) {
        await page.goto(base + path, { waitUntil: 'networkidle' });
        assert.ok(await page.locator(selectors[expected]).first().isVisible(), path + ' should show ' + expected);
      }
    } finally {
      await page.close();
    }
  });
}
