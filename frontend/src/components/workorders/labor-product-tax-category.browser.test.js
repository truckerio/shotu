import assert from "node:assert/strict";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { buildSync } from "esbuild";
import { chromium } from "playwright";

const { outputFiles } = buildSync({
  stdin: { contents: `
    import React, {useState} from 'react';
    import {createRoot} from 'react-dom/client';
    import {LaborProductSelector} from './LaborProductSelector.jsx';
    function App(){const [value,setValue]=useState(null);return <LaborProductSelector locationId='11111111-1111-4111-8111-111111111111' value={value} onChange={setValue}/>}
    createRoot(document.getElementById('root')).render(<App/>);`,
    resolveDir: fileURLToPath(new URL('.', import.meta.url)), loader: 'jsx',
  }, bundle: true, write: false, outfile: '/virtual/labor-tax.js', platform: 'browser', format: 'esm', jsx: 'automatic', logLevel: 'silent', define: { 'process.env.NODE_ENV': '"test"' },
});

let server, browser, base, stale = false;
const writes = [];
const item = { id: '22222222-2222-4222-8222-222222222222', name: 'Legacy labor', code: 'LEGACY', uomCode: 'hr', taxCategoryCode: null, version: 7 };

before(async () => {
  server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/api/labor-products' && req.method === 'GET') {
      res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ items: [item], canCreate: false, canPin: false, canEditTax: true })); return;
    }
    if (url.pathname === `/api/labor-products/${item.id}` && req.method === 'PATCH') {
      let body = ''; for await (const chunk of req) body += chunk;
      const parsed = JSON.parse(body); writes.push(parsed); res.setHeader('content-type', 'application/json');
      if (stale) { res.statusCode = 409; res.end(JSON.stringify({ error: 'Labor product changed. Refresh and try again.', code: 'LABOR_PRODUCT_VERSION_CONFLICT' })); return; }
      item.taxCategoryCode = parsed.taxCategoryCode; item.version += 1; res.end(JSON.stringify({ item })); return;
    }
    const asset = outputFiles.find((file) => url.pathname === `/${file.path.split('/').at(-1)}`);
    res.setHeader('content-type', asset ? 'text/javascript' : 'text/html'); res.end(asset?.contents || '<div id="root"></div><script type="module" src="/labor-tax.js"></script>');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`; browser = await chromium.launch({ headless: true });
});
after(async () => { await browser?.close(); await new Promise((resolve) => server?.close(resolve)); });

async function openEditor(page) {
  await page.goto(base); await page.getByRole('button', { name: /Choose labor product/ }).click();
  await page.getByRole('button', { name: 'Set tax category for [LEGACY] Legacy labor' }).click();
}

test('admin classifies an existing labor product with a versioned PATCH', { timeout: 10_000 }, async () => {
  const page = await browser.newPage();
  try {
    await openEditor(page);
    const dialog = page.getByRole('dialog');
    await dialog.locator('.dropdown-select').getByRole('button').click();
    await page.getByRole('option', { name: 'Standard repair labor', exact: true }).click();
    await dialog.getByRole('button', { name: 'Save category', exact: true }).click();
    await dialog.waitFor({ state: 'detached' });
    assert.deepEqual(writes.at(-1), { locationId: '11111111-1111-4111-8111-111111111111', expectedVersion: 7, taxCategoryCode: 'ordinary_repair_labor' });
  } finally { await page.close(); }
});

test('a stale category edit stays open and preserves the selected category', { timeout: 10_000 }, async () => {
  stale = true;
  const page = await browser.newPage();
  try {
    await openEditor(page);
    const dialog = page.getByRole('dialog');
    await dialog.locator('.dropdown-select').getByRole('button').click();
    await page.getByRole('option', { name: 'Fabrication labor', exact: true }).click();
    await dialog.getByRole('button', { name: 'Save category', exact: true }).click();
    await dialog.getByRole('alert').getByText('Labor product changed. Refresh and try again.').waitFor();
    assert.equal(await dialog.locator('.dropdown-select').getByRole('button').innerText(), 'Fabrication labor');
    assert.equal(writes.at(-1).taxCategoryCode, 'fabrication_labor');
  } finally { stale = false; await page.close(); }
});
