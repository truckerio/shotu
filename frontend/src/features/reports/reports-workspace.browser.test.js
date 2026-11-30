import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import { chromium } from "playwright";

const { outputFiles } = buildSync({ stdin: { contents: `
  import React from 'react'; import { createRoot } from 'react-dom/client';
  import { ReportsWorkspace } from './ReportsWorkspace.jsx';
  createRoot(document.getElementById('root')).render(<ReportsWorkspace locations={[{id:'first',name:'First shop',companyId:'company'},{id:'second',name:'Second shop',companyId:'company'}]}/>);
`, resolveDir: fileURLToPath(new URL('.', import.meta.url)), loader: 'jsx' }, bundle: true, write: false, outfile: '/virtual/reports.js', platform: 'browser', format: 'esm', jsx: 'automatic', logLevel: 'silent', define: { 'process.env.NODE_ENV': '"test"' } });

let server; let browser; let base; const requests = [];
const result = { title: 'Received purchases', effectiveScope: { company: { name: 'QA company' }, locations: [{ name: 'Second shop' }], timezone: 'UTC' }, sourceFreshness: { asOf: '2026-11-29T08:15:00.000Z', asOfDisplay: '2026-11-29 00:15:00 -08:00' }, coverage: { notices: [], unknownCostRows: 1 }, summaries: [{ id: 'value', label: 'Received purchase value', currency: 'USD', value: '1234.5678' }], rows: [{ deliveryLineId: 'line', receivedAt: '2026-11-29T08:00:00.000Z', receivedDisplay: '2026-11-29 00:00:00 -08:00', reference: 'RC-1', supplier: { name: 'Supplier' }, part: { partNumber: 'PART-1', description: 'Test part' }, uomCode: 'ea', currency: 'USD', usableQuantity: '1', unitCost: '1234.5678', receivedPurchaseValue: '1234.5678' }], charts: [], pagination: { page: 1, pageSize: 100, total: 101, pageCount: 2 }, export: { contentHash: 'hash', rowCount: 1 } };

before(async () => {
  server = createServer(async (req, res) => {
    if (req.url.startsWith('/api/office/reports/')) { let body = ''; for await (const chunk of req) body += chunk; requests.push({ path: req.url, body: JSON.parse(body || '{}') }); res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(req.url.endsWith('/ask') ? { state: 'complete', interpretation: { summary: 'Recorded receipts' }, result } : { result })); return; }
    const asset = outputFiles.find((file) => req.url === `/${file.path.split('/').at(-1)}`); res.setHeader('content-type', asset ? (req.url.endsWith('.css') ? 'text/css' : 'text/javascript') : 'text/html'); res.end(asset?.contents || '<div id="root"></div><script type="module" src="/reports.js"></script>');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve)); base = `http://127.0.0.1:${server.address().port}`; browser = await chromium.launch({ headless: true });
});
after(async () => { await browser?.close(); await new Promise((resolve) => server?.close(resolve)); });

test('Reports restores scope, uses the shared result renderer for Ask, and keeps exact decimal display', async () => {
  const page = await browser.newPage();
  try {
    await page.goto(`${base}/?reportLocation=second`);
    await page.getByRole('heading', { name: 'Received purchases' }).waitFor();
    assert.equal(requests[0].body.locationIds[0], 'second');
    assert.equal(await page.getByText('Updated 2026-11-29 00:15:00 -08:00', { exact: false }).count(), 1);
    assert.equal(await page.getByText('2026-11-29 00:00:00 -08:00', { exact: true }).count(), 1);
    assert.equal(await page.getByText('USD 1,234.5678', { exact: true }).count(), 3);
    await page.getByText('About this report', { exact: true }).click();
    await page.getByText(/Missing costs/, { exact: false }).waitFor();
    await page.getByRole('button', { name: 'Next', exact: true }).click();
    await page.waitForTimeout(25);
    assert.equal(requests.at(-1).body.page, 2);
    await page.getByRole('tab', { name: 'Ask' }).click();
    await page.getByRole('textbox', { name: 'Question' }).fill('Show received purchases');
    await page.getByRole('button', { name: 'Ask', exact: true }).click();
    await page.getByRole('heading', { name: 'Received purchases' }).waitFor();
    assert.equal(requests.at(-1).path, '/api/office/reports/ask');
    assert.equal(requests.at(-1).body.definition.locationIds[0], 'second');
  } finally { await page.close(); }
});
