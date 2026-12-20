import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';
import { chromium } from 'playwright';

test('global Ask opens without navigating away, restores focus and fits desktop and phone', async () => {
  const {outputFiles}=buildSync({stdin:{contents:`import React from 'react';import{createRoot}from'react-dom/client';import{AskAssistantProvider}from'./AskAssistant.jsx';import{RoleNavigationRail}from'../components/layout/RoleNavigationRail.jsx';createRoot(document.getElementById('root')).render(<AskAssistantProvider actor={{id:"staff",isKiosk:location.search.includes("kiosk")}}><input aria-label="Unsaved repair" defaultValue="Keep this draft"/>{location.search.includes("rail")?<RoleNavigationRail actor={{id:"staff",role:"office",displayName:"QA"}}/>:null}</AskAssistantProvider>);`,resolveDir:fileURLToPath(new URL('.',import.meta.url)),loader:'jsx'},bundle:true,write:false,outfile:'/virtual/launcher.js',platform:'browser',format:'esm',jsx:'automatic',logLevel:'silent'});
  const server=createServer((req,res)=>{if(req.url.startsWith('/api/ask/')){res.setHeader('content-type','application/json');return res.end(JSON.stringify(req.url==='/api/ask/context'?{companies:[{id:'co',name:'QA'}],locations:[{id:'yard',companyId:'co',name:'Chino'}]}:{conversations:[]}));}const asset=outputFiles.find(file=>req.url===`/${file.path.split('/').at(-1)}`);res.setHeader('content-type',asset?(req.url.endsWith('.css')?'text/css':'text/javascript'):'text/html');res.end(asset?.contents||'<html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/launcher.css"></head><body><div id="root"></div><script type="module" src="/launcher.js"></script></body></html>');});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const browser=await chromium.launch({headless:true});
  const base = 'http://127.0.0.1:' + server.address().port;
  try {
    for (const width of [1440, 390]) {
      const page = await browser.newPage({viewport:{width,height:844},hasTouch:width===390});
      page.setDefaultTimeout(4000);
      try {
        await page.addInitScript(()=>localStorage.setItem('workorder.navigation.desktopCollapsed','true'));
        await page.addInitScript(() => {
          window.motion = [];
          document.addEventListener('animationstart', event => {
            if (event.target.matches('.ask-assistant-modal')) window.motion.push(event.animationName);
          });
        });
        await page.goto(base+'/?rail');
        await page.getByLabel('Unsaved repair').fill('Unsubmitted repair');
        const launcher = page.getByRole('button',{name:'Ask',exact:true});
        await launcher.waitFor();
        assert.equal(await launcher.count(),1);
        assert.equal(await page.locator('.role-navigation-rail .ask-assistant-launcher').count(),0);
        const icon = await launcher.boundingBox();
        assert.ok(icon.width>=44 && icon.height>=44 && icon.x+icon.width<=width && icon.x>width-100 && icon.y>690);
        assert.equal(await launcher.locator('svg').count(),1);
        if (width===390) await launcher.tap(); else await launcher.click();
        const dialog = page.getByRole('dialog',{name:'Ask assistant'});
        await dialog.getByLabel('Your question').waitFor();
        await dialog.evaluate(el=>Promise.all(el.closest('.ask-assistant-overlay').getAnimations({subtree:true}).filter(a=>a.effect.getTiming().iterations===1).map(a=>a.finished)));
        const box=await dialog.boundingBox();
        assert.ok(Math.abs(box.x*2+box.width-width)<2 && box.x>=0 && box.y>20 && Math.abs(box.y+box.height-844)<2,JSON.stringify(box));
        assert.equal(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth),true);
        await dialog.getByRole('button',{name:'History'}).click();
        const history = page.getByRole('dialog',{name:'Conversation history'});
        await history.waitFor();
        assert.equal(await history.evaluate(el=>Boolean(el.closest('.secondary-detail-overlay.is-bottom'))),true);
        await history.getByRole('button',{name:'Close history'}).click({timeout:1800});
        await history.waitFor({state:'hidden'});
        await page.waitForFunction(()=>document.activeElement?.textContent==='History');
        await dialog.getByLabel('Your question').waitFor();
        await page.keyboard.press('Escape');
        await dialog.waitFor({state:'hidden'});
        assert.equal(await page.getByLabel('Unsaved repair').inputValue(),'Unsubmitted repair');
        await page.waitForFunction(()=>document.activeElement?.matches('.ask-assistant-launcher'));
        assert.deepEqual(await page.evaluate(()=>window.motion), ['ask-rise','ask-rise']);
        await page.emulateMedia({reducedMotion:'reduce'});
        await launcher.click();
        await dialog.getByLabel('Your question').waitFor();
        await dialog.getByRole('button',{name:'Close',exact:true}).click();
        await dialog.waitFor({state:'hidden'});
        assert.deepEqual(await page.evaluate(()=>window.motion), ['ask-rise','ask-rise']);
        await page.goto(base+'/?kiosk');
        await page.getByLabel('Unsaved repair').waitFor();
        assert.equal(await launcher.count(),0);
      } finally { await page.close(); }
    }
  } finally {await browser.close();await new Promise(resolve=>server.close(resolve));}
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
      assert.equal(await page.getByRole('menuitem', { name: 'Ask', exact: true }).count(), 0);
      await page.keyboard.press('Escape');
      const ask = page.getByRole('button', { name: 'Ask', exact: true });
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
