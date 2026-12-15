import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';
import { chromium } from 'playwright';
const bundle = buildSync({ stdin: { contents: `import React from 'react'; import {createRoot} from 'react-dom/client'; import {ReportChart,ReportSparkline} from './ReportChart.jsx'; import './reports-workspace.css'; const chart={id:'received-purchase-trend:USD',title:'Daily purchases',kind:'line',currency:'USD',points:[{key:'2026-11-01',label:'November 1',value:'0.00',grain:'day',valueStatus:'no_receipts'},{key:'2026-11-02',label:'November 2',value:'1234.5678',grain:'day',valueStatus:'partial'},{key:'2026-11-03',label:'November 3',value:null,grain:'day',valueStatus:'unknown'},{key:'2026-11-04',label:'November 4',value:'25.00',grain:'day',valueStatus:'known'}]}; if (location.search.includes('evidence')) chart.points=chart.points.map(p=>({...p,href:'#receipt-'+p.key})); const action=(_,p)=>document.querySelector('output').textContent=p.key; createRoot(document.getElementById('root')).render(<><ReportChart chart={chart} onPointAction={action}/><ReportSparkline chart={chart} onPointAction={action}/><output/></>);`, resolveDir: fileURLToPath(new URL('.',import.meta.url)),loader:'jsx'},bundle:true,write:false,outfile:'/virtual/chart.js',platform:'browser',format:'esm',jsx:'automatic',logLevel:'silent'}).outputFiles;
let server,browser,base;
before(async()=>{server=createServer((req,res)=>{const asset=bundle.find(f=>req.url==='/'+f.path.split('/').at(-1));res.setHeader('content-type',asset?(req.url.endsWith('.css')?'text/css':'text/javascript'):'text/html');res.end(asset?.contents||'<meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/chart.css"><div id="root"></div><script type="module" src="/chart.js"></script>');});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));base=`http://127.0.0.1:${server.address().port}`;browser=await chromium.launch({headless:true});});
after(async()=>{await browser?.close();await new Promise(resolve=>server?.close(resolve));});
for (const width of [1100,390]) test(`Daily chart hover, keyboard, and tap keep exact prices and unknown gaps at ${width}px`,async()=>{const page=await browser.newPage({viewport:{width,height:700},hasTouch:width===390});try{await page.goto(base);const chart=page.getByRole('slider').first();await chart.waitFor({timeout:2000});await chart.focus();await page.keyboard.press('ArrowRight');assert.match(await page.getByRole('tooltip').textContent(),/November 2.*USD 1,234.5678.*Known prices only/);await page.keyboard.press('Enter');assert.equal(await page.locator('output').textContent(),'');await page.getByRole('button',{name:'View receipts'}).click();assert.equal(await page.locator('output').textContent(),'2026-11-02');await page.keyboard.press('ArrowRight');assert.match(await page.getByRole('tooltip').textContent(),/November 3.*Unknown/);assert.equal(await page.locator('.reports-daily-bars .reports-day-unknown').count(),1,'Unknown day has a distinct unpriced marker');await page.keyboard.press('End');await page.keyboard.press('Space');await page.getByRole('button',{name:'View receipts'}).click();assert.equal(await page.locator('output').textContent(),'2026-11-04');await chart.blur();await page.keyboard.press('Escape');const compact=page.getByRole('slider').last();const box=await compact.boundingBox();await page.mouse.move(box.x+box.width*.35,box.y+box.height/2);assert.match(await page.getByRole('tooltip').textContent(),/November 2.*USD 1,234.5678/);if(width===390)await compact.tap({position:{x:box.width*.35,y:box.height/2}});else await compact.click({position:{x:box.width*.35,y:box.height/2}});assert.equal(await page.locator('output').textContent(),'2026-11-04');await page.getByRole('button',{name:'View receipts'}).click();assert.equal(await page.locator('output').textContent(),'2026-11-02');assert.equal(await page.locator('.reports-daily-bars .reports-day-bar').count(),3);assert.equal(await page.locator('.reports-sparkline .reports-day-bar').count(),3);}finally{await page.close();}});

for (const key of ['Home','End']) test(`Daily tooltip stays inside phone viewport at ${key}`, async () => {
  const page = await browser.newPage({viewport:{width:390,height:700}});
  try {
    await page.goto(base);
    await page.getByRole('slider').first().focus();
    await page.keyboard.press(key);
    const bounds = await page.getByRole('tooltip').boundingBox();
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 390, JSON.stringify(bounds));
  } finally { await page.close(); }
});
test('Price history plot opens its original receipt evidence instead of filtering purchases', async () => {
  const page = await browser.newPage();
  try {
    await page.goto(`${base}/?evidence`);
    await page.getByRole('slider').first().focus();
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    assert.equal(new URL(page.url()).hash, '');
    await page.getByRole('link',{name:'View receipt',exact:true}).click();
    assert.equal(new URL(page.url()).hash, '#receipt-2026-11-04');
    assert.equal(await page.locator('output').textContent(), '');
  } finally { await page.close(); }
});

test('Daily bars preserve every date and use the same values in compact mode', async()=>{
  const page=await browser.newPage({viewport:{width:390,height:800},hasTouch:true});
  try{
    await page.goto(base);
    const full=page.locator('.reports-daily-bars');
    await full.waitFor({timeout:2000});
    assert.equal(await full.locator('.reports-day-bar').count(),3);
    assert.equal(await full.locator('.reports-day-unknown').count(),1);
    assert.equal(await full.locator('path').count(),0);
    const keys=nodes=>nodes.map(n=>n.getAttribute('data-day'));
    assert.deepEqual(await full.locator('[data-day]').evaluateAll(keys),await page.locator('.reports-sparkline [data-day]').evaluateAll(keys));
    const slider=page.getByRole('slider').first();await slider.focus();await page.keyboard.press('ArrowRight');await page.keyboard.press('Enter');
    assert.match(await page.getByRole('tooltip').textContent(),/USD 1,234.5678/);
    await page.getByRole('button',{name:'View receipts'}).click();
    assert.equal(await page.locator('output').textContent(),'2026-11-02');
  }finally{await page.close();}
});

test('hover follows the active date, stays readable and never drills until requested', async()=>{
  const page=await browser.newPage({viewport:{width:1100,height:740}});
  page.setDefaultTimeout(3000);
  try {
    await page.goto(base);
    const bars=page.locator('.reports-time-chart .reports-day-bar');
    const tip=page.getByRole('tooltip');
    await bars.first().hover();
    await tip.waitFor();
    assert.match(await tip.innerText(),/No receipts/);
    const first=await tip.boundingBox();
    await bars.last().hover();
    assert.match(await tip.innerText(),/November 4/);
    assert.ok((await tip.boundingBox()).x>first.x);
    await tip.hover();
    await page.waitForTimeout(260);
    assert.ok(await tip.isVisible());
    await page.keyboard.press('Escape');
    assert.equal(await tip.count(),0);
    assert.equal(await page.locator('output').textContent(),'');
  } finally { await page.close(); }
});

test('immediate keyboard reopen cancels a pending preview close', async()=>{
  const page=await browser.newPage({reducedMotion:'no-preference'});
  page.setDefaultTimeout(2500);
  try {
    await page.goto(base);
    const chart=page.getByRole('slider').first();
    await chart.press('Enter');
    await page.getByRole('button',{name:'Close preview'}).click();
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(200);
    assert.equal(await page.getByRole('button',{name:'Close preview'}).count(),1);
    assert.match(await page.getByRole('tooltip').innerText(),/November 4/);
  } finally { await page.close(); }
});
