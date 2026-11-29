import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';

const database = new URL(process.env.DATABASE_URL || '');
if (!['localhost', '127.0.0.1', '[::1]'].includes(database.hostname) || !/^\/inspection_maintenance_test_[a-f0-9]{32}$/.test(database.pathname) || process.env.RUN_INSPECTION_MAINTENANCE_INTEGRATION !== '1') throw Error('Disposable loopback database required');
const base = 'http://localhost:4218';
const artifacts = await mkdtemp(join(tmpdir(), 'simple-back-navigation-'));
Object.assign(process.env, { PORT: '4218', BETTER_AUTH_URL: base, AUTH_TRUSTED_ORIGINS: base, NODE_ENV: 'development', SAMSARA_SYNC_ON_STARTUP: 'false', WORKORDER_STORAGE_DIR: artifacts });
const { getPool, closePool } = await import('../../src/server/db/pool.js');
const { seedMaintenanceFixture } = await import('./inspection-maintenance-fixture.js');
const { auth } = await import('../../src/server/auth/auth.js');
const pool = getPool(), fixture = await seedMaintenanceFixture(pool);
await pool.query("update user_company_memberships set company_id=$2,role='admin' where user_id=$1", [fixture.otherOfficeId, fixture.companyId]);
await pool.query('insert into user_location_memberships(user_id,location_id,company_id) values($1,$2,$3)', [fixture.otherOfficeId, fixture.locationId, fixture.companyId]);
const positionId = randomUUID(), countId = randomUUID();
await pool.query("insert into inventory_positions(id,company_id,location_id,code,name,kind,usage,can_store,is_pickable,created_by) values($1,$2,$3,'QA-BACK-BIN','Back test bin','bin','storage',true,true,$4)", [positionId, fixture.companyId, fixture.locationId, fixture.otherOfficeId]);
await pool.query("insert into inventory_count_imports(id,company_id,location_id,created_by,source_file_name,source_sha256,row_count) values($1,$2,$3,$4,'back-test.xlsx',$5,1)", [countId, fixture.companyId, fixture.locationId, fixture.otherOfficeId, 'a'.repeat(64)]);
const password = `Back-${randomUUID()}!`, username = `back${randomUUID().replaceAll('-', '').slice(0, 12)}`;
const account = await auth.api.signUpEmail({ body: { name: 'Navigation QA', email: `${username}@example.test`, username, displayUsername: username, password } });
await pool.query('update user_profiles set auth_user_id=$2 where id=$1', [fixture.otherOfficeId, account.user.id]);
const officeUsername = `backoffice${randomUUID().replaceAll('-', '').slice(0, 10)}`;
const officeAccount = await auth.api.signUpEmail({ body: { name: 'Office navigation QA', email: `${officeUsername}@example.test`, username: officeUsername, displayUsername: officeUsername, password } });
await pool.query('update user_profiles set auth_user_id=$2 where id=$1', [fixture.officeId, officeAccount.user.id]);
const server = spawn(process.execPath, ['server.js'], { env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '', browser, page;
server.stdout.on('data', chunk => { log += chunk; }); server.stderr.on('data', chunk => { log += chunk; });
try {
  let ready = false;
  for (let i = 0; i < 100; i++) { if (server.exitCode != null) throw Error(`Server exited: ${log.slice(-2000)}`); try { if ((await fetch(`${base}/health/live`)).ok) { ready = true; break; } } catch {} await new Promise(r => setTimeout(r, 100)); }
  assert.ok(ready, `Server did not start: ${log.slice(-2000)}`);
  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  page = await context.newPage(); page.setDefaultTimeout(12000);
  await page.goto(base); await page.getByLabel('Username or email', { exact: true }).fill(username); await page.locator('#login-password').fill(password); await page.getByRole('button', { name: 'Sign in', exact: true }).click(); await page.locator('#login-password').waitFor({ state: 'hidden' });
  async function visit(query) { await page.goto(`${base}/?${query}`); await page.locator('.role-navigation-rail').waitFor({ state: 'attached' }); }
  async function checkBack(name, role = 'link') {
    const link = page.getByRole(role, { name, exact: true }); await link.waitFor();
    assert.equal(await page.locator('nav.context-breadcrumbs, nav[aria-label="Breadcrumb"], nav[aria-label="Location path"]').count(), 0, `${name}: ancestor navigation remains`);
    for (const width of [320, 390, 720, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate(async () => { await document.fonts.ready; await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))); });
      const geometry = await link.evaluate(el => ({ width: document.documentElement.scrollWidth, height: el.getBoundingClientRect().height, targetWidth: el.getBoundingClientRect().width }));
      if (geometry.width > width + 1) {
        console.error('Overflowing elements:', JSON.stringify(await page.evaluate(() => [...document.querySelectorAll('body *')].map(el => ({tag: el.tagName, class: el.className, width: el.getBoundingClientRect().width, right: el.getBoundingClientRect().right})).filter(el => el.right > innerWidth + 1).slice(0, 30))));
        assert.fail(`${name}/${width}: page overflows ${geometry.width}`);
      }
      if (name === 'Back to Taxes' && [390, 1440].includes(width)) await page.screenshot({ path: join(artifacts, `tax-${width}.png`) });
      assert.ok(geometry.height >= 43.5 && geometry.targetWidth >= 43.5, `${name}/${width}: target too small ${JSON.stringify(geometry)}`);
    }
    return link;
  }
  for (const tab of ['storage-layout', 'templates', 'commercial']) {
    await visit(`adminView=settings&settingsTab=${tab}`);
    const link = await checkBack('Back to Settings');
    await link.focus(); await page.keyboard.press('Enter');
    await page.getByRole('heading', { name: 'Settings', exact: true }).waitFor();
    assert.equal(new URL(page.url()).searchParams.get('settingsTab'), 'integrations');
    await page.goBack();
    await page.getByRole('link', { name: 'Back to Settings', exact: true }).waitFor();
    assert.equal(new URL(page.url()).searchParams.get('settingsTab'), tab, 'Browser Back restores settings detail');
    await page.goForward();
    await page.getByRole('heading', { name: 'Settings', exact: true }).waitFor();
    assert.equal(new URL(page.url()).searchParams.get('settingsTab'), 'integrations', 'Browser Forward restores settings');
    console.log(`PASS ${tab}: keyboard and browser history`);
  }
  await visit('adminView=settings&settingsTab=integrations&integration=samsara');
  await (await checkBack('Back to Settings')).click();
  await page.getByRole('heading', { name: 'Settings', exact: true }).waitFor();
  assert.equal(new URL(page.url()).searchParams.has('integration'), false);
  console.log('PASS integration detail back');

  await visit('adminView=locations');
  const row = page.locator('.admin-location-row').filter({ hasText: 'Maintenance shop' }); await row.click();
  await page.getByRole('heading', { name: 'Maintenance shop', exact: true }).waitFor();
  await (await checkBack('Back to Locations')).click();
  await row.waitFor(); await page.waitForFunction(() => document.activeElement?.classList.contains('admin-location-row'));
  assert.match(await page.evaluate(() => document.activeElement.textContent), /Maintenance shop/);
  console.log('PASS location detail and focus');

  await visit('adminView=modules');
  await page.locator('.admin-modules-location-picker .dropdown-select-trigger').click();
  await page.getByRole('option', { name: 'Maintenance integration', exact: true }).click();
  await page.locator('.dropdown-select-popover').waitFor({ state: 'detached' });
  const card = page.locator('.admin-module-card').first(); await card.waitFor();
  const moduleName = await card.locator('header strong').innerText(); await card.getByRole('button', { name: 'Manage', exact: true }).click();
  await page.getByRole('heading', { name: moduleName, exact: true }).waitFor();
  await (await checkBack('Back to Modules')).click();
  await page.waitForFunction(name => document.activeElement?.closest('.admin-module-card')?.querySelector('header strong')?.textContent.trim() === name, moduleName);
  console.log('PASS module detail and focus');

  await visit(`adminView=settings&settingsTab=taxes&taxLocation=${fixture.locationId}`);
  await page.getByRole('heading', { name: 'Maintenance shop', exact: true }).waitFor(); await page.reload();
  await page.getByRole('heading', { name: 'Maintenance shop', exact: true }).waitFor();
  let taxBack = await checkBack('Back to Taxes');
  const href = await taxBack.getAttribute('href'); assert.ok(href && !new URL(href, base).searchParams.has('taxLocation'));
  for (const modifier of ['ctrlKey', 'metaKey']) {
    const prevented = await taxBack.evaluate((el, key) => { let value; document.addEventListener('click', event => { value = event.defaultPrevented; event.preventDefault(); }, { once: true }); el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, [key]: true })); return value; }, modifier);
    assert.equal(prevented, false, `${modifier} activation was prevented`);
  }
  assert.equal(new URL(page.url()).searchParams.get('taxLocation'), fixture.locationId, 'Modified click changed original page');
  await taxBack.click(); await page.getByRole('button', { name: 'Manage taxes for Maintenance shop' }).waitFor();
  assert.equal(new URL(page.url()).searchParams.has('taxLocation'), false);
  await (await checkBack('Back to Settings')).click(); await page.getByRole('heading', { name: 'Settings', exact: true }).waitFor();
  console.log('PASS tax reload, identity, modified click and both back destinations');

  await visit('adminView=settings&settingsTab=storage-layout');
  await page.locator(`#inventory-shop-${fixture.locationId}`).click();
  const position = page.locator(`#inventory-position-${positionId} .inventory-location-tree-select`);
  await position.click();
  const hierarchyBack = page.getByRole('button', { name: 'Back to location hierarchy', exact: true });
  await hierarchyBack.waitFor();
  assert.equal(await page.locator('nav[aria-label="Location path"]').count(), 0, 'Selected position exposes ancestor navigation');
  await hierarchyBack.click();
  await page.waitForFunction(id => document.activeElement === document.querySelector(`#inventory-position-${id} .inventory-location-tree-select`), positionId);
  console.log('PASS storage position back and focus');

  await visit(`adminView=inventory&view=inventory&inventoryAction=count&countImport=${countId}`);
  await page.getByText('back-test.xlsx', { exact: true }).first().waitFor();
  await (await checkBack('Back to count sheets', 'button')).click();
  assert.equal(new URL(page.url()).searchParams.has('countImport'), false);
  await page.getByText('back-test.xlsx', { exact: true }).first().waitFor();
  console.log('PASS selected count sheet back');

  await visit('adminView=inventory&view=inventory&inventoryAction=count');
  await (await checkBack('Back to Inventory', 'button')).click();
  assert.equal(new URL(page.url()).searchParams.has('inventoryAction'), false);
  console.log('PASS starting inventory list back');
  const officeContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  page = await officeContext.newPage(); page.setDefaultTimeout(12000);
  await page.goto(base); await page.getByLabel('Username or email', { exact: true }).fill(officeUsername); await page.locator('#login-password').fill(password); await page.getByRole('button', { name: 'Sign in', exact: true }).click(); await page.locator('#login-password').waitFor({ state: 'hidden' });
  await visit(`view=inventory&inventoryAction=count&countImport=${countId}`);
  await page.getByText('back-test.xlsx', { exact: true }).first().waitFor();
  await (await checkBack('Back to count sheets', 'button')).click();
  assert.equal(new URL(page.url()).searchParams.has('countImport'), false);
  await (await checkBack('Back to Inventory', 'button')).click();
  assert.equal(new URL(page.url()).searchParams.has('inventoryAction'), false);
  console.log('PASS office selected sheet and count list back');
  await officeContext.close();
  console.log(`PASS browser navigation; artifacts: ${artifacts}`);
} catch (error) {
  console.error(error); if (page) { console.error((await page.locator('body').innerText()).slice(0, 3000)); await page.screenshot({ path: join(artifacts, 'failure.png') }); }
  console.error(`Artifacts: ${artifacts}`); process.exitCode = 1;
} finally {
  if (browser) await browser.close(); server.kill('SIGTERM'); await new Promise(resolve => { if (server.exitCode != null) resolve(); else { server.once('exit', resolve); setTimeout(resolve, 3000); } }); if (server.exitCode == null) server.kill('SIGKILL'); await closePool();
}
