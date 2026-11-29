import assert from "node:assert/strict";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { buildSync } from "esbuild";
import { chromium } from "playwright";

const { outputFiles } = buildSync({
  stdin: {
    contents: `
      import React, { useState } from 'react';
      import { createRoot } from 'react-dom/client';
      import { useVehicleLookupController } from './useVehicleLookupController.js';
      const manual = { id: 'manual-1', provider: 'manual', company_id: 'company-1', unit_no: 'MANUAL-1', lastLocation: { latitude: 34.02, longitude: -117.69 } };
      const samsara = { id: 'samsara-1', provider: 'samsara', provider_vehicle_id: 'provider-1', company_id: 'company-1', unit_no: 'SAMSARA-1' };
      const incomplete = { id: 'incomplete-1', provider: 'samsara', company_id: 'company-1', unit_no: 'INCOMPLETE-1' };
      function App() {
        const [form, setForm] = useState({ unitNo: '', customerCompanyName: '' });
        const [refreshDone, setRefreshDone] = useState('');
        const controller = useVehicleLookupController({ activeWorkorderId: 'workorder-1', companyId: 'company-1', enabled: false, form, setForm, clearCreateErrors: () => {}, stageAutosave: () => {} });
        return <main>
          <button onClick={() => controller.applyVehicle(manual)}>Select manual</button>
          <button onClick={() => controller.applyVehicle(samsara)}>Select Samsara</button>
          <button onClick={() => controller.applyVehicle(incomplete)}>Select incomplete</button>
          <button onClick={async () => { await controller.refreshVehicleLocation(manual); setRefreshDone('manual'); }}>Refresh manual location</button>
          <output aria-label="Lookup status">{controller.vehicleLookup.status}</output>
          <output aria-label="Selected location">{JSON.stringify(controller.selectedVehicle?.lastLocation || null)}</output>
          <output aria-label="Refresh complete">{refreshDone}</output>
        </main>;
      }
      createRoot(document.getElementById('root')).render(<App />);`,
    resolveDir: fileURLToPath(new URL('.', import.meta.url)), loader: 'jsx',
  },
  bundle: true, write: false, outfile: '/virtual/vehicle-lookup.js', platform: 'browser', format: 'esm', jsx: 'automatic', logLevel: 'silent',
});

let server, browser, base;
const requests = [];
before(async () => {
  server = createServer((req, res) => {
    if (req.url.includes('/live-location')) {
      requests.push(req.url);
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ vehicle: { id: 'samsara-1', provider: 'samsara', provider_vehicle_id: 'provider-1', company_id: 'company-1', unit_no: 'SAMSARA-1', lastLocation: { latitude: 34.1, longitude: -117.7 } } }));
      return;
    }
    const file = outputFiles.find((entry) => req.url === `/${entry.path.split('/').at(-1)}`);
    res.setHeader('content-type', file ? 'text/javascript' : 'text/html');
    res.end(file?.contents || '<div id="root"></div><script type="module" src="/vehicle-lookup.js"></script>');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ headless: true });
});
after(async () => { await browser?.close(); await new Promise((resolve) => server?.close(resolve)); });

test('manual selection, detail refresh, and explicit refresh preserve cached location without live-location requests', async () => {
  requests.length = 0;
  const page = await browser.newPage();
  try {
    await page.goto(base);
    await page.getByRole('button', { name: 'Select manual' }).click();
    await page.getByRole('button', { name: 'Refresh manual location' }).click();
    await page.getByLabel('Refresh complete').getByText('manual').waitFor();
    assert.equal(requests.length, 0);
    assert.equal((await page.getByLabel('Selected location').textContent()).includes('34.02'), true);
    assert.equal((await page.getByLabel('Lookup status').textContent()).trim(), 'MANUAL-1 applied.');
  } finally { await page.close(); }
});

test('only a mapped Samsara asset sends the live-location request', async () => {
  requests.length = 0;
  const page = await browser.newPage();
  try {
    await page.goto(base);
    await page.getByRole('button', { name: 'Select incomplete' }).click();
    const response = page.waitForResponse((candidate) => candidate.url().endsWith('/api/vehicles/samsara-1/live-location'));
    await page.getByRole('button', { name: 'Select Samsara' }).click();
    await response;
    await page.getByLabel('Selected location').getByText('34.1').waitFor();
    assert.ok(requests.length >= 1);
    assert.equal(requests.every((request) => request === '/api/vehicles/samsara-1/live-location'), true);
  } finally { await page.close(); }
});
