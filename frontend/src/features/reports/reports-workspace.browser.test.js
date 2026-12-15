import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import { chromium } from "playwright";

const { outputFiles } = buildSync({ stdin: { contents: `
  import React from 'react'; import { createRoot } from 'react-dom/client';
  import { ReportsWorkspace } from './ReportsWorkspace.jsx';
  import '../../styles/workspace-consistency.css';
  createRoot(document.getElementById('root')).render(<div className="inventory-workspace"><div className="inventory-section-surface"><ReportsWorkspace locations={[{id:'first',name:'First shop',companyId:'company'},{id:'second',name:'Second shop',companyId:'company'}]}/></div></div>);
`, resolveDir: fileURLToPath(new URL('.', import.meta.url)), loader: 'jsx' }, bundle: true, write: false, outfile: '/virtual/reports.js', platform: 'browser', format: 'esm', jsx: 'automatic', logLevel: 'silent', define: { 'process.env.NODE_ENV': '"test"' } });

let server; let browser; let base; const requests = [];
const result = { title: 'Received purchases', effectiveScope: { company: { name: 'QA company' }, locations: [{ name: 'Second shop' }], timezone: 'UTC' }, sourceFreshness: { asOf: '2026-11-29T08:15:00.000Z', asOfDisplay: '2026-11-29 00:15:00 -08:00' }, coverage: { notices: [], unknownCostRows: 1 }, summaries: [{ id: 'value', label: 'Received purchase value', currency: 'USD', value: '1234.5678' }], rows: [{ deliveryLineId: 'line', receivedAt: '2026-11-29T08:00:00.000Z', receivedDisplay: '2026-11-29 00:00:00 -08:00', reference: 'RC-1', supplier: { name: 'Supplier' }, part: { partNumber: 'PART-1', description: 'Test part' }, uomCode: 'ea', currency: 'USD', usableQuantity: '1', unitCost: '1234.5678', receivedPurchaseValue: '1234.5678' }], charts: [], pagination: { page: 1, pageSize: 100, total: 101, pageCount: 2 }, export: { contentHash: 'hash', rowCount: 1 } };

before(async () => {
  server = createServer(async (req, res) => {
    if (req.url.startsWith('/api/office/reports/')) { let body = ''; for await (const chunk of req) body += chunk; requests.push({ path: req.url, body: JSON.parse(body || '{}') }); res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(req.url.endsWith('/ask') ? { state: 'complete', interpretation: { summary: 'Recorded receipts' }, result } : { result })); return; }
    const asset = outputFiles.find((file) => req.url === `/${file.path.split('/').at(-1)}`); res.setHeader('content-type', asset ? (req.url.endsWith('.css') ? 'text/css' : 'text/javascript') : 'text/html'); res.end(asset?.contents || '<meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/reports.css"><div id="root"></div><script type="module" src="/reports.js"></script>');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve)); base = `http://127.0.0.1:${server.address().port}`; browser = await chromium.launch({ headless: true });
});
after(async () => { await browser?.close(); await new Promise((resolve) => server?.close(resolve)); });

async function longReport(page, points = [10, 30, 20], mixed = false, daily = false, rowCount = 60) {
  const fixture = { ...result, coverage: { ...result.coverage, rowCount: 60, supplierCount: 2, reviewRows: 1 },
    summaries: mixed ? [...result.summaries, { currency: 'CAD', value: '55.00' }] : result.summaries,
    charts: [{ id: 'received-purchase-trend:USD', title: 'Purchase trend', kind: 'line', currency: 'USD', points: points.map((value, i) => ({ key: daily ? `2026-11-0${i+1}` : String(i), grain: daily ? "day" : undefined, label: `Period ${i + 1}`, value: String(value) })) }],
    rows: Array.from({ length: rowCount }, (_, i) => ({ ...result.rows[0], deliveryLineId: `receipt-${i}`, reference: `Receipt ${i}`, evidence: [{ type: 'delivery', href: `#receipt-${i}` }] })) };
  await page.route('**/api/office/reports/run', route => route.fulfill({ json: { result: fixture } }));
  await page.goto(`${base}/?reportLocation=second&reportCurrency=USD`);
  // Exercise the actual shared desktop scroller; phones retain document scrolling.
  await page.addStyleTag({ content: '@media(min-width:701px){.inventory-section-surface{height:650px}}' });
  await page.addStyleTag({ content: 'html,body,#root{overflow-x:hidden}' });
  await page.getByRole('heading', { name: 'Received purchases' }).waitFor();
}

for (const width of [1440, 820, 390]) test(`Receipt summary stays compact without moving rows at ${width}px`, async () => {
  const page = await browser.newPage({ viewport: { width, height: 800 } });
  try {
    await longReport(page);
    await page.getByText('View exact values', { exact: true }).click();
    const heading = page.locator('.reports-records-heading');
    await heading.waitFor({ timeout: 3000 });
    const expandedGap = await page.evaluate(() => document.querySelector('.reports-records-heading h3').getBoundingClientRect().top - document.querySelector('.reports-charts').getBoundingClientRect().bottom);
    assert.ok(expandedGap <= 80, 'Expanded charts must not leave an empty compact-summary slot: ' + expandedGap);
    const original = await page.evaluate(() => ({ height: document.querySelector('.reports-records-heading').offsetHeight,
      scrollHeight: (innerWidth > 700 ? document.querySelector('.reports-tab-content') : document.scrollingElement).scrollHeight }));
    await page.getByRole('heading', { name: 'Receipt details' }).scrollIntoViewIfNeeded();
    await page.evaluate(() => {
      const records = document.querySelector('.reports-records');
      const scroller = innerWidth > 700 ? document.querySelector('.reports-tab-content') : document.scrollingElement;
      scroller.scrollTop += records.getBoundingClientRect().top - (innerWidth > 700 ? scroller.getBoundingClientRect().top : 0) + 150;
    });
    await page.waitForFunction(() => document.querySelector('.reports-records-heading')?.dataset.compact === 'true');
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.reports-minimized-row')).opacity === '1');
    assert.equal(await page.locator('.reports-minimized-row').getByText('USD 1,234.5678', { exact: true }).isVisible(), true);
    assert.equal(await page.locator('.reports-minimized-row svg .reports-day-bar').count(), 3);
    const metricText = elements => elements.map(e => ({ label: e.querySelector('span').textContent, value: e.querySelector('strong').textContent }));
    assert.deepEqual(await page.locator('.reports-compact-metrics article').evaluateAll(metricText), await page.locator('.reports-summary-grid article').evaluateAll(metricText), 'Expanded and minimized views retain the same labels and values');
    const geometry = await page.evaluate(() => ({ height: document.querySelector('.reports-records-heading').offsetHeight,
      scrollHeight: (innerWidth > 700 ? document.querySelector('.reports-tab-content') : document.scrollingElement).scrollHeight,
      width: innerWidth, content: document.documentElement.scrollWidth }));
    assert.equal(geometry.height, original.height, 'Compact state must not change heading height');
    assert.equal(geometry.scrollHeight, original.scrollHeight, 'Scroll range must remain stable');
    assert.ok(geometry.content <= geometry.width + 1);
    const pinned = await heading.evaluate(e => ({ top: document.querySelector('.reports-minimized-row').getBoundingClientRect().top, root: innerWidth > 700 ? e.closest('.reports-tab-content').getBoundingClientRect().top : 0 }));
    assert.ok(Math.abs(pinned.top - pinned.root) <= 1, 'Summary pins to the actual scroll viewport: ' + JSON.stringify(pinned));
    const stack = await heading.evaluate(e => ({ title: e.querySelector('h3').getBoundingClientRect().top, summary: document.querySelector('.reports-compact-summary').getBoundingClientRect().bottom, bottom: e.getBoundingClientRect().bottom }));
    assert.ok(stack.title >= stack.summary, 'Receipt details belongs below the minimized summary');
    if (width > 760) {
      const columns = await page.getByRole('columnheader', { name: 'Received', exact: true }).boundingBox();
      assert.ok(Math.abs(columns.y - stack.bottom) <= 1, 'Column headers stay pinned below the summary/title stack');
    }
    const firstReceipt = page.getByRole('link', { name: 'Receipt 0', exact: true });
    await firstReceipt.focus();
    const focusBounds = await firstReceipt.evaluate(e => ({ top: e.getBoundingClientRect().top,
      covered: Math.max(document.querySelector('.reports-records-heading').getBoundingClientRect().bottom,
        innerWidth > 760 ? document.querySelector('.reports-table thead').getBoundingClientRect().bottom : 0) }));
    assert.ok(focusBounds.top >= focusBounds.covered - 1, 'Keyboard focus remains below pinned headings');
    // Focusing the first receipt may bring the overview back into view. Read
    // further down again before exercising the compact-only Summary action.
    await page.evaluate(() => { (innerWidth > 700 ? document.querySelector('.reports-tab-content') : document.scrollingElement).scrollTop += 500; });
    await page.waitForFunction(() => document.querySelector('.reports-records-heading').dataset.compact === 'true');
    assert.equal(await page.getByRole('button', { name: 'Period 1', exact: true }).count(), 1, 'Full chart controls remain mounted');
    const route = new URL(page.url()).search;
    await page.getByRole('button', { name: 'Back to report summary' }).focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('.reports-records-heading')?.dataset.compact === 'false');
    assert.equal(await page.getByRole('heading', { name: 'Received purchases' }).evaluate(e => e === document.activeElement), true);
    assert.equal(new URL(page.url()).search, route, 'Summary navigation preserves scope and filters');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    assert.equal(await heading.evaluate(e => getComputedStyle(document.querySelector('.reports-minimized-row')).transitionDuration), '0s');
  } finally { await page.close(); }
});

test('Compact trend preserves one-period and separate-currency meanings', async () => {
  const page = await browser.newPage();
  try {
    await longReport(page, [10]);
    assert.equal(await page.locator('.reports-compact-summary svg .reports-day-bar').count(), 1);
    assert.equal(await page.locator('.reports-compact-summary svg path').count(), 0);
    assert.match(await page.locator('.reports-compact-summary').textContent(), /One period/);
    await longReport(page, [10, 20], true);
    assert.match(await page.locator('.reports-compact-summary').textContent(), /USD 1,234.5678.*CAD 55.00/);
    assert.equal(await page.locator('.reports-compact-summary svg').count(), 0, 'Never combine currency trends');
  } finally { await page.close(); }
});

test('Reports restores scope and keeps exact decimal display', async () => {
  const page = await browser.newPage();
  try {
    await page.goto(`${base}/?reportLocation=second`);
    await page.getByRole('heading', { name: 'Received purchases' }).waitFor();
    assert.equal(requests[0].body.locationIds[0], 'second');
    assert.equal(await page.getByText('Updated 2026-11-29 00:15:00 -08:00', { exact: false }).count(), 1);
    assert.equal(await page.getByText('2026-11-29 00:00:00 -08:00', { exact: true }).count(), 1);
    assert.equal(await page.getByText('USD 1,234.5678', { exact: true }).filter({ visible: true }).count(), 3);
    await page.getByText('About this report', { exact: true }).click();
    await page.getByText(/Missing costs/, { exact: false }).waitFor();
    await page.getByRole('button', { name: 'Next', exact: true }).click();
    await page.waitForTimeout(25);
    assert.equal(requests.at(-1).body.page, 2);
  } finally { await page.close(); }
});


test('An unknown-only currency retains its same trend in minimized mode', async () => {
  const page = await browser.newPage({viewport:{width:390,height:800}});
  try {
    const fixture={...result,summaries:[],coverage:{unknownCostRows:1,reviewRows:1,rowCount:1},charts:[{id:'received-purchase-trend:USD',title:'Unknown-cost trend',kind:'line',currency:'USD',points:[{key:'2026-11-01',label:'November 1',value:null,valueStatus:'unknown',grain:'day'}]}]};
    await page.route('**/api/office/reports/run',route=>route.fulfill({json:fixture}));
    await page.goto(`${base}/?reportLocation=second`);
    await page.getByRole('heading',{name:'Received purchases',exact:true}).waitFor();
    assert.equal(await page.locator('.reports-compact-summary svg').count(),1);
    assert.equal(await page.locator('.reports-compact-summary svg circle').count(),0);
    assert.match(await page.locator('.reports-compact-summary [role="slider"]').getAttribute('aria-valuetext'),/Unknown/);
    assert.doesNotMatch(await page.locator('.reports-compact-summary').textContent(),/No trend data/);
  } finally {await page.close();}
});


for(const width of [1440,390]) test(`Minimized trend selects daily receipt details at ${width}px`, async()=>{
  const page=await browser.newPage({viewport:{width,height:800},hasTouch:width===390});
  try{
    await longReport(page,[10,30,20],false,true);
    await page.evaluate(()=>{const records=document.querySelector('.reports-records');const scroller=innerWidth>700?document.querySelector('.reports-tab-content'):document.scrollingElement;scroller.scrollTop+=records.getBoundingClientRect().top-(innerWidth>700?scroller.getBoundingClientRect().top:0)+150;});
    await page.waitForFunction(()=>document.querySelector('.reports-records-heading').dataset.compact==='true');
    const compact=page.locator('.reports-compact-actions [role="slider"]');
    await compact.focus();
    await compact.press('Home'); await compact.press('ArrowRight'); await compact.press('Enter');
    await page.getByRole('button',{name:'View receipts'}).click();
    await page.getByRole('button',{name:'Show full period',exact:true}).waitFor();
    assert.match(await page.locator('.reports-detail-title').textContent(),/2026-11-02/);
    assert.equal(await page.locator('.reports-daily-bars .reports-day-bar').count(),3);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  }finally{await page.close();}
});

for (const width of [1440, 390]) test(`Short receipt lists keep the minimized summary available at ${width}px`, async () => {
  const page = await browser.newPage({ viewport: { width, height: 1140 } });
  try {
    await longReport(page, [10, 30, 20], false, true, 9);
    await page.addStyleTag({ content: '@media(min-width:701px){.inventory-section-surface{height:1100px}}' });
    const original = await page.evaluate(() => {
      const scroller = innerWidth > 700 ? document.querySelector('.reports-tab-content') : document.scrollingElement;
      const height = scroller.scrollHeight;
      scroller.scrollTop = height;
      return height;
    });
    await page.waitForTimeout(200);
    const state = await page.evaluate(() => {
      const scroller = innerWidth > 700 ? document.querySelector('.reports-tab-content') : document.scrollingElement;
      const root = innerWidth > 700 ? scroller.getBoundingClientRect().top : 0;
      const summary = document.querySelector('.reports-minimized-row');
      return { root, expandedBottom: document.querySelector('.reports-summary-grid').getBoundingClientRect().bottom,
        compact: document.querySelector('.reports-records-heading').dataset.compact,
        top: summary.getBoundingClientRect().top, height: scroller.scrollHeight };
    });
    assert.ok(state.expandedBottom < state.root, 'The original metrics have scrolled out of view');
    assert.equal(state.compact, 'true', 'A short receipt list must not prevent minimizing the summary');
    assert.ok(Math.abs(state.top - state.root) <= 1, 'The minimized summary pins immediately below the toolbar');
    assert.equal(state.height, original, 'Minimizing must not add scroll space');
    await page.getByRole('button', { name: 'Back to report summary' }).click();
    await page.waitForFunction(() => document.querySelector('.reports-records-heading').dataset.compact === 'false');
  } finally { await page.close(); }
});

for (const width of [1440, 390]) test(`Full-chart keyboard focus stays visible during minimization at ${width}px`, async () => {
  const page = await browser.newPage({ viewport: { width, height: 800 } });
  try {
    await longReport(page, [10, 30, 20], false, true);
    await page.evaluate(() => {
      const scroller = innerWidth > 700 ? document.querySelector('.reports-tab-content') : document.scrollingElement;
      const top = innerWidth > 700 ? scroller.getBoundingClientRect().top : 0;
      scroller.scrollTop += document.querySelector('.reports-summary-grid').getBoundingClientRect().bottom - top + 36;
    });
    await page.waitForFunction(() => document.querySelector('.reports-records-heading').dataset.compact === 'true');
    await page.locator('.reports-charts [role="slider"]').focus();
    await page.waitForTimeout(100);
    const state = await page.evaluate(() => ({ focus: document.activeElement.getBoundingClientRect().top,
      covered: document.querySelector('.reports-minimized-row').getBoundingClientRect().bottom,
      compact: document.querySelector('.reports-records-heading').dataset.compact }));
    assert.ok(state.compact === 'false' || state.focus >= state.covered - 1, 'Sticky metrics must not cover the focused full chart: ' + JSON.stringify(state));
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.getByRole('button',{name:'View receipts'}).click();
    await page.getByRole('button', { name: 'Show full period' }).waitFor();
    assert.match(await page.locator('.reports-detail-title').textContent(), /2026-11-03/);
  } finally { await page.close(); }
});

for (const reducedMotion of ['no-preference', 'reduce']) test(`Summary return owns its ${reducedMotion} scrolling`, async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 800 }, reducedMotion });
  try {
    await longReport(page);
    await page.evaluate(() => { document.querySelector('.reports-tab-content').scrollTop = 700; });
    await page.waitForFunction(() => document.querySelector('.reports-records-heading').dataset.compact === 'true');
    await page.evaluate(() => {
      const heading = document.querySelector('.reports-result-heading h2');
      const original = heading.scrollIntoView;
      heading.scrollCalls = [];
      heading.scrollIntoView = function(options) { this.scrollCalls.push(options); return original.call(this, options); };
    });
    await page.getByRole('button', { name: 'Back to report summary' }).click();
    await page.waitForFunction(() => document.querySelector('.reports-records-heading').dataset.compact === 'false');
    assert.deepEqual(await page.locator('.reports-result-heading h2').evaluate(e => e.scrollCalls),
      [{ block: 'start', behavior: reducedMotion === 'reduce' ? 'instant' : 'smooth' }], 'Focus handling must not preempt the explicit Summary return');
  } finally { await page.close(); }
});

for (const view of ['stock', 'stock-cost', 'expensive']) test(`Native ${view} keeps the overview inside the desktop report panel`, async () => {
  const page = await browser.newPage();
  try {
    const parts = Array.from({ length: 10 }, (_, i) => ({
      catalogPartId: String(i), partNumber: 'QA-PART-' + i, manufacturer: 'QA Analytics',
      knownCostTotal: String(1000 - i), workorderCount: 10 - i,
    }));
    await page.route('**/api/office/inventory/reports?*', route => route.fulfill({ json: {
      items: [], page: 1, pageCount: 1, total: 0, tasks: { summary: [] }, noPo: { items: [] },
      costCoverage: { receipt_lines: 105, unknown_cost_lines: 1 },
      mostUsedParts: parts, highestPartsCost: parts,
      coverage: { unknownCostUsageCount: 2, legacyRemovalWithoutInstallEvidenceCount: 1 },
      usageOverTime: [1, 2].map(n => ({ periodStart: '2026-11-0' + n, workorderCount: n })),
    } }));
    const points = [1, 2].map(n => ({ key: String(n), label: 'QA Reports ' + n, value: String(n) }));
    await page.route('**/api/office/reports/run', route => route.fulfill({ json: { result: {
      ...result, kind: 'expensive_received_purchases',
      purchaseHighlights: Array.from({ length: 7 }, (_, i) => ({ label: 'Highest unit cost · unit ' + i, name: 'QA-PART-010 · QA Reports', value: '300.0000', currency: 'USD' })),
      charts: ['trend', 'suppliers'].map(name => ({ id: 'received-purchase-' + name + ':USD', kind: name === 'trend' ? 'line' : 'bar', title: name, currency: 'USD', points })),
    } } }));
    await page.goto(`${base}/?reportLocation=first&reportView=${view}&reportCurrency=USD&reportMinUnitPrice=1`);
    await page.addStyleTag({ content: `
      * { box-sizing:border-box }
      body { margin:0; font:16px/1.5 sans-serif }
      @media(min-width:1001px) {
        .inventory-section-surface { width:calc(100vw - 240px); height:calc(100vh - 74px) }
      }` });
    await page.locator('.reports-chart').last().waitFor();
    if (view === 'expensive') {
      assert.equal(await page.locator('.report-highlights dt').count(), 7);
      assert.match(await page.locator('.reports-summary-grid').innerText(), /1 missing cost/);
    } else assert.equal(await page.locator('.chart-bar-row').count(), 10);
    for (const [width, height] of [[1200, 756], [1366, 768], [1440, 900], [1920, 1080]]) {
      await page.setViewportSize({ width, height });
      const clipped = await page.locator('.reports-tab-content').evaluate(panel => {
        const boundary = panel.getBoundingClientRect().bottom;
        return [...panel.querySelectorAll('.stock-report-overview,.reports-summary-grid,.report-highlights,.reports-charts,.stock-usage-coverage')]
          .filter(el => el.getBoundingClientRect().bottom > boundary + 1).map(el => el.className + " " + (el.getBoundingClientRect().bottom - boundary));
      });
      assert.deepEqual(clipped, [], `${width}px: ${clipped.join(', ')} below the fold`);
    }
    if (view === 'stock-cost') {
      await page.setViewportSize({ width: 375, height: 667 });
      const note = page.getByText(/Known USD recorded cost only/);
      assert.ok((await note.boundingBox()).y < (await page.locator('.reports-charts').boundingBox()).y);
      const last = page.locator('.chart-bar-row').last();
      await last.click();
      await page.getByRole('button', { name: 'View workorders' }).waitFor({ timeout: 3000 });
    }
  } finally { await page.close(); }
});

for (const width of [1440, 390]) test(`current low stock and overdue reports retain only their own criteria at ${width}px`, async () => {
  const page = await browser.newPage({ viewport: { width, height: 844 }, hasTouch: width < 500 });
  const calls = [];
  try {
    await page.route('**/api/office/reports/attention', route => {
      const body = route.request().postDataJSON();
      calls.push(body);
      const title = body.metric === 'low_stock' ? 'Low stock' : 'Overdue invoices';
      return route.fulfill({json: {title, definition: body, scope: {locations: [{name:'Second shop'}]}, metrics: [{id:'count',label:'Matches',value:'2'}], charts:[], tables:[], notices:[], sources:[]}});
    });
    for (const [view, title, label, key, value] of [
      ['low-stock','Low stock','Available at or below','threshold',3.125],
      ['overdue-invoices','Overdue invoices','Fallback net days','netDays',0],
    ]) {
      await page.goto(`${base}/?reportLocation=second&reportView=${view}&reportFrom=2020-01-01&reportCurrency=CAD&reportPart=old`);
      const heading = page.getByRole('heading',{name:title,exact:true});
      await heading.waitFor({timeout:3000});
      const scope = {companyId:'company',locationId:'second',timezone:await page.evaluate(()=>Intl.DateTimeFormat().resolvedOptions().timeZone),metric:view.replace('-','_')};
      assert.deepEqual(calls.at(-1),scope);
      assert.doesNotMatch(await page.locator('body').innerText(),/2020-01-01|CAD/);
      if (key === "netDays") assert.match(await page.locator("#report-criterion-help").innerText(), /cannot determine a due date/);
      const input=page.getByRole('spinbutton',{name:label});
      await input.fill(String(value));
      await page.getByRole('button',{name:'Apply',exact:true}).click();
      await heading.waitFor();
      assert.deepEqual(calls.at(-1),{...scope,[key]:value});
      await page.reload();
      await heading.waitFor();
      assert.equal(await input.inputValue(),String(value));
      assert.deepEqual(calls.at(-1),{...scope,[key]:value});
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    }
  } finally { await page.close(); }
});
