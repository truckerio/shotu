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
          window.exitOpacity = [];
          document.addEventListener('animationend', event => {
            if (event.target.matches('.ask-assistant-overlay[data-exiting]')) {
              // The shrinking panel can keep the overlay mounted after its fade.
              window.exitOpacity.push(Number(getComputedStyle(event.target).opacity));
            }
          });
          document.addEventListener('animationstart', event => {
            if (event.target.matches('.ask-assistant-modal')) window.motion.push(event.animationName);
          });
        });
        let releaseHistory;
        const pending = new Promise(resolve => { releaseHistory = resolve; });
        await page.route('**/api/ask/conversations?*', async route => {
          await pending;
          await route.fulfill({json:{conversations:[{id:'saved',title:'Saved question'}]}});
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
        const iconShape=()=>launcher.locator(':scope > svg').evaluate(el=>el.innerHTML);
        const chatShape=await iconShape();
        assert.deepEqual(await launcher.evaluate(el=>[getComputedStyle(el).backgroundColor,getComputedStyle(el).color]),
          ['rgb(249, 250, 251)','rgb(0, 113, 227)']);
        if (width===390) await launcher.tap(); else await launcher.click();
        const dialog = page.getByRole('dialog',{name:'Ask assistant'});
        await dialog.getByLabel('Your question').waitFor();
        await dialog.evaluate(el=>Promise.all(el.closest('.ask-assistant-overlay').getAnimations({subtree:true}).filter(a=>a.effect.getTiming().iterations===1).map(a=>a.finished)));
        const box=await dialog.boundingBox();
        assert.ok(Math.abs(box.x+box.width-icon.x-icon.width)<10 && box.x>=0 && box.y>20 && Math.abs(box.y+box.height-icon.y-icon.height)<3,JSON.stringify(box));
        assert.equal(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth),true);
        await dialog.getByRole('button',{name:'History'}).click();
        const history = page.getByRole('dialog',{name:'Conversation history'});
        await history.waitFor();
        assert.equal(await history.evaluate(el=>Boolean(el.closest('.secondary-detail-overlay.is-bottom'))),true);
        const bounds = await history.boundingBox();
        const loading = await history.getByText('Loading conversations…').isVisible();
        const empty = await history.getByText('No conversations yet.').isVisible();
        releaseHistory();
        await history.getByText('Saved question').waitFor();
        assert.deepEqual({centered:Math.abs(bounds.x*2+ bounds.width-width)<2,loading,empty},
          {centered:true,loading:true,empty:false});
        await history.getByRole('button',{name:'Close history'}).click({timeout:1800});
        await history.waitFor({state:'hidden'});
        await page.waitForFunction(()=>document.activeElement?.getAttribute('aria-label')==='History');
        await dialog.getByLabel('Your question').waitFor();
        await page.keyboard.press('Escape');
        await dialog.waitFor({state:'hidden'});
        assert.equal(await page.getByLabel('Unsaved repair').inputValue(),'Unsubmitted repair');
        await page.waitForFunction(()=>document.activeElement?.matches('.ask-assistant-launcher'));
        assert.deepEqual(await page.evaluate(()=>window.motion), ['ask-expand','ask-expand']);
        await launcher.click();
        const minimizeAsk = dialog.getByRole('button',{name:'Minimize Ask'});
        await minimizeAsk.waitFor();
        await dialog.evaluate(el => Promise.all(el.closest('.ask-assistant-modal').getAnimations().map(a => a.finished)));
        if (width===390) await minimizeAsk.tap(); else await minimizeAsk.click();
        await page.locator('.ask-assistant-overlay').waitFor({state:'detached'});
        assert.deepEqual(await page.evaluate(()=>window.exitOpacity),[0,0],
          'Escape and Minimize must keep the backdrop transparent after the fade');
        await page.emulateMedia({reducedMotion:'reduce'});
        await page.clock.install();
        await page.reload();
        await launcher.waitFor();
        await page.route('**/api/ask/conversations?*', route => route.fulfill({status:503,json:{error:'Unavailable'}}),{times:1});
        await launcher.click();
        await dialog.getByLabel('Your question').waitFor();
        await dialog.getByRole('button',{name:'History'}).click();
        await history.getByText('Could not load conversations.').waitFor({timeout:2500});
        await history.getByRole('button',{name:'New conversation'}).click();
        await history.waitFor({state:'hidden'});
        await dialog.getByRole('button',{name:'History'}).click();
        await history.waitFor();
        assert.equal(await history.getByText('Could not load conversations.').isVisible(),true);
        await history.getByRole('button',{name:'Try again'}).click({timeout:1500});
        await history.getByText('Saved question').waitFor({timeout:2000});
        await history.getByRole('button',{name:'Close history'}).click();
        await dialog.getByRole('button',{name:'Minimize Ask',exact:true}).click();
        await dialog.waitFor({state:'hidden'});
        assert.deepEqual(await page.evaluate(()=>window.motion), []);
        await launcher.click();
        const question=dialog.getByLabel('Your question');
        await question.fill('Show overdue inspections');
        const minimize=dialog.getByRole('button',{name:'Minimize Ask'});
        await minimize.click();
        await dialog.waitFor({state:'hidden'});
        await launcher.click();
        assert.equal(await question.inputValue(),'Show overdue inspections');
        // Hold browser time still through all three jobs, including mobile reopen.
        // A busy runner must not determine how many status polls the fixture sees.
        await page.clock.pauseAt(new Date(Date.now()+60000));
        const polls=[];
        page.on('request',request=>{
          const path=new URL(request.url()).pathname;
          if (request.method()==='GET' && path.startsWith('/api/ask/runs/')) polls.push(path.split('/').at(-1));
        });
        let sends=0, done=false;
        const completePoll=async id=>{
          assert.equal(polls.length,sends-1);
          done=true;
          await Promise.all([
            page.waitForRequest('**/api/ask/runs/'+id),
            page.clock.fastForward(1000),
          ]);
          assert.equal(polls.at(-1),id);
        };
        const run=()=>({id:['job','reportJob','unavailableJob'][sends-1],conversationId:'thread',status:!done?'working':sends===3?'partially_complete':'complete'});
        await page.route('**/api/ask/conversations', r=>r.fulfill({json:{conversation:{id:'thread',companyId:'co'}}}));
        await page.route('**/api/ask/conversations/thread/messages', r=>{
          sends++;
          return r.fulfill({json:{run:run()}});
        });
        await page.route('**/api/ask/conversations/thread', r=>r.fulfill({json:{conversation:{id:'thread',companyId:'co'},runs:[run()],messages:done?[sends===3
          ? {id:'u',runId:'unavailableJob',role:'assistant',text:'Unavailable',result:{type:'unavailable'}}
          : sends===1
          ? {id:'a',runId:'job',role:'assistant',text:'Three inspections due'}
          : {id:'report',runId:'reportJob',role:'assistant',text:'Inspection summary',result:{type:'report',report:{title:'Due inspections',scope:{locations:[{name:'Chino shop'}],period:{from:'2026-12-01',to:'2026-12-31'}},metrics:[{id:'inspection_due_count',label:'Due inspections',value:'7',unit:'inspections'}],tables:[],charts:[]}}}]:[]}}));
        await page.route('**/api/ask/runs/job', r=>r.fulfill({json:{run:run()}}));
        const actions=[];
        for(const action of ['pause','resume']) {
          await page.route('**/api/ask/runs/job/'+action,route=>{
            actions.push([route.request().method(),action]);
            return route.fulfill({json:{run:{...run(),status:action==='pause'?'paused':'working'}}});
          });
        }
        await question.press('Enter');
        const composer=dialog.locator('.ask-composer');
        const pause=composer.getByRole('button',{name:'Pause',exact:true});
        const resume=composer.getByRole('button',{name:'Resume',exact:true});
        await pause.waitFor();
        assert.equal(await dialog.getByRole('button',{name:'Cancel'}).count(),0);
        await dialog.locator('.ask-activity').waitFor();
        const pauseBounds=await pause.boundingBox();
        assert.ok(pauseBounds.width>=44 && pauseBounds.height>=44);
        if (width===390) await pause.tap(); else await pause.click();
        await resume.waitFor();
        await dialog.getByText('Paused',{exact:true}).waitFor();
        assert.deepEqual(await resume.boundingBox(),pauseBounds);
        await question.fill('My next question');
        await question.press('Enter');
        await page.clock.fastForward(5000);
        assert.equal(sends,1);
        assert.deepEqual(polls,[]);
        await minimize.click();
        await dialog.waitFor({state:'hidden'});
        assert.equal(await launcher.getAttribute('title'),'Ask paused');
        assert.equal(await launcher.locator('.ask-activity,.ask-ready').count(),0);
        await launcher.click();
        assert.equal(await question.inputValue(),'My next question');
        if(width===390) await resume.tap(); else await resume.click();
        await pause.waitFor();
        assert.deepEqual(actions,[['POST','pause'],['POST','resume']]);
        await dialog.locator('.ask-activity').waitFor();
        await minimize.click();
        await dialog.waitFor({state:'hidden'});
        await launcher.locator('.ask-activity').waitFor();
        assert.equal(await launcher.getAttribute('aria-busy'),'true');
        assert.equal(await launcher.locator('svg').count(),0);
        assert.equal(await launcher.locator('.ask-activity').evaluate(el=>getComputedStyle(el).color),'rgb(0, 113, 227)');
        await page.evaluate(()=>history.pushState({},'', '?workorder=24681357-aaaa-4bbb-8ccc-123456789012'));
        if (width===390) {
          await launcher.click();
          await dialog.getByRole('button',{name:'Pause',exact:true}).waitFor();
          await minimize.click();
          await dialog.waitFor({state:'hidden'});
        }
        let finish;
        const delayed=new Promise(resolve=>{finish=resolve;});
        await page.route('**/api/ask/conversations/thread', async r=>{
          await delayed;
          if (width===390) return r.fulfill({status:503,json:{error:{message:'Chat refresh failed'}}});
          return r.fallback();
        },{times:1});
        const refresh=page.waitForRequest('**/api/ask/conversations/thread');
        await Promise.all([completePoll('job'),refresh]);
        // Let two animation frames render while the answer is still withheld.
        await page.clock.runFor(48);
        const pendingAnswer=await launcher.getAttribute('aria-busy');
        finish();
        assert.equal(pendingAnswer,'true');
        await launcher.locator('.ask-activity').waitFor({state:'detached'});
        const badge=launcher.locator('.ask-ready');
        assert.equal(await badge.isVisible(),width===1440);
        if (width===1440) assert.match(await launcher.getAttribute('title'),/Answer ready/);
        await launcher.click();
        if (width===390) await dialog.getByRole('button',{name:'Try again'}).click();
        await dialog.getByText('Three inspections due').waitFor();
        assert.equal(await dialog.getByRole('link',{name:'Open report'}).count(),0);
        await minimize.click();
        await dialog.waitFor({state:'hidden'});
        assert.equal(await badge.count(),0);
        assert.equal(await iconShape(),chatShape);
        await launcher.click();
        assert.equal(sends,1);
        done=false;
        await page.route('**/api/ask/runs/reportJob', r=>r.fulfill({json:{run:run()}}));
        await question.fill('Which inspections are due by vehicle in December?');
        await question.press('Enter');
        await dialog.getByRole('button',{name:'Pause',exact:true}).waitFor();
        await minimize.click();
        await dialog.waitFor({state:'hidden'});
        assert.equal(await badge.count(),0);
        await completePoll('reportJob');
        await badge.waitFor();
        assert.equal(await badge.evaluate(el=>el.childElementCount),0);
        assert.equal(await badge.evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(6, 154, 93)');
        assert.notEqual(await iconShape(),chatShape);
        assert.equal(await launcher.locator(':scope > svg').count(),1);
        assert.match(await launcher.getAttribute('title'),/Report ready/);
        if (width===390) await badge.tap(); else await badge.click();
        await dialog.locator('.ask-inline-summary').filter({hasText:/7 inspections/}).waitFor();
        assert.equal(await dialog.locator('.ask-report-pane').count(),0);
        await dialog.locator('.ask-messages').getByText('Chino shop · 2026-12-01 – 2026-12-31',{exact:true}).waitFor();
        await dialog.getByRole('link',{name:'Open report'}).click();
        await dialog.getByText('Due inspections',{exact:true}).first().waitFor();
        await dialog.getByRole('button',{name:'Back to conversation'}).click();
        await minimize.click();
        await dialog.waitFor({state:'hidden'});
        assert.equal(await badge.count(),0);
        assert.equal(await iconShape(),chatShape);
        await launcher.click();
        done=false;
        await page.route('**/api/ask/runs/unavailableJob', r=>r.fulfill({json:{run:run()}}));
        await question.fill('Check another vehicle');
        await question.press('Enter');
        await dialog.getByRole('button',{name:'Pause',exact:true}).waitFor();
        await minimize.click();
        await dialog.waitFor({state:'hidden'});
        await launcher.locator('.ask-activity').waitFor();
        await completePoll('unavailableJob');
        await launcher.locator('.ask-activity').waitFor({state:'detached'});
        assert.equal(await badge.count(),0);
        assert.equal(await iconShape(),chatShape);
        await launcher.click();
        await dialog.getByText('Unavailable',{exact:true}).waitFor();
        await page.clock.resume();
        await page.route('**/api/ask/conversations/saved', r=>r.fulfill({json:{
          conversation:{id:'saved',companyId:'co'},
          messages:['first','second'].map(id=>({id,role:'assistant',text:id,runId:id,result:{type:'report',report:{title:id+' report',metrics:[],tables:[],charts:[]}}}))
        }}));
        await dialog.getByRole('button',{name:'History'}).click();
        await history.getByText('Saved question').click();
        const link=dialog.getByRole('link',{name:'Open report'}).first();
        const url=await link.evaluate(a=>a.href);
        await link.click();
        await dialog.getByText('first report',{exact:true}).first().waitFor();
        await dialog.getByRole('button',{name:'Back to conversation'}).click();
        await page.goto(url);
        await dialog.getByText('first report',{exact:true}).first().waitFor();
        assert.deepEqual(polls,['job','reportJob','unavailableJob']);
        assert.equal(sends,3);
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
        import '../typography.css';
        import '../styles.css';
        import '../features/admin/admin.css';
        import '../styles/workspace-consistency.css';
        const actor = { id:'admin', role:'admin', displayName:'QA', companyMemberships:[{companyId:'co',role:'admin'}] };
        createRoot(document.getElementById('root')).render(
          <AskAssistantProvider actor={actor}>
            <AdminWorkspaceShell actor={actor} view={location.search.slice(1)} state={{}}
              locations={location.search === '?operations' ? [{id:'yard',name:'Chino',companyId:'co'}] : []}
              onCreateWorkorder={() => {}}
              locationDetailProps={{}} inspectionAccess={{canRead:true,canWrite:true}} workorderAccess={{canRead:true,canWrite:true}} />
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
      if (pathname === '/api/admin/business-setup') return route.fulfill({ json: {setup:{status:'pending'}} });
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
      assert.equal(await dialog.locator('.ask-context').getAttribute('title'), 'Chino, Pomona');
      assert.equal(await dialog.locator('.ask-context').innerText(), '2 yards');
      await dialog.getByRole('button', { name: 'Minimize Ask', exact: true }).tap();
      await dialog.waitFor({ state: 'hidden' });
      assert.equal(page.url(), url);
    }
    const setup = page.getByRole('button', { name: 'Finish business setup' });
    await setup.waitFor();
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      const title = page.getByRole('heading', { name: 'Workorders', exact: true });
      const lines = await title.evaluate(el => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return range.getClientRects().length;
      });
      assert.equal(lines, 1, 'Workorders stays on one line at ' + width);
      const toolbar = page.locator('.operations-toolbar-with-queue');
      const queue = toolbar.locator('.workorder-queue-filter button');
      const search = toolbar.getByRole('searchbox');
      const card = await page.locator('.operations-workspace').boundingBox();
      for (const field of [queue, search]) {
        const rect = await field.boundingBox();
        assert.ok(rect && rect.x >= card.x && rect.x + rect.width <= card.x + card.width &&
          rect.x + rect.width <= width, 'Field fits the card at ' + width + ': ' + JSON.stringify(rect));
      }
      const queueBox = await queue.boundingBox();
      assert.ok(queueBox.height >= 44);
      assert.ok(Math.abs(queueBox.width - (await search.boundingBox()).width) < 1);
      await queue.tap();
      const option = page.getByRole('option', { name: width === 390 ? /^Active\b/ : /^All\b/ });
      const optionBox = await option.boundingBox();
      assert.ok(optionBox.x >= 0 && optionBox.x + optionBox.width <= width);
      await option.tap();
      await page.getByRole('listbox').waitFor({state:'hidden'});
      assert.match(await queue.innerText(), width === 390 ? /^Active\b/ : /^All\b/);
      for (const name of ['Finish business setup', 'Create', 'Open profile menu']) {
        const button = page.locator('.admin-operations-content > header').getByRole('button', { name, exact: true });
        const box = await button.boundingBox();
        assert.ok(box && box.height >= 44 && box.x >= 0 && box.x + box.width <= width, name);
        await button.tap({ trial: true });
      }
    }
    await setup.tap();
    await page.waitForURL(url => url.searchParams.get('commercialCompany') === 'co');
  } finally {
    await browser.close();
  }
});

test('floating Ask keeps controls aligned and routes a typed yard across authorized companies', async () => {
  const {outputFiles} = buildSync({
    stdin: {
      contents: `
        import { createRoot } from 'react-dom/client';
        import '../typography.css';
        import '../styles.css';
        import '../styles/workspace-consistency.css';
        import { AskAssistantProvider } from './AskAssistant.jsx';
        createRoot(document.getElementById('root')).render(<AskAssistantProvider actor={{id:'staff'}} />);
      `,
      resolveDir:fileURLToPath(new URL('.',import.meta.url)),loader:'jsx',
    },
    loader:{'.svg':'dataurl'}, bundle:true, write:false, outfile:'/virtual/ask.js', platform:'browser', format:'esm', jsx:'automatic', logLevel:'silent',
  });
  const browser=await chromium.launch();
  try {
    for(const width of [1440,390,320]){
      const page=await browser.newPage({viewport:{width,height:width===320?568:844},hasTouch:width<500,isMobile:width<500});
      page.setDefaultTimeout(4500);
      const created=[], sent=[];
      const companies=[{id:'west',name:'Default Company'},{id:'east',name:'East Fleet'}];
      const locations=['AZ yard','Chino shop','IN Yard','NJ Yard','Pomona shop','QA Legacy Company Fix 1128','TN Yard','TX yard','Central yard'].map((name,i)=>({id:'w'+i,name,companyId:'west',companyName:'Default Company'}));
      locations.push({id:'e1',name:'Boston Yard',companyId:'east',companyName:'East Fleet'},{id:'e2',name:'Central yard',companyId:'east',companyName:'East Fleet'});
      await page.route('http://localhost/**',route=>{
        const req=route.request(), url=new URL(req.url()), path=url.pathname;
        const json=value=>route.fulfill({json:value});
        if(path==='/')return route.fulfill({contentType:'text/html',body:'<meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/ask.css"><div id="root"></div><script type="module" src="/ask.js"></script>'});
        const asset=outputFiles.find(f=>path==='/'+f.path.split('/').at(-1));
        if(asset)return route.fulfill({contentType:path.endsWith('.css')?'text/css':'text/javascript',body:Buffer.from(asset.contents)});
        if(path==='/api/ask/context')return json({companies,locations});
        if(path==='/api/ask/conversations' && req.method()==='POST'){
          created.push(req.postDataJSON());
          return json({conversation:{...created.at(-1),id:'thread'}});
        }
        if(path.endsWith('/thread/messages')){
          sent.push(req.postDataJSON().text);
          return json({run:{id:'r',status:'complete',conversationId:'thread'}});
        }
        if(path.endsWith('/old'))return json({conversation:{id:'old',companyId:'west'},messages:[{id:'prior',role:'assistant',text:'Earlier result'}]});
        if(path.endsWith('/thread'))return json({conversation:{...created.at(-1),id:'thread'},messages:[{id:'reply',role:'assistant',text:'Three inspections due'}]});
        return json({conversations:url.searchParams.get('companyId')==='west'?[{id:'old',companyId:'west',title:'Earlier question'}]:[]});
      });
      await page.goto('http://localhost/');
      await page.getByRole('button',{name:'Ask',exact:true}).click();
      const dialog=page.getByRole('dialog',{name:'Ask assistant'});
      const input=dialog.getByLabel('Your question');
      await input.waitFor();
      await dialog.evaluate(el=>Promise.all(el.closest('.ask-assistant-overlay').getAnimations({subtree:true}).filter(a=>a.effect.getTiming().iterations===1).map(a=>a.finished)));
      assert.equal(await dialog.getByLabel('Company',{exact:true}).count(),0);
      assert.doesNotMatch(await dialog.innerText(),/QA Legacy|Chino shop, IN Yard/);
      const buttons=await Promise.all(['History','New conversation','Minimize Ask'].map(name=>dialog.getByRole('button',{name,exact:true}).boundingBox()));
      assert.ok(buttons.every((b,i)=>b.width>=44 && b.height>=44 && Math.abs(b.y-buttons[0].y)<2 && (!i || b.x>=buttons[i-1].x+buttons[i-1].width-1)),JSON.stringify(buttons));
      assert.equal(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth),true);
      if (width<500) await input.tap(); else await input.click();
      assert.deepEqual(await input.evaluate(field=>{
        const icon=field.parentElement.querySelector('button svg').getBoundingClientRect();
        return [icon.width,icon.height,getComputedStyle(field).fontFamily.split(',')[0]];
      }),[20,20,'system-ui']);
      assert.deepEqual(await input.evaluate(field=>{
        const inner=getComputedStyle(field);
        const bar=getComputedStyle(field.parentElement);
        return [field.matches(':focus'),inner.boxShadow,inner.outlineStyle,inner.borderTopWidth,bar.borderTopColor];
      }),[true,'none','none','0px','rgb(0, 113, 227)'],'Only the rounded Ask bar should indicate focus');
      await dialog.getByRole('button',{name:/inspections are due/i}).click();
      assert.match(await input.inputValue(),/inspections/i);
      assert.equal(created.length,0);
      await input.fill('Which inspections are due at Central yard?');
      await input.press('Enter');
      await dialog.getByText(/more than one company/i).waitFor();
      assert.equal(created.length,0);
      const question='Which inspections are due at Boston yard?';
      await input.fill(question);
      await input.press('Enter');
      await dialog.getByText('Three inspections due').waitFor();
      assert.deepEqual(created.map(x=>[x.companyId,x.locationIds]),[['east',['e1']]]);
      assert.deepEqual(sent,[question]);
      assert.match(await dialog.locator('.ask-context').innerText(),/Boston Yard/);
      await dialog.getByRole('button',{name:'History'}).click();
      await page.getByText(/Earlier question/).click();
      await dialog.getByText('Earlier result').waitFor();
      assert.equal(sent.length,1);
      await dialog.getByRole('button',{name:'New conversation'}).click();
      await input.fill('Compare Boston Yard and Chino shop');
      await input.press('Enter');
      await dialog.getByText('Ask about one company at a time.').waitFor();
      assert.equal(created.length,1);
      await input.fill('Which inspections are due in AZ yard?');
      await input.press('Enter');
      await dialog.getByText('Three inspections due').waitFor();
      assert.deepEqual(created.at(-1).locationIds,['w0']);
      await dialog.getByRole('button',{name:'New conversation'}).click();
      await input.fill('Show purchases from supplier Boston Supply');
      await input.press('Enter');
      await dialog.getByText('Three inspections due').waitFor();
      assert.equal(created.at(-1).companyId,'west');
      assert.deepEqual(created.at(-1).locationIds,locations.filter(l=>l.companyId==='west').map(l=>l.id));
      await dialog.getByRole('button',{name:'New conversation'}).click();
      await input.fill('Show inspections at Central yard for East Fleet');
      await input.press('Enter');
      await dialog.getByText('Three inspections due').waitFor();
      assert.deepEqual(created.at(-1).locationIds,['e2']);
      await page.close();
    }
  } finally { await browser.close(); }
});
