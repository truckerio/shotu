import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';
import { chromium } from 'playwright';

const companyName = 'QA Regional Fleet Maintenance and Transportation Company';
const locationName = 'QA Southern California Fleet Maintenance and Distribution Center';
const conversation = {
  id: 'long-chat',
  companyId: 'co',
  title: 'Saved maintenance conversation',
  locationIds: ['yard', 'annex'],
  period: { from: '2026-12-01', to: '2026-12-07' },
  currency: 'USD',
};
const messages = Array.from({ length: 24 }, (_, index) => ({
  id: `message-${index}`,
  role: index % 2 === 0 ? 'user' : 'assistant',
  text: `Maintenance note ${index + 1}. Review the selected shop and period for recorded receipt activity, including the part description, quantity, supplier and extended purchase amount.`,
}));

const { outputFiles } = buildSync({ stdin: { contents: `
import React from 'react'; import {createRoot} from 'react-dom/client';
import {ReportsWorkspace} from '../reports/ReportsWorkspace.jsx';
import '../../typography.css'; import '../../styles.css'; import '../office/office.css'; import '../admin/admin.css'; import '../inventory/inventory-workspace.css'; import '../../styles/workspace-consistency.css';
import {PageHeader} from '../../components/layout/PageHeader.jsx'; import {OperationalCollectionPage} from '../../components/operations/OperationalCollectionPage.jsx';
import '../../components/workorders/legacy-mobile-parts-controls.css';
const locations=[{id:'yard',name:${JSON.stringify(locationName)},companyId:'co',companyName:${JSON.stringify(companyName)}},{id:'annex',name:'QA North Annex',companyId:'co',companyName:${JSON.stringify(companyName)}}];
const reports=<ReportsWorkspace locations={locations}/>;
const workspace=<OperationalCollectionPage presentation="embedded" showTitle={false} className="inventory-workspace is-section-root"><div className="inventory-phone-section-navigation"><div className="operational-collection-section-header">Stock　Purchasing　Tasks</div></div><section className="operational-collection-surface inventory-section-surface">{reports}</section></OperationalCollectionPage>;
const adminWorkspace=<OperationalCollectionPage presentation="page" title="Reports" className="inventory-workspace is-section-root"><div className="inventory-phone-section-navigation"><div className="operational-collection-section-header">Stock　Purchasing　Tasks</div></div><section className="operational-collection-surface inventory-section-surface">{reports}</section></OperationalCollectionPage>;
const admin=<main className="admin-shell"><div className="admin-shell-layout"><div className="admin-shell-content">{adminWorkspace}</div></div><nav className="test-bottom-nav admin-mobile-nav">Navigation</nav></main>;
const shell=<main className="prototype mechanic-home office-home workspace-operations is-inventory-workspace"><div className="office-shell"><div className="office-main-content"><PageHeader className="office-collection-page-header" title="Reports"/><section className="office-layout is-drafts"><section className="mechanic-queue-shell office-table-shell is-frameless-collection">{workspace}</section></section></div></div><nav className="test-bottom-nav office-mobile-nav">Navigation</nav></main>;
createRoot(document.getElementById('root')).render(location.search.includes('admin') ? admin : location.search ? shell : <div className="inventory-workspace"><div className="inventory-section-surface">{reports}</div></div>);
`, resolveDir:fileURLToPath(new URL('.',import.meta.url)), loader:'jsx' }, bundle:true, write:false, outfile:'/virtual/layout.js',platform:'browser',format:'esm',jsx:'automatic',logLevel:'silent',define:{'process.env.NODE_ENV':'"test"'} });
let server,browser,base;
before(async()=>{
 server=createServer((req,res)=>{if(req.url.startsWith('/api/')){res.setHeader('content-type','application/json');const path=new URL(req.url,'http://localhost').pathname;
  if(path==='/api/ask/conversations') return res.end(JSON.stringify({conversations:[conversation]}));
  if(path===`/api/ask/conversations/${conversation.id}`) return res.end(JSON.stringify({conversation,messages}));
  return res.end(JSON.stringify({result:null}));
 } const asset=outputFiles.find(file=>req.url===`/${file.path.split('/').at(-1)}`);res.setHeader('content-type',asset?(req.url.endsWith('.css')?'text/css':'text/javascript'):'text/html');res.end(asset?.contents||'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/layout.css"><div id="root"></div><script type="module" src="/layout.js"></script>');});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));base=`http://127.0.0.1:${server.address().port}`;browser=await chromium.launch({headless:true});
});
after(async()=>{await browser?.close();await new Promise(resolve=>server?.close(resolve));});
for(const width of [1440,768,390,320]) test(`Reports Ask occupies available height and keeps composer visible at ${width}px`,async()=>{
 const page=await browser.newPage({viewport:{width,height:900}});
 try{
  await page.goto(base);
  await page.addStyleTag({content:'*{box-sizing:border-box} html,body,#root{margin:0} .inventory-section-surface{height:800px}'});
  await page.getByRole('tab',{name:'Ask'}).click();
  await page.getByLabel('Your question').waitFor();
  const g=await page.evaluate(()=>{const box=s=>document.querySelector(s).getBoundingClientRect().toJSON();return {tab:box('.reports-tab-content'),workspace:box('.ask-workspace'),composer:box('.ask-composer'),input:box('.ask-composer textarea'),send:box('.ask-composer button'),scroll:document.documentElement.scrollWidth};});
  if(width>700){assert.ok(Math.abs(g.workspace.height-g.tab.height)<2,JSON.stringify(g));assert.ok(g.workspace.height>550,JSON.stringify(g));}
  assert.ok(g.composer.bottom<=900 && g.input.width>=120 && g.send.right<=width && g.scroll<=width,JSON.stringify(g));
  const input=page.getByLabel('Your question');
  const send=page.locator('.ask-composer button');
  for(const text of ['', 'Low stock?']){
   await input.fill(text);
   await input.focus();
   assert.deepEqual(await input.evaluate(field=>{
     const icon=field.parentElement.querySelector('button svg').getBoundingClientRect();
     return [icon.width,icon.height,getComputedStyle(field).fontFamily.split(',')[0]];
   }),[20,20,'system-ui']);
   const appearance=await input.evaluate(el=>{
    const bar=el.parentElement, button=bar.querySelector('button');
    const field=getComputedStyle(el), outer=getComputedStyle(bar);
    return {
     outline:field.outlineWidth, shadow:field.boxShadow, border:field.borderWidth,
     focus:outer.borderColor, rounded:parseFloat(outer.borderRadius)>=bar.offsetHeight/2,
     circle:getComputedStyle(button).borderRadius, icon:!!button.querySelector('svg'),
     label:button.textContent.trim(), size:[button.offsetWidth,button.offsetHeight],
    };
   });
   assert.deepEqual(appearance,{
    outline:'0px', shadow:'none', border:'0px', focus:'rgb(0, 113, 227)', rounded:true,
    circle:'50%', icon:true, label:'', size:[44,44],
   });
   assert.equal(await send.isEnabled(),Boolean(text));
  }
  if(width===1440){const rail=await page.locator('.ask-history-rail').boundingBox(), chat=await page.locator('.ask-conversation').boundingBox();assert.ok(rail.x+rail.width<=chat.x+1);}
 }finally{await page.close();}
});

for(const width of [390,320]) test(`Office phone Ask fills the space above navigation at ${width}px`,async()=>{
 const page=await browser.newPage({viewport:{width,height:844}});
 try{
  await page.goto(base+'/?phone');
  await page.addStyleTag({content:'.test-bottom-nav{position:fixed;bottom:0;left:0;right:0;height:58px;background:white;z-index:2}'});
  await page.getByRole('tab',{name:'Ask'}).click();
  const g=await page.evaluate(()=>{const box=s=>document.querySelector(s).getBoundingClientRect().toJSON();return {composer:box('.ask-composer'),nav:box('.test-bottom-nav'),input:box('.ask-composer textarea'),width:document.documentElement.scrollWidth};});
  assert.ok(g.nav.top-g.composer.bottom>=0 && g.nav.top-g.composer.bottom<50,JSON.stringify(g));
  assert.ok(g.input.width>=120 && g.width<=width,JSON.stringify(g));
 }finally{await page.close();}
});

for(const width of [390,320]) test(`Admin phone Ask fills the space above navigation at ${width}px`,async()=>{
 const page=await browser.newPage({viewport:{width,height:844}});
 try{
  await page.goto(base+'/?admin');
  await page.addStyleTag({content:'.test-bottom-nav{position:fixed;bottom:0;left:0;right:0;height:58px;background:white;z-index:2}'});
  await page.getByRole('tab',{name:'Ask'}).click();
  const g=await page.evaluate(()=>{const box=s=>document.querySelector(s).getBoundingClientRect().toJSON();return {composer:box('.ask-composer'),nav:box('.test-bottom-nav'),input:box('.ask-composer textarea'),width:document.documentElement.scrollWidth};});
  assert.ok(g.nav.top-g.composer.bottom>=0 && g.nav.top-g.composer.bottom<70,JSON.stringify(g));
  assert.ok(g.input.width>=120 && g.width<=width,JSON.stringify(g));
 }finally{await page.close();}
});

async function measureChat(page) {
  return page.evaluate(() => {
    const transcript = document.querySelector('.ask-messages');
    const composer = document.querySelector('.ask-composer').getBoundingClientRect();
    const nav = document.querySelector('.test-bottom-nav').getBoundingClientRect();
    const scrollingElement = document.scrollingElement;
    return {
      composerBottom: composer.bottom,
      visibleBottom: nav.height ? nav.top : window.innerHeight,
      viewportHeight: window.innerHeight,
      pageHeight: scrollingElement.scrollHeight,
      pageScroll: scrollingElement.scrollTop,
      transcriptHeight: transcript.clientHeight,
      transcriptContentHeight: transcript.scrollHeight,
    };
  });
}

for (const role of ['Office', 'Admin']) {
  for (const width of [320, 390, 768]) {
    test(`${role} Reports Ask keeps a long saved chat inside the viewport at ${width}px`, async () => {
      const page = await browser.newPage({ viewport: { width, height: 844 } });
      page.setDefaultTimeout(5_000);
      try {
        await page.goto(`${base}/?${role === 'Admin' ? 'admin' : 'phone'}`);
        const reportsTab = page.getByRole('tab', { name: 'Reports' });
        const reportView = page.locator('.reports-view button');
        await reportView.waitFor();
        const previousReportView = await reportView.innerText();

        await page.getByRole('tab', { name: 'Ask' }).click();
        const empty = await measureChat(page);
        const history = page.getByRole('button', { name: 'History', exact: true });
        await history.click();
        await page.getByRole('dialog', { name: 'Conversation history' })
          .getByRole('button', { name: conversation.title }).click();
        await page.getByRole('dialog', { name: 'Conversation history' }).waitFor({ state: 'hidden' });
        const transcript = page.locator('.ask-messages');
        await transcript.getByText(messages.at(-1).text, { exact: true }).waitFor();
        assert.match(await page.getByLabel('Conversation scope').innerText(), /QA North Annex/);

        const loaded = await measureChat(page);
        assert.ok(loaded.composerBottom <= loaded.visibleBottom, JSON.stringify(loaded));
        assert.deepEqual(loaded.pageHeight, empty.pageHeight, JSON.stringify({ empty, loaded }));
        assert.ok(loaded.pageHeight <= loaded.viewportHeight, JSON.stringify(loaded));
        assert.ok(loaded.transcriptHeight > 0 && loaded.transcriptContentHeight > loaded.transcriptHeight, JSON.stringify(loaded));
        assert.ok(await transcript.evaluate(node => {
          node.scrollTop = 0;
          node.scrollTop = 200;
          return node.scrollTop > 0;
        }));
        assert.deepEqual(await measureChat(page), loaded);

        await history.click();
        await page.getByRole('dialog', { name: 'Conversation history' })
          .getByRole('button', { name: 'New chat' }).click();
        await transcript.getByRole('heading', { name: 'What would you like to know?' }).waitFor();
        const reset = await measureChat(page);
        assert.equal(reset.pageHeight, empty.pageHeight);
        assert.ok(reset.composerBottom <= reset.visibleBottom, JSON.stringify(reset));
        await reportsTab.click();
        assert.equal(await reportView.innerText(), previousReportView);
        await page.getByRole('tabpanel', { name: 'Reports' }).waitFor();
      } finally {
        await page.close();
      }
    });
  }
}

for (const width of [1440, 390]) test(`Compact Reports and Ask selector preserves workspace at ${width}px`, async () => {
  const touch = width === 390;
  const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: touch });
  try {
    await page.goto(base);
    await page.addStyleTag({ content: '.inventory-section-surface{height:800px}' });
    const reports = page.getByRole('tab', { name: 'Reports' });
    const ask = page.getByRole('tab', { name: 'Ask' });
    await reports.focus();
    const origin = (await page.locator('.reports-workspace').boundingBox()).y;
    const tabs = await page.getByRole('tablist').boundingBox();
    const toolbar = await page.locator('.reports-toolbar').boundingBox();
    if (touch) await ask.tap();
    else await reports.press('ArrowRight');
    await page.getByLabel('Your question').waitFor();
    const panel = await page.locator('.ask-workspace').boundingBox();
    const metrics = JSON.stringify({ tabs, toolbar, top: panel.y - origin });
    assert.ok(tabs.width <= 140 && tabs.height <= (touch ? 48 : 32), metrics);
    assert.ok(toolbar.y + toolbar.height - origin <= (touch ? 110 : 54), metrics);
    assert.ok(panel.y - origin <= (touch ? 64 : 48), metrics);
    if (touch) {
      for (const tab of [reports, ask]) {
        const box = await tab.boundingBox();
        assert.ok(box.height >= 44 && box.width >= 44);
      }
    }
    await ask.press('ArrowLeft');
    assert.equal(await reports.getAttribute('aria-selected'), 'true');
  } finally {
    await page.close();
  }
});
