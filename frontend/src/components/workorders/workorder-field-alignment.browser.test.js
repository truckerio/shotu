import assert from "node:assert/strict";
import { createServer } from "node:http";
import { before, after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import { chromium } from "playwright";

// Render production modules and CSS, rather than reproducing their markup.
const { outputFiles } = buildSync({
  stdin: { resolveDir: fileURLToPath(new URL(".", import.meta.url)), loader: "jsx", contents: `
    import React,{useState} from 'react'; import {createRoot} from 'react-dom/client';
    import '../../styles.css'; import '../../typography.css'; import '../../styles/workspace-consistency.css';
    import '../../features/create-workorder/create-workorder-page.css';
    import '../../features/create-workorder/mobile-create-design.css';
    import {WorkorderPresentationContext} from './WorkorderObjectPage.jsx';
    import {WorkorderFormLayout} from './WorkorderFormLayout.jsx';
    import {CreateScheduleModule} from '../../features/workorder-modules/schedule/CreateScheduleModule.jsx';
    import {WorkorderScheduleModule} from '../../features/workorder-modules/schedule/WorkorderScheduleModule.jsx';
    import {CreateAssignmentModule} from '../../features/workorder-modules/assignment/CreateAssignmentModule.jsx';
    import {WorkorderAssignmentModule} from '../../features/workorder-modules/assignment/WorkorderAssignmentModule.jsx';
    import {CreateUnitModule} from '../../features/workorder-modules/unit/CreateUnitModule.jsx';
    import {CreateConcernModule} from '../../features/workorder-modules/work/CreateConcernModule.jsx';
    import {WorkorderLocationModule} from '../../features/workorder-modules/location/WorkorderLocationModule.jsx';
    import {CreateLocationModule} from '../../features/workorder-modules/location/CreateLocationModule.jsx';
    import {CustomerDirectoryField} from '../../features/create-workorder/CustomerDirectoryField.jsx';
    import {WorkorderUnitModule} from '../../features/workorder-modules/unit/WorkorderUnitModule.jsx';
    import {WorkorderConcernModule} from '../../features/workorder-modules/work/WorkorderConcernModule.jsx';
    function App(){
      const mode=new URLSearchParams(location.search).get('mode')||'create';
      const [form,setForm]=useState({unitNo:'G2021',customerCompanyName:'SPG Transportation Inc',mechanicConcern:'inspection',locationId:'chino',workStartDate:'2026-12-01',workEndDate:'2026-12-01'});
      const [assignment,setAssignment]=useState({mechanicUserIds:[],reason:''});
      const mechanics=[{id:'qa-mechanic',name:'QA Mechanic'},{id:'qa-long-name',name:'QA Mechanic With A Longer Name'}];
      const change=(key,value)=>setForm(f=>({...f,[key]:value}));
      const vehicle={id:'qa-g2021',unit_no:'G2021',unit_type:'Truck',tag_names:['SPG Transportation Inc']};
      const shared={access:'write',presentation:'one-page',form,onChange:change};
      const directory=<CustomerDirectoryField customerCompanyName={form.customerCompanyName} onNameChange={v=>change('customerCompanyName',v)} suggestions={vehicle.tag_names} showApprovalControl={false}/>;
      const locationProps={access:'read',presentation:'one-page',embedded:true,location:{id:'chino',name:'Chino shop'}};
      const unit=mode==='detail'?<WorkorderUnitModule {...shared} activeWorkorder={{allowedActions:{update:true},workorder:{id:'qa'}}} onFieldChange={change} selectedVehicle={vehicle}/>:<CreateUnitModule {...shared} customerControl={mode==='directory'?directory:null} selectedVehicle={vehicle} vehicleLookup={{results:[vehicle]}} onUnitChange={v=>change('unitNo',v)} onVehicleSelect={v=>change('unitNo',v.unit_no)}/>;
      return <WorkorderPresentationContext.Provider value={{mode:"one-page",coreSectionIds:["unit","concern","schedule","assignment"]}}><main className={mode==='detail'?'workorder-detail-page':'create-workorder-page'}><div className="control-panel" data-workorder-presentation="one-page"><form className="operational-form" onSubmit={e=>e.preventDefault()}><WorkorderFormLayout
        location={mode==='directory'?<CreateLocationModule {...shared} embedded locations={[{location:{id:'chino',name:'Chino shop'}}]} onChange={v=>change('locationId',v)}/>:<WorkorderLocationModule {...locationProps}/>}
        schedule={mode==='detail'?<WorkorderScheduleModule access="write" presentation="one-page" allowedActions={{update:true}} startDate={form.workStartDate} endDate={form.workEndDate} onStartDateChange={v=>change('workStartDate',v)} onChange={change}/>:<CreateScheduleModule {...shared}/>}
        assignment={mode==='detail'?<WorkorderAssignmentModule access="write" presentation="one-page" allowedActions={{assignMechanics:true}} assignedIds={assignment.mechanicUserIds} assignment={assignment} assignableMechanics={mechanics} onAssignmentChange={setAssignment}/>:<CreateAssignmentModule access="write" presentation="one-page" assignment={{...assignment,mechanics}} onChange={ids=>setAssignment(a=>({...a,mechanicUserIds:ids}))}/>}
        unit={unit} concern={mode==='detail'?<WorkorderConcernModule access="write" presentation="one-page" allowedActions={{update:true}} concern={form.mechanicConcern} onChange={v=>change('mechanicConcern',v)}/>:<CreateConcernModule {...shared}/>}/></form></div></main></WorkorderPresentationContext.Provider>;
    } createRoot(document.getElementById('root')).render(<App/>);
  ` }, bundle: true, write: false, outdir: "/virtual", entryNames: "alignment", platform: "browser", format: "esm", jsx: "automatic", logLevel: "silent", loader: { ".woff2": "dataurl", ".woff": "dataurl", ".png": "dataurl", ".svg": "dataurl" },
});
let server, browser, base;
before(async () => {
  server = createServer((req, res) => {
    const file = outputFiles.find(f => new URL(req.url, 'http://qa').pathname === `/${f.path.split('/').at(-1)}`);
    res.setHeader('content-type', file ? (file.path.endsWith('.css') ? 'text/css' : 'text/javascript') : 'text/html');
    res.end(file?.contents || '<link rel="stylesheet" href="/alignment.css"><div id="root"></div><script type="module" src="/alignment.js"></script>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({headless:true});
});
after(async () => { await browser?.close(); await new Promise(resolve => server?.close(resolve)); });

for (const mode of ['create', 'directory', 'detail']) {
  for (const width of [820, 1000, 1600]) {
    test(`${mode} value text shares one vertical line at ${width}px`, async () => {
      const page = await browser.newPage({viewport:{width,height:1000}});
      try {
        page.setDefaultTimeout(5000);
        await page.goto(`${base}/?mode=${mode}`);
        await page.locator('#workorder-concern').waitFor();
        await page.evaluate(async () => { await document.fonts.ready; await Promise.all(document.getAnimations().map(animation => animation.finished)); });
        const starts = await page.evaluate(() => {
          const selectors = ['.workorder-one-page-location-readonly > span:last-child, .workorder-form-layout-location .dropdown-select-trigger', '#workorder-unit, .workorder-fixed-unit', '#customer-company-name', '#workorder-concern'];
          return selectors.map(selector => {
            const el=document.querySelector(selector); const css=getComputedStyle(el);
            return {selector,x:el.getBoundingClientRect().left+parseFloat(css.borderLeftWidth)+parseFloat(css.paddingLeft)};
          });
        });
        assert.ok(Math.max(...starts.map(s=>s.x))-Math.min(...starts.map(s=>s.x)) <= 1, JSON.stringify(starts));
        if(mode!=='detail') {
          await page.locator('#workorder-unit').fill('G202');
          await page.locator('#workorder-unit').press('ArrowDown');
          await page.locator('#workorder-unit').press('Enter');
          assert.equal(await page.locator('#workorder-unit').inputValue(),'G2021');
        }
        await page.locator('#customer-company-name').fill('SPG');
        await page.locator('#customer-company-name').press('ArrowDown');
        await page.locator('#customer-company-name').press('Enter');
        assert.equal(await page.locator('#customer-company-name').inputValue(),'SPG Transportation Inc');
        await page.locator('#workorder-concern').fill('inspection updated');
        assert.equal(await page.locator('#workorder-concern').inputValue(),'inspection updated');
      } finally {await page.close();}
    });
  }
}


test('phone Create keeps controls usable without horizontal overflow', async () => {
  const page = await browser.newPage({viewport:{width:390,height:844}});
  try {
    await page.goto(`${base}/?mode=directory`);
    await page.locator('#workorder-concern').fill('phone inspection');
    assert.equal(await page.locator('#workorder-concern').inputValue(), 'phone inspection');
    await page.locator('#workorder-unit').fill('G2021');
    assert.ok(await page.locator('#customer-company-name').isVisible());
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  } finally { await page.close(); }
});


for (const mode of ['create', 'detail']) {
  for (const width of [390, 820, 1000, 1600]) {
    test(`${mode} schedule controls stay compact and usable at ${width}px`, async () => {
      const page = await browser.newPage({viewport:{width,height:1000}});
      try {
        page.setDefaultTimeout(5000);
        await page.goto(`${base}/?mode=${mode}`);
        await page.locator('.create-schedule-one-page-range').waitFor();
        await page.evaluate(async () => { await document.fonts.ready; await Promise.all(document.getAnimations().map(a=>a.finished)); });
        const geometry = await page.evaluate(() => {
          const rect=s=>{const r=document.querySelector(s).getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height};};
          return {label:rect('.create-schedule-one-page-label'),range:rect('.create-schedule-one-page-range'),trigger:rect('.create-assignment-one-page-dropdown > :is(button,summary)'),overflow:document.documentElement.scrollWidth>innerWidth,
            dates:[...document.querySelectorAll('.create-schedule-one-page-range .date-picker-input')].map(e=>({width:e.clientWidth,scroll:e.scrollWidth}))};
        });
        assert.ok(geometry.range.width <= 300, `Date range stretched: ${JSON.stringify(geometry)}`);
        assert.ok(geometry.trigger.width <= 220, `Mechanic stretched: ${JSON.stringify(geometry)}`);
        if(width>=820) assert.ok(Math.abs(geometry.label.y+geometry.label.height/2-geometry.range.y-geometry.range.height/2)<=1, `Work dates label wrapped: ${JSON.stringify(geometry)}`);
        assert.ok(!geometry.overflow, JSON.stringify(geometry));
        assert.ok(geometry.dates.every(d=>d.scroll<=d.width+1), `Date segments clipped: ${JSON.stringify(geometry)}`);
        if (process.env.WORKORDER_LAYOUT_SCREENSHOT && mode==='detail' && width===1600) await page.locator('.workorder-form-layout-schedule').screenshot({path:process.env.WORKORDER_LAYOUT_SCREENSHOT});
        await page.locator('.create-schedule-one-page-range .date-picker-trigger').first().click();
        await page.locator('.date-picker-dialog').waitFor();
        await page.keyboard.press('Escape');
        const day=page.locator('.create-schedule-one-page-range [data-type="day"]').first();
        await day.focus(); await page.keyboard.press('ArrowUp');
        assert.equal(await day.textContent(),'2');
        await page.locator('.create-assignment-one-page-dropdown > :is(button,summary)').click();
        await page.getByRole('checkbox').first().check();
        await page.keyboard.press('Escape');
        assert.match(await page.locator('.create-assignment-one-page-dropdown > :is(button,summary)').textContent(),/QA Mechanic/);
      } finally {await page.close();}
    });
  }
}
