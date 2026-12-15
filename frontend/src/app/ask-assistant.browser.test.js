import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';
import { chromium } from 'playwright';

test('global Ask opens without navigating away, restores focus and fits desktop and phone', async () => {
  const {outputFiles}=buildSync({stdin:{contents:`import React from 'react';import{createRoot}from'react-dom/client';import{AskAssistantProvider,AskAssistantButton}from'./AskAssistant.jsx';import{RoleNavigationRail}from'../components/layout/RoleNavigationRail.jsx';createRoot(document.getElementById('root')).render(<AskAssistantProvider actor={{id:'staff'}}><input aria-label="Unsaved repair" defaultValue="Keep this draft"/>{location.search.includes("rail")?<RoleNavigationRail actor={{id:"staff",role:"office",displayName:"QA"}}/>:<AskAssistantButton/>}</AskAssistantProvider>);`,resolveDir:fileURLToPath(new URL('.',import.meta.url)),loader:'jsx'},bundle:true,write:false,outfile:'/virtual/launcher.js',platform:'browser',format:'esm',jsx:'automatic',logLevel:'silent'});
  const server=createServer((req,res)=>{if(req.url.startsWith('/api/ask/')){res.setHeader('content-type','application/json');return res.end(JSON.stringify(req.url==='/api/ask/context'?{companies:[{id:'co',name:'QA'}],locations:[{id:'yard',companyId:'co',name:'Chino'}]}:{conversations:[]}));}const asset=outputFiles.find(file=>req.url===`/${file.path.split('/').at(-1)}`);res.setHeader('content-type',asset?(req.url.endsWith('.css')?'text/css':'text/javascript'):'text/html');res.end(asset?.contents||'<html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/launcher.css"></head><body><div id="root"></div><script type="module" src="/launcher.js"></script></body></html>');});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const browser=await chromium.launch({headless:true});
  try {for(const width of [1440,390]){const page=await browser.newPage({viewport:{width,height:844}});try{await page.goto(`http://127.0.0.1:${server.address().port}`);await page.getByLabel('Unsaved repair').fill('Unsubmitted repair');const launcher=page.getByRole('button',{name:'Ask',exact:true});await launcher.click();await page.getByRole('dialog',{name:'Ask assistant'}).waitFor();await page.getByLabel('Your question').waitFor();const box=await page.getByRole('dialog').boundingBox();assert.ok(box.x>=0&&box.x+box.width<=width+1);await page.keyboard.press('Escape');await page.getByRole('dialog').waitFor({state:'hidden'});assert.equal(await page.getByLabel('Unsaved repair').inputValue(),'Unsubmitted repair');await page.waitForFunction(()=>document.activeElement?.textContent==='Ask');}finally{await page.close();}}const railPage=await browser.newPage({viewport:{width:1440,height:844}});try{await railPage.addInitScript(()=>localStorage.setItem('workorder.navigation.desktopCollapsed','true'));await railPage.goto(`http://127.0.0.1:${server.address().port}/?rail`);const entry=railPage.getByRole('button',{name:'Ask',exact:true});await entry.waitFor();const geometry=await entry.evaluate(element=>{const span=element.querySelector('span');return{height:element.getBoundingClientRect().height,textHeight:span.getBoundingClientRect().height,width:element.getBoundingClientRect().width};});assert.ok(geometry.height<=48&&geometry.textHeight<=24&&geometry.width>=44,JSON.stringify(geometry));}finally{await railPage.close();}}finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
});

test('phone admins can launch company-wide Ask from Locations and Ops without leaving the page', async () => {
  const { outputFiles } = buildSync({
    stdin: {
      contents: `
        import { createRoot } from 'react-dom/client';
        import { AskAssistantProvider } from './AskAssistant.jsx';
        import { AdminWorkspaceShell } from '../features/admin/workspace/AdminWorkspaceShell.jsx';
        import '../features/admin/admin.css';
        const actor = { id:'admin', role:'admin', displayName:'QA', companyMemberships:[{companyId:'co',role:'admin'}] };
        createRoot(document.getElementById('root')).render(
          <AskAssistantProvider actor={actor}>
            <AdminWorkspaceShell actor={actor} view={location.search.slice(1)} state={{}} locations={[]}
              locationDetailProps={{}} inspectionAccess={{}} workorderAccess={{canRead:true}} />
          </AskAssistantProvider>
        );`,
      resolveDir: fileURLToPath(new URL('.', import.meta.url)), loader: 'jsx',
    },
    loader: { '.svg': 'dataurl' }, bundle: true, write: false, outfile: '/virtual/admin.js', platform: 'browser',
    format: 'esm', jsx: 'automatic', logLevel: 'silent',
  });
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    page.setDefaultTimeout(4000);
    await page.route('http://admin.test/**', route => {
      const { pathname } = new URL(route.request().url());
      if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/admin.css"><div id="root"></div><script type="module" src="/admin.js"></script>' });
      const asset = outputFiles.find(file => pathname === '/' + file.path.split('/').at(-1));
      if (asset) return route.fulfill({ contentType: pathname.endsWith('.css') ? 'text/css' : 'text/javascript', body: Buffer.from(asset.contents) });
      if (pathname === '/api/ask/context') return route.fulfill({ json: {
        companies: [{ id: 'co', name: 'QA' }],
        locations: ['Chino', 'Pomona'].map(name => ({ id: name, name, companyId: 'co' })),
      } });
      return route.fulfill({ json: { conversations: [], workorders: [] } });
    });
    for (const view of ['locations', 'operations']) {
      const url = 'http://admin.test/?' + view;
      await page.goto(url);
      const more = page.getByRole('button', { name: 'More admin destinations' });
      await more.tap();
      await page.getByRole('menu', { name: 'More admin destinations' }).waitFor();
      const ask = page.getByRole('menuitem', { name: 'Ask', exact: true });
      assert.equal(await ask.count(), 1, view);
      await ask.tap();
      const dialog = page.getByRole('dialog', { name: 'Ask assistant' });
      await dialog.getByLabel('Your question').waitFor();
      assert.match(await dialog.locator('.ask-context').innerText(), /Chino, Pomona/);
      await dialog.getByRole('button', { name: 'Close', exact: true }).tap();
      await dialog.waitFor({ state: 'hidden' });
      assert.equal(page.url(), url);
    }
  } finally {
    await browser.close();
  }
});
