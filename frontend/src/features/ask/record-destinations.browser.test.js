import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';
import { chromium } from 'playwright';

const company = '11111111-1111-4111-8111-111111111111';
const record = '22222222-2222-4222-8222-222222222222';
const { outputFiles } = buildSync({ stdin: { contents: `import React from 'react';import{createRoot}from'react-dom/client';import{CustomersWorkspace}from'../customers/CustomersWorkspace.jsx';import{UnitsWorkspace}from'../units/UnitsWorkspace.jsx';createRoot(document.getElementById('root')).render(location.pathname==='/customers'?<CustomersWorkspace actor={{companyIds:['${company}']}}/>:<UnitsWorkspace actorId="qa"/>);`, resolveDir: fileURLToPath(new URL('.', import.meta.url)), loader: 'jsx' }, bundle: true, write: false, outfile: '/virtual/destinations.js', platform: 'browser', format: 'esm', jsx: 'automatic', logLevel: 'silent' });
let server, browser, base, denied = false;
const requests = [];
before(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/api/')) {
      requests.push(url.pathname + url.search); res.setHeader('content-type', 'application/json');
      if (denied && ['/api/customers/' + record, '/api/units/' + record].includes(url.pathname)) { res.statusCode = 404; res.end(JSON.stringify({ error: { message: 'Record not found.' } })); return; }
      let body = {};
      if (url.pathname === '/api/customers') body = { customers: [] };
      else if (url.pathname === '/api/customers/' + record) body = { customer: { id: record, companyId: company, name: 'Off-page customer', address: 'QA address', contactCount: 501, contacts: [{ id: 'contact', name: 'QA contact' }] } };
      else if (url.pathname === '/api/units/' + record) body = { unit: { id: record, companyId: company, unitNo: 'TRK-OFFPAGE', unitType: 'Truck', name: 'QA vehicle', vin: 'QATEST', repairStateAvailable: false, activeWorkorder: null, tags: [] } };
      else if (url.pathname === '/api/vehicles/directory') body = { items: [], page: 1, pageSize: 25, total: 0, hasMore: false };
      res.end(JSON.stringify(body)); return;
    }
    res.setHeader('content-type', 'text/html');
    res.end(`<html><head><style>${outputFiles.find(file => file.path.endsWith('.css'))?.text || ''}</style></head><body><div id="root"></div><script type="module">${outputFiles.find(file => file.path.endsWith('.js')).text}</script></body></html>`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ headless: true });
});
after(async () => { await browser?.close(); await new Promise(resolve => server.close(resolve)); });

test('linked customer opens exact authorized detail beyond the loaded directory and reports denied links', async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await page.goto(`${base}/customers?customerId=${record}&companyId=${company}`);
    await page.getByRole('dialog').getByText('QA contact', { exact: true }).waitFor();
    assert.ok(requests.some(path => path === `/api/customers/${record}?companyId=${company}`));
    await page.getByRole('dialog').getByText('Contacts (501)', { exact: true }).waitFor({timeout:1500});
    await page.getByRole('dialog').getByText('Showing 1 of 501 contacts.', { exact: true }).waitFor({timeout:1500});
    denied = true; await page.reload();
    await page.getByRole('alert').getByText('Record not found.', { exact: true }).waitFor();
    assert.equal(await page.getByRole('dialog').count(), 0);
  } finally { denied = false; await page.close(); }
});

test('linked unit opens exact authorized detail without interpreting hidden repair state as available', async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await page.goto(`${base}/units?unitId=${record}&companyId=${company}`);
    await page.getByRole('dialog').getByText('Repair state unavailable', { exact: true }).waitFor();
    assert.equal(await page.getByRole('dialog').getByText('No open workorder', { exact: true }).count(), 0);
    assert.ok(requests.some(path => path === `/api/units/${record}?companyId=${company}`));
    denied = true; await page.reload(); await page.getByRole('alert').getByText('Record not found.', { exact: true }).waitFor();
    assert.equal(await page.getByRole('dialog').count(), 0);
  } finally { denied = false; await page.close(); }
});
