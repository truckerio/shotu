import assert from 'node:assert/strict';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {buildSync} from 'esbuild';
import {chromium} from 'playwright';
import {executeAskRepairCostPlan} from './ask-repair-costs.service.js';

const entries = [45, 60, 15].map((minutes, index) => ({
  id: String(index), date: index ? '2026-12-20' : '2026-12-19', minutes, mechanicName: 'QA mechanic',
}));
const report = await executeAskRepairCostPlan({
  metric:'actual_labor_minutes', groupBy:['day'], period:{from:'2026-12-01',to:'2026-12-31'}, timezone:'UTC',
}, {companyId:'co',company:{name:'QA'},locations:[{id:'yard',name:'Yard'}]}, null, {
  client:{query:async()=>({rows:entries.map(entry=>({
    id:'job',serial:'WO-QA',day:entry.date,labor_minutes:String(entry.minutes),
  }))})},
});
const rows = report.tables[0].rows;
test('labor evidence preserves each work date on the same job', () => {
  assert.deepEqual(rows.map(row=>row.value), ['45','75']);
  assert.deepEqual(rows.map(row=>new URL(row.href,'http://localhost').searchParams.get('laborDate')), rows.map(row=>row.day));
  assert.deepEqual(report.sources.map(link=>link.href),rows.map(row=>row.href));
});

for (const width of [390,1440]) test('labor date opens matching current entries at '+width, async () => {
  const assets = buildSync({
    stdin:{contents:`import {createRoot} from 'react-dom/client';
      import {LaborDateDialog} from './features/workorder-detail/LaborDateDialog.jsx';
      import {replaceRouteSearch,workorderDetailSearch} from './app/routes/route-state.js';
      replaceRouteSearch(workorderDetailSearch('job','parts'));
      createRoot(document.querySelector('main')).render(<LaborDateDialog workorderId="job" serial="WO-QA"
        controller={{ready:true,view:{entries:${JSON.stringify(entries)}}}} />);`,
      loader:'jsx', resolveDir:fileURLToPath(new URL('../../../../frontend/src/',import.meta.url))},
    bundle:true,write:false,outfile:'/virtual/log.js',jsx:'automatic',format:'esm',
  }).outputFiles;
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({viewport:{width,height:800},hasTouch:width===390});
    page.setDefaultTimeout(3000);
    await page.route('http://localhost/**', route => {
      const path = new URL(route.request().url()).pathname;
      const file = assets.find(item=>item.path==='/virtual'+path);
      if (file) return route.fulfill({body:file.text,contentType:path.endsWith('.js')?'text/javascript':'text/css'});
      return route.fulfill({contentType:'text/html',body:'<link rel="stylesheet" href="/log.css"><main></main><script type="module" src="/log.js"></script>'});
    });
    for (const row of rows) {
      await page.goto('http://localhost'+row.href);
      await page.reload();
      const dialog = page.getByRole('dialog');
      await dialog.waitFor();
      const text = await dialog.innerText();
      assert.ok(text.includes(row.day) && text.includes(row.value+' min') && text.includes('WO-QA'));
      assert.equal(await dialog.getByText('QA mechanic').count(),row.value==='45'?1:2);
      assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth));
      await dialog.getByRole('button',{name:'Close'}).click();
      await dialog.waitFor({state:'hidden'});
      await page.waitForURL("http://localhost/?workorder=job&section=parts");
      assert.equal(new URL(page.url()).search,'?workorder=job&section=parts');
    }
    await page.goto('http://localhost/?workorder=job&section=parts&laborDate=2026-12-21');
    await page.getByText('No time entries available for this date.').waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('dialog').waitFor({state:'hidden'});
  } finally {await browser.close();}
});
