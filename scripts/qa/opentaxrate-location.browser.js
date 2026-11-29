import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { seedNormalCustomerFlowWorkorder } from './customer-normal-flow-fixture.js';
import { checkNormalCustomerFlow } from './customer-normal-flow.browser-checks.js';
import { chromium } from 'playwright';

const database = new URL(process.env.DATABASE_URL || '');
if (!['localhost', '127.0.0.1', '[::1]'].includes(database.hostname) || !/^\/inspection_maintenance_test_[a-f0-9]{32}$/.test(database.pathname) || process.env.RUN_INSPECTION_MAINTENANCE_INTEGRATION !== '1') throw new Error('Disposable loopback database required.');
const baseUrl = 'http://localhost:4212';
await new Promise((resolve, reject) => { const probe = createServer(); probe.once('error', reject); probe.listen(4212, '127.0.0.1', () => probe.close(resolve)); });
Object.assign(process.env, { PORT: '4212', BETTER_AUTH_URL: baseUrl, AUTH_TRUSTED_ORIGINS: baseUrl, NODE_ENV: 'development', SAMSARA_SYNC_ON_STARTUP: 'false', OPENTAXRATE_URL: 'http://localhost:8301' });
delete process.env.QA_LOCATION_TAX_PROVIDER;
delete process.env.OPENTAXRATE_ADDRESS_URL;
const { getPool, closePool } = await import('../../src/server/db/pool.js');
const { seedMaintenanceFixture } = await import('./inspection-maintenance-fixture.js');
const { seedWorkorderDocumentsFixture } = await import('./workorder-documents-fixture.js');
const { auth } = await import('../../src/server/auth/auth.js');
const pool = getPool();
const f = await seedMaintenanceFixture(pool);
await pool.query("update user_company_memberships set company_id=$2,role='admin' where user_id=$1", [f.otherOfficeId, f.companyId]);
await pool.query('insert into user_location_memberships(user_id,location_id,company_id) values($1,$2,$3)', [f.otherOfficeId, f.locationId, f.companyId]);
const docs = await seedWorkorderDocumentsFixture(pool, f);
const normalFixture = await seedNormalCustomerFlowWorkorder(pool, f);
const artifacts = await mkdtemp(join(tmpdir(), "opentax-browser-"));
// Clone the published location profile to company scope without replacing the legal identity.
const companyProfile = randomUUID();
const companyVersion = randomUUID();
await pool.query('insert into customer_document_profiles(id,company_id,created_by_user_id) values($1,$2,$3)', [companyProfile,f.companyId,f.otherOfficeId]);
await pool.query(`insert into customer_document_profile_versions(id,company_id,profile_id,version,shop_identity,document_terms,authorization_text,discount_policy,default_currency,tax_profile_version_id,published_by_user_id,idempotency_key,request_hash,line_tax_policy,estimate_number_prefix,estimate_number_digits,invoice_number_prefix,invoice_number_digits,estimate_validity_days,informational_only)
 select $1,company_id,$2,1,shop_identity,document_terms,authorization_text,discount_policy,default_currency,tax_profile_version_id,$3,$4,request_hash,line_tax_policy,estimate_number_prefix,estimate_number_digits,invoice_number_prefix,invoice_number_digits,estimate_validity_days,informational_only
 from customer_document_profile_versions where id=(select current_version_id from customer_document_profiles where company_id=$5 and location_id=$6)`, [companyVersion,companyProfile,f.otherOfficeId,`qa-company-${randomUUID()}`,f.companyId,f.locationId]);
await pool.query('update customer_document_profiles set current_version_id=$2 where id=$1', [companyProfile,companyVersion]);
// This fixture deliberately represents an existing, customer-billing manual location.
await pool.query("insert into location_tax_setups(location_id,company_id,customer_billing,company_fallback_allowed,version,tax_mode) values($1,$2,true,true,1,'manual') on conflict(location_id) do update set customer_billing=true,company_fallback_allowed=true,tax_mode='manual'", [f.locationId,f.companyId]);
const password = `RealTax-${randomUUID()}!`;
const username = `taxadmin${randomUUID().slice(0,8)}`;
const user = await auth.api.signUpEmail({ body: { name: 'Real tax browser QA', email: `${username}@example.test`, username, displayUsername: username, password } });
await pool.query('update user_profiles set auth_user_id=$2 where id=$1', [f.otherOfficeId, user.user.id]);
const server = spawn(process.execPath, ['server.js'], { env: process.env, stdio: 'ignore' });
let browser;
let page;
try {
  let ready = false;
  for (let i=0; i<100; i++) { try { if ((await fetch(`${baseUrl}/health/ready`)).ok) { ready = true; break; } } catch {} await new Promise(resolve => setTimeout(resolve,100)); }
  assert.ok(ready, 'Disposable app server started on port 4212');
  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  page = await context.newPage(); page.setDefaultTimeout(20000);
  await page.goto(baseUrl);
  await page.getByRole('textbox', { name: 'Username or email', exact: true }).fill(username);
  await page.locator('#login-password').fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.locator('#login-password').waitFor({ state: 'hidden' });
  await page.goto(`${baseUrl}/?adminView=locations`);
  await page.getByRole('button', { name: 'New location', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'New location', exact: true });
  await dialog.getByLabel('Name', { exact: true }).fill('Real tax Chino shop');
  await dialog.getByRole('button', { name: 'Yard', exact: true }).click();
  await page.getByRole('option', { name: 'Shop', exact: true }).click();
  await dialog.getByLabel('Business address', { exact: true }).fill('5350 G St, Chino, CA 91710');
  const creation = page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/admin/locations');
  await dialog.getByRole('button', { name: 'Create location', exact: true }).click();
  const response = await creation; assert.equal(response.status(), 201, await response.text());
  const created = (await response.json()).location;
  await page.getByRole('heading', { name: 'Real tax Chino shop', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Tax settings', exact: true }).click();
  const workspace=page.getByRole('region',{name:'Taxes workspace'});
  async function taxState(id){const response=await page.request.get(`${baseUrl}/api/admin/location-taxes`);assert.equal(response.status(),200);return(await response.json()).locations.find(row=>row.id===id);}
  async function previewAddress(address){await page.getByLabel('Business address',{exact:true}).fill(address);const [response]=await Promise.all([page.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname.endsWith('/setup/preview')),page.getByRole('button',{name:'Check address',exact:true}).click()]);return response;}
  async function activate(){const [response]=await Promise.all([page.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname.endsWith('/setup/apply')),page.getByRole('button',{name:'Use this setup',exact:true}).click()]);assert.equal(response.status(),200,await response.text());await page.getByRole('button',{name:'Change tax setup',exact:true}).waitFor();return(await response.json()).location;}
  await page.getByRole('button',{name:'Change tax setup',exact:true}).waitFor();
  let initial=await taxState(created.id);assert.equal(initial.saved.mode,'automatic');assert.equal(initial.taxSetup.taxRate,'8.75');
  let row=(await pool.query('select * from location_tax_setups where location_id=$1',[created.id])).rows[0];assert.equal(row.provider,'opentaxrate');const firstVersion=row.tax_profile_version_id;
  assert.equal(await page.getByLabel('Business address',{exact:true}).count(),0,'Saved automatic profile shows first');
  await page.reload();await page.getByRole('button',{name:'Change tax setup',exact:true}).waitFor();
  assert.equal((await taxState(created.id)).saved.profileVersionId,firstVersion);
  assert.equal(await page.getByRole('checkbox',{name:'Bill customers from this location'}).count(),0);
  await page.getByRole('button',{name:'Change tax setup',exact:true}).click();
  const invalid=await previewAddress('invalid address');assert.ok(invalid.status()>=400);await page.getByRole('alert').waitFor();
  assert.equal(await page.getByLabel('Business address',{exact:true}).inputValue(),'invalid address');assert.equal((await taxState(created.id)).saved.profileVersionId,firstVersion,'Failed proposed replacement preserves active setup');
  const nyTaxPreview=await previewAddress('350 5th Ave, New York, NY 10118');assert.equal(nyTaxPreview.status(),200,await nyTaxPreview.text());
  assert.equal((await taxState(created.id)).saved.profileVersionId,firstVersion,'Review does not activate new rate');
  const replacement=await activate();assert.equal(replacement.taxSetup.taxRate,'8.875');
  assert.notEqual(replacement.saved.profileVersionId,firstVersion);
  const nyLocation=created.id;
  console.log('PASS real OpenTaxRate saved-first UI: Chino8.75, reload, failed preview retained old, reviewed NewYork8.875 then explicit activation');
  await page.goto(`${baseUrl}/?adminView=settings&settingsTab=taxes&taxLocation=${f.locationId}`);
  await workspace.getByText('QA Workorder tax',{exact:true}).waitFor();
  assert.equal(await page.getByLabel('Business address',{exact:true}).count(),0,'Existing manual blank address remains summary');
  await page.getByRole('button',{name:'Change tax setup',exact:true}).click();
  const caPreview=await previewAddress('5350 G St, Chino, CA 91710');assert.equal(caPreview.status(),200,await caPreview.text());await activate();
  assert.equal((await taxState(f.locationId)).taxSetup.taxRate,'8.75');
  console.log('PASS existing manual profile explicitly changed to automatic after review');
  const diagnosticEvents = [];
  page.on('response', async response => {
    const request = response.request(); const path = new URL(response.url()).pathname;
    if ((request.method() === 'PATCH' && path.startsWith('/api/office/workorders/')) || (request.method() === 'POST' && path === '/api/customer-documents/previews')) {
      let body; try { body = await response.json(); } catch { body = null; }
      diagnosticEvents.push({ method: request.method(), path, request: request.postDataJSON(), status: response.status(), response: body });
    }
  });
  // Classify each real priced workorder using the same controls staff use.
  async function classify(workorderId) {
    await page.goto(`${baseUrl}/?workorder=${workorderId}&section=parts`);
    const labor = page.locator('label').filter({ hasText: /^Labor type/ }).locator('.dropdown-select-trigger');
    await labor.click();
    await page.getByRole('option', { name: 'Repair or maintenance', exact: true }).click();
    const parts = page.locator('label').filter({ hasText: /^Parts on this job/ }).locator('.dropdown-select-trigger');
    await parts.click();
    await page.getByRole('option', { name: 'Replacement parts only', exact: true }).click();
    await page.getByLabel(/Standard customer repair at this shop/).check();
    let persisted = false;
    for (let attempt = 0; attempt < 100; attempt++) {
      const form = (await pool.query('select form_data from operational_workorders where id=$1', [workorderId])).rows[0]?.form_data;
      if (form?.laborTaxKind === 'ordinary_repair' && form?.partsTaxKind === 'replacement_parts' && form?.repairTaxConfirmed === true) { persisted = true; break; }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    if (!persisted) console.error('DIAGNOSTIC unsaved events', JSON.stringify(diagnosticEvents), 'DB', JSON.stringify((await pool.query('select form_data from operational_workorders where id=$1', [workorderId])).rows[0]));
    assert.ok(persisted, 'Tax classifications and confirmation are persisted on the server before reload');
    await page.reload();
    await labor.getByText('Repair or maintenance', { exact: true }).waitFor();
    await parts.getByText('Replacement parts only', { exact: true }).waitFor();
    assert.equal(await page.getByLabel(/Standard customer repair at this shop/).isChecked(), true);
  }
  await classify(docs.workorderId);
  console.log('PASS classified workorder detail persists through reload');
  await pool.query('update location_tax_setups set customer_billing=false where location_id=$1',[f.locationId]);
  // The customer directory is company-scoped; the same customer can use both shops.
  const {resolveWorkorderCustomerIdentity}=await import('../../src/server/db/repositories/customer-directory.repo.js');
  const customer=await resolveWorkorderCustomerIdentity({companyId:f.companyId,actorId:f.otherOfficeId,formData:{customerCompanyName:'Local Customer Flow'}});
  assert.ok(customer.formData.customerAccountId,'Resolved company-wide customer identity');
  await pool.query('update operational_workorders set form_data=form_data || $2::jsonb where id=$1',[normalFixture.workorderId,JSON.stringify(customer.formData)]);
  await classify(normalFixture.workorderId);
  const bound = (await pool.query('select tax_profile_version_id from location_tax_setups where location_id=$1', [f.locationId])).rows[0].tax_profile_version_id;
  const commercialBefore = (await pool.query('select current_version_id from customer_document_profiles where company_id=$1 and location_id=$2', [f.companyId,f.locationId])).rows[0].current_version_id;
  try { await checkNormalCustomerFlow({ page, browser, baseUrl, fixture: normalFixture, pool, artifacts }); }
  catch (error) {
    console.error('DIAGNOSTIC normal form_data', JSON.stringify((await pool.query('select form_data from operational_workorders where id=$1', [normalFixture.workorderId])).rows[0]));
    console.error('DIAGNOSTIC requests', JSON.stringify(diagnosticEvents));
    throw error;
  }
  const revisions = (await pool.query("select r.snapshot->>'taxProfileVersionId' as tax_profile_version_id,r.profile_version_id,r.tax_total from customer_document_revisions r join customer_documents d on d.id=r.document_id where d.workorder_id=$1 and d.document_type='estimate' order by r.revision_number", [normalFixture.workorderId])).rows;
  assert.ok(revisions.length >= 2);
  for (const revision of revisions) {
    assert.equal(revision.tax_profile_version_id, bound);
    assert.equal(revision.profile_version_id, commercialBefore);
    assert.equal(Number(revision.tax_total), 0);
  }
  assert.equal((await pool.query('select current_version_id from customer_document_profiles where company_id=$1 and location_id=$2', [f.companyId,f.locationId])).rows[0].current_version_id, commercialBefore);
  console.log('PASS automatic-tax Estimate, customer approval, chat and revision preserve verified rate binding and commercial profile');
  const nyFixture=await seedNormalCustomerFlowWorkorder(pool,{...f,locationId:nyLocation});
  for(const workorderId of [nyFixture.workorderId])await pool.query('update operational_workorders set form_data=form_data || $2::jsonb where id=$1',[workorderId,JSON.stringify(customer.formData)]);
  await classify(nyFixture.workorderId);
  await page.getByRole('tab',{name:'Chat',exact:true}).click();
  await page.getByRole('tab',{name:'Customer',exact:true}).click();
  await page.getByRole('button',{name:'Prepare Estimate',exact:true}).click();
  const nyPreview=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/customer-documents/previews' && response.request().method()==='POST');
  await page.getByRole('button',{name:'Review Estimate',exact:true}).click();
  const nyResponse=await nyPreview;assert.equal(nyResponse.status(),200,await nyResponse.text());
  const nyBody=await nyResponse.json();
  const nyProjection=nyBody.projection;
  assert.equal(nyProjection.totals.tax,'26.63','New York ordinary repair labor uses its own location rate');
  const nyIssue=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/customer-documents/revisions' && response.request().method()==='POST');
  await page.getByRole('button',{name:'Issue Estimate',exact:true}).click();
  const nyIssued=await nyIssue;assert.equal(nyIssued.status(),201,await nyIssued.text());
  const nyCommand=nyIssued.request().postDataJSON();
  const mismatch=await page.request.post(`${baseUrl}/api/customer-documents/previews`,{data:{companyId:f.companyId,locationId:f.locationId,documentType:'estimate',source:nyCommand.source,adjustments:{}}});
  assert.equal(mismatch.status(),404,'A different location cannot be substituted for the saved Workorder location');
  const byLocation=(await pool.query("select d.location_id,r.snapshot->>'taxProfileVersionId' as tax_id,r.snapshot->'customer' as customer,r.tax_total from customer_documents d join customer_document_revisions r on r.document_id=d.id where d.workorder_id=any($1::uuid[]) and d.document_type='estimate' order by d.location_id,r.revision_number",[[normalFixture.workorderId,nyFixture.workorderId]])).rows;
  assert.equal(new Set(byLocation.map(r=>r.tax_id)).size,2,'Same customer uses distinct location tax bindings');
  assert.ok(byLocation.every(r=>r.customer.company==='Local Customer Flow'));
  const customerIds=(await pool.query("select form_data->>'customerAccountId' as customer_id from operational_workorders where id=any($1::uuid[])",[[normalFixture.workorderId,nyFixture.workorderId]])).rows;
  assert.ok(customerIds.every(row=>row.customer_id===customer.formData.customerAccountId),'Both locations bill the same customer directory account');
  console.log('PASS same customer at California/New York shops uses its Workorder location; mismatched location rejected');
  // Reopen the California revised Estimate, accept it in the real customer UI,
  // then seed completion status so invoice review can exercise actual pricing.
  await page.goto(`${baseUrl}/?workorder=${normalFixture.workorderId}&section=documents`);
  await page.getByRole('tab',{name:'Documents',exact:true}).click();
  await page.screenshot({path:join(artifacts,'before-invoice-customer-link.png'),fullPage:true});
  await Promise.all([page.waitForResponse(response=>new URL(response.url()).pathname===`/api/customer-repair/workorders/${normalFixture.workorderId}/links` && response.request().method()==='POST'),page.getByRole('button',{name:'Customer link',exact:true}).click()]);
  const href=await page.getByRole('link',{name:'Open customer view',exact:true}).getAttribute('href');
  const customerContext=await browser.newContext({viewport:{width:390,height:844}});const customerPage=await customerContext.newPage();
  try {
    await customerPage.goto(href);
    await customerPage.getByRole('button',{name:'View estimate',exact:true}).click();
    await customerPage.getByRole('button',{name:'Approve estimate',exact:true}).click();
    await customerPage.getByRole('region',{name:'Estimate response',exact:true}).getByLabel('Your name',{exact:true}).fill('Local Test Customer');
    await customerPage.getByRole('button',{name:'Confirm response',exact:true}).click();
    await customerPage.getByText('Estimate approved',{exact:true}).waitFor();
  } finally {await customerContext.close();}
  await pool.query("update operational_workorders set status='mechanic_done',mechanic_done_at=now() where id=$1",[normalFixture.workorderId]);
  await page.reload();
  await page.getByRole('tab',{name:'Documents',exact:true}).click();
  await page.getByRole('button',{name:'Review Invoice',exact:true}).click();
  const invoiceResponse=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/customer-documents/revisions' && response.request().method()==='POST');
  await page.getByRole('button',{name:'Issue final Invoice',exact:true}).click();
  const invoiceIssued=await invoiceResponse;assert.equal(invoiceIssued.status(),201,await invoiceIssued.text());
  const invoice=(await invoiceIssued.json()).revision;
  assert.equal(invoice.snapshot.taxProfileVersionId,bound);
  assert.equal(invoice.snapshot.totals.tax,'0.00');
  await page.screenshot({path:join(artifacts,'invoice-issued.png'),fullPage:true});
  console.log(`PASS full local Estimate -> customer approval -> completed fixture -> final Invoice; retained correct location and immutable tax profile. Artifacts: ${artifacts}`);

} catch (error) {
  if (page) { try { await page.screenshot({ path: join(artifacts, 'failure.png'), fullPage: true }); console.error(`Failure screenshot: ${join(artifacts, 'failure.png')}`); } catch {} }
  throw error;
} finally { await browser?.close(); server.kill(); await closePool(); }
