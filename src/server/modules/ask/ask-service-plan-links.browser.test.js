import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';
import { chromium } from 'playwright';
import { operationalRecordSources } from './ask-operational-record-sources.js';

const project = id => operationalRecordSources.service_plan.project({ id, workorderId: 'job' }).href;

test('Ask service plan records distinguish plans on the same workorder', () => {
  assert.equal(project('second'), '/?workorder=job&section=service&servicePlanId=second');
});

const assets = buildSync({
  stdin: {
    contents: `import {createRoot} from 'react-dom/client';
      import {VehicleServicePlans} from './features/service-plans/VehicleServicePlans.jsx';
      import {replaceRouteSearch, workorderDetailSearch} from './app/routes/route-state.js';
      replaceRouteSearch(workorderDetailSearch('job', 'service'));
      createRoot(document.querySelector('main')).render(<VehicleServicePlans workorderId="job" />);`,
    loader: 'jsx', resolveDir: fileURLToPath(new URL('../../../../frontend/src/', import.meta.url)),
  },
  bundle: true, write: false, outfile: '/virtual/plans.js', jsx: 'automatic', format: 'esm',
}).outputFiles;

for (const width of [390, 1440]) test(`service plan link reveals only its target on ${width}px`, async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width, height: 750 } });
    page.setDefaultTimeout(3000);
    const items = ['open', 'resolved', 'cancelled'].map(status => ({
      id: status, status, description: 'QA ' + status, policy: { trigger: 'next_visit' },
    }));
    await page.route('http://localhost/**', route => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/api/service-plans/workorders/job') return route.fulfill({ json: { items } });
      const asset = assets.find(file => file.path === '/virtual' + path);
      if (asset) return route.fulfill({ body: asset.text, contentType: path.endsWith('.js') ? 'text/javascript' : 'text/css' });
      return route.fulfill({ contentType: 'text/html', body: '<link rel="stylesheet" href="/plans.css"><main style="margin-top:150vh"></main><script type="module" src="/plans.js"></script>' });
    });
    for (const id of ['resolved', 'cancelled', 'open', 'missing', '']) {
      await page.goto('http://localhost/?workorder=job&section=service&servicePlanId=' + id);
      await page.getByText('QA open').waitFor({ timeout: 3000 });
      const history = page.locator('.vehicle-service-history');
      assert.equal(await history.evaluate(node => node.open), ['resolved', 'cancelled'].includes(id));
      const selected = page.locator('li[aria-current="true"]');
      if (!id || id === 'missing') {
        assert.equal(await selected.count(), 0);
        continue;
      }
      assert.equal(await selected.locator('strong').textContent(), 'QA ' + id);
      assert.ok(await selected.evaluate(node => node === document.activeElement && node.getBoundingClientRect().top >= 0 && node.getBoundingClientRect().bottom <= innerHeight));
    }
  } finally {
    await browser.close();
  }
});
