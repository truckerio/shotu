import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import net from 'node:net';
import { chromium } from 'playwright';
import { seedInspectionMaintenanceBase } from './inspection-maintenance-fixture.js';
import { seedWorkorderDocumentsFixture } from './workorder-documents-fixture.js';

const database = new URL(process.env.DATABASE_URL || '');
assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(database.hostname));
assert.match(database.pathname, /^\/inspection_maintenance_test_[a-f0-9]{32}$/);
assert.equal(process.env.RUN_INSPECTION_MAINTENANCE_INTEGRATION, '1');
const port = await new Promise((resolve, reject) => { const listener = net.createServer(); listener.once('error', reject); listener.listen(0, '127.0.0.1', () => { const value = listener.address().port; listener.close(() => resolve(value)); }); });
const base = `http://localhost:${port}`;
const artifacts = await mkdtemp(join(tmpdir(), 'customer-truck-portal-'));
Object.assign(process.env, { HOST: '127.0.0.1', PORT: String(port), BETTER_AUTH_URL: base, AUTH_TRUSTED_ORIGINS: base, NODE_ENV: 'development', SAMSARA_SYNC_ON_STARTUP: 'false', WORKORDER_STORAGE_DIR: artifacts });
const { getPool, closePool } = await import('../../src/server/db/pool.js');
const { auth } = await import('../../src/server/auth/auth.js');
const { permissionsForRole } = await import('../../src/server/auth/permissions.js');
const { markOperationalWorkorderDone, closeOperationalWorkorder } = await import('../../src/server/db/repositories/operational-workorders.repo.js');
const { previewCustomerDocument, issueCustomerDocument } = await import('../../src/server/modules/customer-documents/customer-documents.service.js');
const pool = getPool();
let browser, server, log = '';
const errors = [];
async function json(response) { const value = await response.json(); assert.ok(response.ok(), `${response.status()} ${JSON.stringify(value)}`); return value; }
async function geometry(page, width) {
  await page.setViewportSize({ width, height: 900 });
  const measured = await page.evaluate(() => ({ width: innerWidth, content: document.documentElement.scrollWidth }));
  assert.ok(measured.content <= measured.width + 1, `Horizontal overflow: ${JSON.stringify(measured)}`);
}
async function download(page, button, filename) {
  const events = [], started = Date.now();
  const isExport = request => new URL(request.url()).pathname.startsWith('/api/customer-repair/') && new URL(request.url()).pathname.includes('export');
  const record = (kind, request, extra = {}) => { if (isExport(request)) events.push({ kind, method: request.method(), path: new URL(request.url()).pathname.replace(/\/[0-9a-f-]{36}\//gi, '/[id]/'), elapsedMs: Date.now() - started, ...extra }); };
  const onRequest = request => record('request', request);
  const onResponse = response => record('response', response.request(), { status: response.status(), contentType: response.headers()['content-type']?.split(';')[0] });
  const onFailed = request => record('requestfailed', request);
  page.on('request', onRequest); page.on('response', onResponse); page.on('requestfailed', onFailed);
  try {
    const pending = page.waitForEvent('download'); await button.click(); const result = await pending;
    await result.saveAs(join(artifacts, filename));
    const bytes = await readFile(join(artifacts, filename)); assert.equal(bytes.subarray(0, 5).toString(), '%PDF-'); assert.ok(bytes.length > 1000);
  } catch (error) {
    const alerts = await page.getByRole('alert').allTextContents().catch(() => []);
    const safeText = value => String(value).replace(/https?:\/\/\S+/gi, '[url]').replace(/[a-zA-Z0-9_-]{24,}/g, '[redacted]').slice(0, 300);
    const serverEvents = log.split('\n').flatMap(line => {
      try { const entry = JSON.parse(line); return entry.path?.split('?')[0] === '/api/customer-repair/export' ? [{ path: '/api/customer-repair/export', method: entry.method, status: entry.status, durationMs: entry.durationMs }] : []; } catch { return []; }
    }).slice(-10);
    console.error('Portal download diagnostics:', JSON.stringify({ filename, events, alerts: alerts.map(safeText), button: await button.textContent().catch(() => null), pageErrors: errors.map(safeText).slice(-10), serverEvents }));
    throw error;
  } finally {
    page.off('request', onRequest); page.off('response', onResponse); page.off('requestfailed', onFailed);
  }
}
try {
  const scenarios = [];
  for (const approval of [false, true]) {
    const f = await seedInspectionMaintenanceBase(pool);
    await pool.query("update user_company_memberships set company_id=$2,role='admin' where user_id=$1", [f.otherOfficeId, f.companyId]);
    await pool.query('insert into user_location_memberships(user_id,location_id,company_id) values($1,$2,$3)', [f.otherOfficeId, f.locationId, f.companyId]);
    const customerId = randomUUID(), workorderId = randomUUID();
    await pool.query("insert into customer_directory_customers(id,company_id,name,created_by_user_id,updated_by_user_id) values($1,$2,'QA Customer',$3,$3)", [customerId, f.companyId, f.officeId]);
    await pool.query(`insert into operational_workorders(id,company_id,location_id,asset_id,serial,status,concern,form_data,created_by_user_id)
      values($1,$2,$3,$4,$5,'accepted','QA customer truck report',$6::jsonb,$7)`, [workorderId, f.companyId, f.locationId, f.assetId, `QA-TRUCK-${workorderId.slice(0,8)}`, JSON.stringify({ unitNo: 'QA-MAINT-1', unitType: 'Truck', customerCompanyName: 'QA Customer', customerAccountId: customerId, mileage: '123456' }), f.officeId]);
    await pool.query("insert into workorder_mechanic_assignments(workorder_id,mechanic_user_id,assignment_role,assigned_by_user_id) values($1,$2,'primary',$3)", [workorderId, f.mechanicId, f.officeId]);
    const docs = await seedWorkorderDocumentsFixture(pool, { ...f, workorderId });
    if (!approval) await pool.query(`insert into workorder_authorization_events(company_id,location_id,workorder_id,classification,activation_policy,actor_user_id,authority)
      values($1,$2,$3,'approval_not_required','approval_not_required_v1',$4,'office')`, [f.companyId, f.locationId, workorderId, f.officeId]);
    await pool.query('update workorder_drafts set authorization_classification=$2 where id=$1', [docs.draftId, approval ? 'required_external_customer' : 'approval_not_required']);
    const username = `truckqa${randomUUID().replaceAll('-', '').slice(0,12)}`, password = `QA-${randomUUID()}!`;
    const account = await auth.api.signUpEmail({ body: { name: 'QA Truck Portal', email: `${username}@example.test`, username, password } });
    await pool.query('update user_profiles set auth_user_id=$2 where id=$1', [f.otherOfficeId, account.user.id]);
    const context = { actor: { id: f.officeId, role: 'office' }, companyIds: new Set([f.companyId]), companyRoles: new Map([[f.companyId, 'office']]), locationIds: new Set([f.locationId]), permissions: permissionsForRole('office') };
    // Replace the legacy fixture projection through the real source/issue boundary.
    const version = (await pool.query('select progress_version from operational_workorders where id=$1', [workorderId])).rows[0].progress_version;
    const source = { kind: 'workorder', id: workorderId, expectedVersion: Number(version) };
    const ready = await previewCustomerDocument(context, { companyId: f.companyId, locationId: f.locationId, source, documentType: 'estimate' });
    await issueCustomerDocument(context, { companyId: f.companyId, locationId: f.locationId, source, workorderId, draftId: docs.draftId, documentType: 'estimate', documentId: docs.documentId, predecessorRevisionId: docs.revisionId, expectedFinancialFingerprint: ready.projection.financialFingerprint, recipient: { channel: 'link', customerId }, idempotencyKey: randomUUID() });
    scenarios.push({ ...f, ...docs, customerId, username, password, approval, context });
  }
  server = spawn(process.execPath, ['server.js'], { env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout.on('data', chunk => { log += chunk; }); server.stderr.on('data', chunk => { log += chunk; });
  for (let i = 0; i < 100; i++) { if ((await fetch(`${base}/health/live`).catch(() => null))?.ok) break; if (server.exitCode !== null) throw Error(log); await new Promise(resolve => setTimeout(resolve, 100)); }
  browser = await chromium.launch();
  for (const f of scenarios) {
    const staffContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const staff = await staffContext.newPage(); staff.setDefaultTimeout(15000); staff.on('pageerror', error => errors.push(error.message));
    await staff.goto(base); await staff.getByLabel('Username or email', { exact: true }).fill(f.username); await staff.locator('#login-password').fill(f.password); await staff.getByRole('button', { name: 'Sign in', exact: true }).click(); await staff.locator('#login-password').waitFor({ state: 'hidden' });
    // Real intake interaction reproduces the original asset_id=null bug.
    await staff.goto(`${base}/?view=create`);
    const unit = `QA-RETURN-${f.workorderId.slice(0,8)}`;
    await staff.getByRole('combobox', { name: 'Unit', exact: true }).fill(unit);
    await staff.getByRole('textbox', { name: 'Customer', exact: true }).fill('QA Returning Customer');
    await staff.getByRole('textbox', { name: 'Concern', exact: true }).fill('QA returning customer intake');
    await staff.getByRole('button', { name: 'Unit details', exact: true }).click();
    await staff.getByRole('button', { name: 'Select type', exact: true }).click(); await staff.getByRole('option', { name: 'Truck', exact: true }).click();
    await staff.getByRole('textbox', { name: 'License', exact: true }).fill(`QA-${f.workorderId.slice(0,8)}`); await staff.getByRole('textbox', { name: 'License', exact: true }).press('Escape');
    await staff.getByRole('button', { name: 'Create', exact: true }).click(); await staff.waitForURL(url => url.searchParams.has('workorder'));
    const savedId = new URL(staff.url()).searchParams.get('workorder');
    const saved = (await pool.query('select asset_id,form_data from operational_workorders where id=$1', [savedId])).rows[0];
    assert.ok(saved.asset_id, 'Typed customer truck must save a canonical asset'); assert.ok(saved.form_data.customerAccountId);
    await staff.reload(); await staff.getByRole('button', { name: 'details', exact: true }).click(); await staff.getByText('Service history', { exact: true }).waitFor();
    assert.equal(await staff.getByText('Unit not matched', { exact: true }).count(), 0, 'Reloaded intake keeps its canonical unit');
    await staff.getByRole('textbox', { name: 'VIN no.', exact: true }).press('Escape');
    await staff.goto(`${base}/?view=create`); await staff.getByRole('combobox', { name: 'Unit', exact: true }).fill(unit);
    await staff.getByRole('option', { name: new RegExp(unit) }).waitFor();
    assert.equal((await pool.query('select count(*)::int n from assets where company_id=$1 and unit_no=$2', [f.companyId, unit])).rows[0].n, 1);
    // Existing job-only link stays job-only. Explicit scope is changed in the existing staff controls.
    await staff.goto(`${base}/?workorder=${f.workorderId}&section=chat`); await staff.getByRole('tab', { name: 'Documents', exact: true }).click();
    await staff.getByRole('button', { name: 'Customer link', exact: true }).click(); await staff.getByRole('link', { name: 'Open customer view', exact: true }).waitFor();
    const oldHref = await staff.getByRole('link', { name: 'Open customer view', exact: true }).getAttribute('href');
    const customerContext = await browser.newContext({ viewport: { width: 390, height: 844 } }); const customer = await customerContext.newPage(); customer.setDefaultTimeout(15000); customer.on('pageerror', error => errors.push(error.message));
    await customer.goto(oldHref); await customer.getByRole('button', { name: 'View estimate', exact: true }).waitFor();
    assert.equal(await customer.getByRole('button', { name: 'View truck report', exact: true }).count(), 0);
    const repairLink = staff.getByRole('region', { name: 'Customer repair link', exact: true });
    await repairLink.getByText('More', { exact: true }).click();
    await repairLink.getByRole('button', { name: 'Disable link', exact: true }).click();
    await staff.getByRole('checkbox', { name: 'Include truck report', exact: true }).check();
    const create = staff.getByRole('button', { name: 'Create customer link', exact: true }); if (await create.isVisible()) await create.click();
    await staff.getByRole('link', { name: 'Open customer view', exact: true }).waitFor();
    const href = await staff.getByRole('link', { name: 'Open customer view', exact: true }).getAttribute('href'); assert.notEqual(href, oldHref);
    await customer.goto('about:blank'); await customer.goto(href); await customer.getByRole('button', { name: 'View estimate', exact: true }).click();
    if (f.approval) {
      await customer.getByRole('button', { name: 'Approve estimate', exact: true }).click(); await customer.getByRole('region', { name: 'Estimate response', exact: true }).getByLabel('Your name', { exact: true }).fill('QA Fleet Manager'); await customer.getByRole('button', { name: 'Confirm response', exact: true }).click(); await customer.getByText('Estimate approved', { exact: true }).waitFor();
    } else { await customer.getByText('No approval required', { exact: true }).waitFor(); assert.equal(await customer.getByRole('button', { name: 'Approve estimate', exact: true }).count(), 0); }
    await geometry(customer, 390); await download(customer, customer.getByRole('button', { name: 'Download PDF', exact: true }), `${f.approval}-estimate.pdf`);
    await markOperationalWorkorderDone(f.workorderId, f.mechanicId, { diagnosis: 'QA diagnostics', workPerformed: 'Diagnostic labor', confirmPartsInstalled: true });
    await closeOperationalWorkorder(f.workorderId, f.officeId, 'QA customer truck completion');
    const row = (await pool.query('select progress_version from operational_workorders where id=$1', [f.workorderId])).rows[0];
    const request = { companyId: f.companyId, locationId: f.locationId, documentType: 'invoice', source: { kind: 'workorder', id: f.workorderId, expectedVersion: Number(row.progress_version) } };
    const estimateCheck = await previewCustomerDocument(f.context, { ...request, documentType: 'estimate' });
    assert.ok(estimateCheck.reconciliation.invoiceEligible, JSON.stringify(estimateCheck.reconciliation));
    const preview = await previewCustomerDocument(f.context, request);
    const invoice = await issueCustomerDocument(f.context, { ...request, workorderId: f.workorderId, expectedFinancialFingerprint: preview.projection.financialFingerprint, expectedReconciliationHash: preview.reconciliation.reconciliationHash, recipient: { channel: 'link', customerId: f.customerId }, idempotencyKey: randomUUID() });
    assert.equal(invoice.revision.snapshot.totals.total, '100.00');
    await customer.reload(); await customer.getByRole('button', { name: 'Back to repair', exact: true }).click(); await customer.getByRole('button', { name: 'View invoice', exact: true }).click();
    await geometry(customer, 390); await download(customer, customer.getByRole('button', { name: 'Download PDF', exact: true }), `${f.approval}-invoice.pdf`); await customer.screenshot({ path: join(artifacts, `${f.approval}-invoice-mobile.png`), fullPage: true });
    await customer.getByRole('button', { name: 'Back to repair', exact: true }).click();
    await customer.route('**/api/customer-repair/portal/truck-report?*', route => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { message: 'QA report temporarily unavailable' } }) }), { times: 1 });
    await customer.getByRole('button', { name: 'View truck report', exact: true }).click();
    await customer.getByRole('alert').filter({ hasText: 'QA report temporarily unavailable' }).waitFor();
    await customer.getByRole('button', { name: 'Refresh', exact: true }).click();
    await customer.getByRole('heading', { name: 'Completed service', exact: true }).waitFor();
    for (const width of [1440, 390, 320]) { await geometry(customer, width); await customer.screenshot({ path: join(artifacts, `${f.approval}-report-${width}.png`), fullPage: true }); }
    await customer.getByRole('button', { name: 'View invoice', exact: true }).click();
    await customer.getByRole('region', { name: 'Invoice', exact: true }).waitFor();
    assert.equal(await customer.getByRole('button', { name: 'Approve estimate', exact: true }).count(), 0);
    await customer.getByRole('button', { name: 'Back to report', exact: true }).click();
    await download(customer, customer.getByRole('button', { name: 'Download invoice', exact: true }), `${f.approval}-history-invoice.pdf`);
    await download(customer, customer.getByRole('button', { name: 'Download report', exact: true }), `${f.approval}-truck-report.pdf`);
    await customer.reload(); await customer.getByRole('heading', { name: 'Completed service', exact: true }).waitFor();
    assert.equal(await customer.getByRole('button', { name: 'Approve estimate', exact: true }).count(), 0, 'Report never grants historical approval authority');
    const token = new URL(href).hash.split('=')[1];
    const report = await json(await customer.request.get(`${base}/api/customer-repair/portal/truck-report`, { headers: { 'x-customer-repair-grant': token } }));
    assert.doesNotMatch(JSON.stringify(report), /Private shop|sourceEvidence|unitCost|liveGps/);
    await customerContext.close(); await staffContext.close();
    console.log(`PASS customer truck portal: approval=${f.approval}; intake, returning selection, scoped link, estimate/invoice/report PDF; 1440/390/320`);
  }
  assert.deepEqual(errors, [], 'No browser runtime errors'); console.log(`Artifacts: ${artifacts}`);
} finally {
  if (browser) await browser.close();
  if (server) { server.kill('SIGTERM'); await new Promise(resolve => server.exitCode !== null ? resolve() : server.once('exit', resolve)); }
  await writeFile(join(artifacts, 'server.log'), log); await closePool();
}
