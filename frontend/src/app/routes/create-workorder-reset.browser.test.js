import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import { chromium } from "playwright";

const { outputFiles } = buildSync({
  stdin: {
    contents: `import React,{useRef,useState}from 'react';import{createRoot}from 'react-dom/client';
      import{useRoleRouteNavigation}from './useRoleRouteNavigation.js';
      function App(){
        const actor={role:'office',name:'QA Office',locationIds:['shop-1']};
        const [form,setForm]=useState({locationId:'shop-1',locationName:'QA Shop',headerTitle:'QA SHOP WORKORDER',unitNo:'DONE-1',unitType:'Truck',parts:[{partNo:'FILTER',qty:'1'}],servicePresetApplication:{applicationId:'application-1',versionId:'preventive-v1',label:'Preventive service',instructions:'Inspect and replace filters.'}});
        const [workspace,setWorkspace]=useState('operations'); const [activeWorkorder,setActiveWorkorder]=useState({workorder:{id:'closed-1'}}); const createInitialDatesRef=useRef({});
        const navigation=useRoleRouteNavigation({activeWorkorder,actor,createInitialDatesRef,createMode:'admin',draftMeaningful:false,resetVehicleLookup(){},setActiveWorkorder,setCreateAssignment(){},setCreateErrors(){},setCreateState(){},setDetailSource(){},setDraftLeaveBusy(){},setDraftLeaveOpen(){},setForm,setMode(){},setPreviewPanelOpen(){},setResumedDraft(){},setWorkspace,workorderDraft:{reset(){}},workspace});
        return <main><p aria-label="Workspace">{workspace === 'operations' ? 'Operations' : 'Create workorder'}</p><button onClick={()=>navigation.openCreateWorkspace()}>Create workorder</button><output aria-label="Create form">{JSON.stringify(form)}</output></main>;
      }createRoot(document.getElementById('root')).render(<App/>);`,
    resolveDir: fileURLToPath(new URL('.', import.meta.url)), loader: 'jsx',
  },
  bundle: true, write: false, outfile: '/virtual/create-reset.js', platform: 'browser', format: 'esm', jsx: 'automatic', logLevel: 'silent',
});

let server, browser, base;
before(async () => {
  server = createServer((req, res) => {
    const file = outputFiles.find((entry) => req.url === `/${entry.path.split('/').at(-1)}`);
    res.setHeader('content-type', file ? 'text/javascript' : 'text/html');
    res.end(file?.contents || '<div id="root"></div><script type="module" src="/create-reset.js"></script>');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ headless: true });
});
after(async () => { await browser?.close(); await new Promise((resolve) => server.close(resolve)); });

test('Operations Create starts a fresh SPA draft after a preset-applied Workorder', async () => {
  const page = await browser.newPage();
  try {
    page.setDefaultTimeout(5_000);
    await page.goto(base);
    await page.locator('p[aria-label="Workspace"]').filter({ hasText: 'Operations' }).waitFor();
    assert.equal(JSON.parse(await page.getByLabel('Create form').textContent()).servicePresetApplication.label, 'Preventive service');

    await page.getByRole('button', { name: 'Create workorder', exact: true }).click();
    await page.locator('p[aria-label="Workspace"]').filter({ hasText: 'Create workorder' }).waitFor();
    const form = JSON.parse(await page.getByLabel('Create form').textContent());
    assert.equal(form.servicePresetApplication, null);
    assert.equal(form.unitNo, '');
    assert.deepEqual(form.parts.map((part) => part.partNo), ['', '', '']);
    assert.equal(form.locationId, 'shop-1');
    assert.equal(form.headerTitle, 'QA SHOP WORKORDER');
  } finally { await page.close(); }
});
