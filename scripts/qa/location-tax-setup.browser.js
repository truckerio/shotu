import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';

// Real app/API/database with a disposable HTTP tax/address fixture. This test
// proves UI behavior, not the accuracy of rates returned by an external service.
const database=new URL(process.env.DATABASE_URL||'');
if(!['localhost','127.0.0.1','[::1]'].includes(database.hostname)||!/^\/inspection_maintenance_test_[a-f0-9]{32}$/.test(database.pathname)||process.env.RUN_INSPECTION_MAINTENANCE_INTEGRATION!=='1')throw Error('Disposable loopback database required.');
const baseUrl='http://localhost:4211';
const provider=createServer((req,res)=>{
  const url=new URL(req.url,'http://localhost');
  res.setHeader('content-type','application/json');
  if(url.pathname==='/geocoder/locations/onelineaddress'){
    const address=url.searchParams.get('address')||'';const [street,city,tail]=address.split(',').map(s=>s.trim());
    if(!street||!city||!tail||street.startsWith('998'))return res.end(JSON.stringify({result:{addressMatches:[]}}));
    const [state,zip]=tail.split(/\s+/);const words=street.split(' ');words.shift();const suffixType=words.pop();
    return res.end(JSON.stringify({result:{addressMatches:[{matchedAddress:`${street}, ${city}, ${state}, ${zip}`,addressComponents:{streetName:words.join(' '),suffixType,city,state,zip}}]}}));
  }
  if(url.searchParams.get('street')?.startsWith('999')){res.statusCode=503;return res.end('{}');}
  const state=url.searchParams.get('state');const rate=state==='CA'?0.0825:state==='NY'?0.08875:state==='OR'?0:0.056;
  res.end(JSON.stringify({state,rate,source:'disposable-browser-fixture',match:state==='OR'?'statewide':'street',parts:[{kind:'state',code:state,name:'Fixture sales tax',rate}]}));
});
await new Promise(resolve=>provider.listen(0,'127.0.0.1',resolve));
Object.assign(process.env,{PORT:'4211',BETTER_AUTH_URL:baseUrl,AUTH_TRUSTED_ORIGINS:baseUrl,NODE_ENV:'development',SAMSARA_SYNC_ON_STARTUP:'false',OPENTAXRATE_URL:`http://127.0.0.1:${provider.address().port}`,OPENTAXRATE_ADDRESS_URL:`http://127.0.0.1:${provider.address().port}`});
process.env.BETTER_AUTH_SECRET ||= `disposable-tax-proposal-${randomUUID()}-${randomUUID()}`;
delete process.env.QA_LOCATION_TAX_PROVIDER;
const {getPool,closePool}=await import('../../src/server/db/pool.js');
const {seedMaintenanceFixture}=await import('./inspection-maintenance-fixture.js');
const {seedWorkorderDocumentsFixture}=await import('./workorder-documents-fixture.js');
const {auth}=await import('../../src/server/auth/auth.js');
const pool=getPool(),f=await seedMaintenanceFixture(pool);
await pool.query("update user_company_memberships set company_id=$2,role='admin' where user_id=$1",[f.otherOfficeId,f.companyId]);
await pool.query('insert into user_location_memberships(user_id,location_id,company_id) values($1,$2,$3)',[f.otherOfficeId,f.locationId,f.companyId]);
const docs=await seedWorkorderDocumentsFixture(pool,f);
const initialIssued=(await pool.query('select snapshot,content_hash from customer_document_revisions where id=$1',[docs.revisionId])).rows[0];
const password=`LocalTax-${randomUUID()}!`,accounts=[];
for(const [role,id] of [['admin',f.otherOfficeId],['office',f.officeId]]){
 const username=`savedtax${role}${randomUUID().slice(0,8)}`;
 const user=await auth.api.signUpEmail({body:{name:'Saved tax QA',email:`${username}@example.test`,username,displayUsername:username,password}});
 await pool.query('update user_profiles set auth_user_id=$2 where id=$1',[id,user.user.id]);accounts.push({role,username});
}
const artifacts=await mkdtemp(join(tmpdir(),'saved-tax-ui-'));
const dist=join(artifacts,'dist');
const build=spawnSync(process.execPath,['node_modules/vite/bin/vite.js','build','--config','frontend/vite.config.js','--outDir',dist],{stdio:'inherit'});
assert.equal(build.status,0,'Tax browser regression requires a fresh isolated frontend build');
const loader=join(artifacts,'frontend-loader.mjs');
await writeFile(loader,`import { registerHooks } from 'node:module';\nregisterHooks({load(url,context,next){const result=next(url,context);if(url===${JSON.stringify(new URL('../../server.js',import.meta.url).href)})return {...result,source:String(result.source).replace('const frontendDistDir = join(__dirname, "frontend", "dist");',${JSON.stringify(`const frontendDistDir = ${JSON.stringify(dist)};`)})};return result;}});\n`);
const server=spawn(process.execPath,['--import',loader,'server.js'],{env:{...process.env,WORKORDER_STORAGE_DIR:join(artifacts,'storage')},stdio:'ignore'});
let browser,page;
try{
 let ready=false;for(let i=0;i<100;i++){try{if((await fetch(`${baseUrl}/health/ready`)).ok){ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,100));}assert.ok(ready);
 browser=await chromium.launch();const context=await browser.newContext({viewport:{width:1440,height:900}});page=await context.newPage();page.setDefaultTimeout(12000);
 const workspace=page.getByRole('region',{name:'Taxes workspace'});
 async function signIn(target,account){await target.goto(baseUrl);await target.getByRole('textbox',{name:'Username or email',exact:true}).fill(account.username);await target.locator('#login-password').fill(password);await target.getByRole('button',{name:'Sign in',exact:true}).click();await target.locator('#login-password').waitFor({state:'hidden'});}
 async function taxes(id){await page.goto(`${baseUrl}/?adminView=settings&settingsTab=taxes&taxLocation=${id}`);await workspace.getByRole('link',{name:'Back to Taxes',exact:true}).waitFor({timeout:25000});}
 async function state(id){const result=await page.request.get(`${baseUrl}/api/admin/location-taxes`);assert.equal(result.status(),200);return(await result.json()).locations.find(x=>x.id===id);}
 async function configSnapshot(id){return{location:(await pool.query('select address from locations where id=$1',[id])).rows[0],setup:(await pool.query('select * from location_tax_setups where location_id=$1',[id])).rows[0]||null,audits:(await pool.query('select count(*)::int n from location_tax_setup_audit where location_id=$1',[id])).rows[0].n,versions:(await pool.query('select count(*)::int n from inventory_tax_profile_versions where company_id=$1',[f.companyId])).rows[0].n};}
 async function previewAutomatic(address){if(!await page.getByLabel('Business address',{exact:true}).count()){if(await page.getByRole('button',{name:'Change address',exact:true}).count())await page.getByRole('button',{name:'Change address',exact:true}).click();else{await page.getByRole('textbox',{name:'ZIP code',exact:true}).fill(address.match(/(\d{5})$/)[1]);await page.getByRole('button',{name:'Find tax settings',exact:true}).click();}}await page.getByLabel('Business address',{exact:true}).fill(address);const [response]=await Promise.all([page.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname.endsWith('/setup/preview')),page.getByRole('button',{name:'Check address',exact:true}).click()]);return response;}
 async function apply(){const [response]=await Promise.all([page.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname.endsWith('/setup/apply')),page.getByRole('button',{name:'Use this setup',exact:true}).click()]);assert.deepEqual(Object.keys(response.request().postDataJSON()).sort(),['capability','expectedVersion','idempotencyKey']);assert.equal(response.status(),200,await response.text());await page.getByRole('button',{name:'Change tax setup',exact:true}).waitFor();return(await response.json()).location;}
 async function chooseProfile(name){await page.locator('label').filter({hasText:/^Tax profile/}).locator('.dropdown-select-trigger').click();await page.getByRole('option',{name:new RegExp(name)}).click();await page.getByRole('button',{name:'Review profile',exact:true}).click();await page.getByRole('heading',{name:'Review tax setup',exact:true}).waitFor();}
 await signIn(page,accounts[0]);await (await import('./guided-business-checks.js')).guidedBusinessChecks({pool,page,baseUrl,admin:f.otherOfficeId});await taxes(f.locationId);
 await workspace.getByText('QA Workorder tax',{exact:true}).waitFor();
 assert.equal(await page.getByLabel('Business address',{exact:true}).count(),0,'Saved manual profile opens as summary even without an address');
 assert.equal(await page.getByText('Manual tax ready',{exact:true}).count(),0,'No bare implementation status');
 assert.equal(await page.getByRole('checkbox',{name:'Bill customers from this location'}).count(),0);
 await page.reload();await workspace.getByText('QA Workorder tax',{exact:true}).waitFor();
 const before=await configSnapshot(f.locationId);
 await page.getByRole('button',{name:'Change tax setup',exact:true}).click();
 await page.getByRole('checkbox',{name:'Standard customer repairs at this shop',exact:true}).check();
 await page.getByRole('textbox',{name:'ZIP code',exact:true}).waitFor();
 assert.equal(await page.getByLabel('Business address',{exact:true}).count(),0,'Start with ZIP rather than repeating a location form');
 for(const width of [1440,768,390]) {
   await page.setViewportSize({width,height:900});
   assert.equal(await page.evaluate(()=>innerWidth),width,'Verify actual ZIP-entry viewport');
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),`ZIP entry no overflow at ${width}`);
   await page.screenshot({path:join(artifacts,`zip-entry-${width}.png`),fullPage:true});
 }
 await page.setViewportSize({width:1440,height:900});
 await page.getByRole('textbox',{name:'ZIP code',exact:true}).fill('9000');
 await page.getByRole('button',{name:'Find tax settings',exact:true}).click();
 await page.getByRole('alert').filter({hasText:'Enter a five-digit ZIP code.'}).waitFor();
 assert.equal(await page.getByLabel('Business address',{exact:true}).count(),0);
 assert.deepEqual(await configSnapshot(f.locationId),before,'Invalid ZIP does not mutate saved settings');
 await page.screenshot({path:join(artifacts,'zip-invalid.png'),fullPage:true});
 await page.getByRole('textbox',{name:'ZIP code',exact:true}).fill('90001');
 await page.getByRole('button',{name:'Find tax settings',exact:true}).click();
 await page.getByLabel('Business address',{exact:true}).waitFor();
 assert.deepEqual(await configSnapshot(f.locationId),before,'ZIP alone cannot activate or create a guessed tax setup');
 const initialPreview=await previewAutomatic('100 Main St, Test City, CA 90001');assert.equal(initialPreview.status(),200);assert.equal(initialPreview.request().postDataJSON().defaultTransactionContext,'ordinary_retail_repair');
 await page.getByRole('heading',{name:'Review tax setup',exact:true}).waitFor();
 assert.deepEqual(await configSnapshot(f.locationId),before,'Preview does not write address, profiles, setup or audit');
 await page.getByRole('button',{name:'Cancel',exact:true}).click();assert.deepEqual(await configSnapshot(f.locationId),before,'Cancel leaves existing setup untouched');
 await page.getByRole('button',{name:'Change tax setup',exact:true}).click();
 const failure=await previewAutomatic('999 Main St, Test City, CA 90001');assert.ok(failure.status()>=400);await page.getByRole('alert').waitFor();
 assert.equal(await page.getByLabel('Business address',{exact:true}).inputValue(),'999 Main St, Test City, CA 90001');assert.deepEqual(await configSnapshot(f.locationId),before);
 assert.match(await page.getByRole('alert').innerText(),/tax lookup.*unavailable/i);
 const ambiguous=await previewAutomatic('998 Main St, Test City, CA 90001');assert.ok(ambiguous.status()>=400);assert.deepEqual(await configSnapshot(f.locationId),before);
 const unsupported=await previewAutomatic('100 Main St, Reno, NV 89501');assert.ok(unsupported.status()>=400);assert.deepEqual(await configSnapshot(f.locationId),before);
 await page.getByRole('button',{name:'Cancel',exact:true}).click();
 console.log('PASS saved manual/blank address/reload; automatic preview, Cancel, unavailable/ambiguous/unsupported all preserve active config');
 // Explicit manual profile creation persists a reusable profile, not a location activation.
 await page.getByRole('button',{name:'Change tax setup',exact:true}).click();await page.getByText('More options',{exact:true}).click();

 await page.getByLabel('Tax profile name',{exact:true}).fill('Replacement shop tax');await page.getByLabel('Jurisdiction',{exact:true}).fill('California');
 await page.getByLabel('Tax name 1',{exact:true}).fill('Shop sales tax');await page.getByLabel('Tax rate % 1',{exact:true}).fill('6.5');await page.getByLabel('Tax change reason',{exact:true}).fill('Disposable browser replacement');
 await page.getByRole('button',{name:'Save tax profile',exact:true}).click();await page.getByRole('heading',{name:'Review tax setup',exact:true}).waitFor();
 assert.deepEqual((await configSnapshot(f.locationId)).setup,before.setup,'Creating reusable manual profile has not assigned it');
 await page.getByRole('button',{name:'Cancel',exact:true}).click();
 await page.getByRole('button',{name:'Change tax setup',exact:true}).click();await chooseProfile('Replacement shop tax');
 const requests=[];let loseOnce=true;
 await page.route(`**/api/admin/location-taxes/${f.locationId}/setup/apply`,async route=>{requests.push(route.request().postDataJSON());if(loseOnce){loseOnce=false;const response=await route.fetch();assert.equal(response.status(),200);return route.abort('failed');}return route.continue();});
 await page.getByRole('button',{name:'Use this setup',exact:true}).click();await page.getByRole('alert').waitFor();
 await apply();assert.equal(requests[0].idempotencyKey,requests[1].idempotencyKey,'Lost response replay uses original activation key');
 await page.unroute(`**/api/admin/location-taxes/${f.locationId}/setup/apply`);
 const manual=await state(f.locationId);assert.equal(manual.saved.name,'Replacement shop tax');assert.equal(manual.saved.components[0].rate,'6.5');assert.equal(manual.saved.mode,'manual');
 await page.getByText('More options',{exact:true}).click();await page.getByRole('heading',{name:'Previous tax setups',exact:true}).waitFor();await page.getByRole('listitem').filter({hasText:'QA Workorder tax'}).locator('summary').click();await page.getByText('QA sales tax: 0%',{exact:true}).waitFor();await workspace.locator('.location-tax-profile > p').filter({hasText:/^Shop sales tax: 6[.]5%$/}).waitFor();await page.getByText('More options',{exact:true}).click();
 const beforeLegacy=await configSnapshot(f.locationId);
 for(const address of ['100 Main St, Test City, CA 90001','999 Main St, Test City, CA 90001']){
  const legacy=await page.request.post(`${baseUrl}/api/admin/location-taxes/${f.locationId}/setup`,{data:{address,mode:'automatic',expectedVersion:manual.taxSetup.version,idempotencyKey:randomUUID()}});
  assert.equal(legacy.status(),409,await legacy.text());assert.equal((await legacy.json()).code,'LOCATION_TAX_PREVIEW_REQUIRED');assert.deepEqual(await configSnapshot(f.locationId),beforeLegacy,'Legacy direct save cannot bypass staged review');
 }
 console.log('PASS create/select/review manual profile; explicit activation, replay after lost response, history and immutable previous setup');
 // Proposed address is committed only with activation; actual later address changes force review.
 await page.getByRole('button',{name:'Change tax setup',exact:true}).click();await page.getByRole('checkbox',{name:'Standard customer repairs at this shop',exact:true}).check();const contextPreview=await previewAutomatic('100 Main St, Test City, CA 90001');assert.equal(contextPreview.status(),200);assert.equal(contextPreview.request().postDataJSON().defaultTransactionContext,'ordinary_retail_repair');await apply();
 const auto=await state(f.locationId);assert.equal(auto.saved.mode,'automatic');assert.equal(Number(auto.saved.components[0].rate),8.25);
 await page.reload();await page.getByRole('button',{name:'Change tax setup',exact:true}).click();
 assert.equal(await page.getByRole('checkbox',{name:'Standard customer repairs at this shop',exact:true}).isChecked(),true,'Saved location context reloads before the next tax review');
 assert.equal(await page.getByRole('textbox',{name:'ZIP code',exact:true}).inputValue(),'90001','Reuse the saved ZIP after reload');
 assert.equal(await page.getByLabel('Business address',{exact:true}).count(),0,'A saved complete address is not asked for again');
 await page.screenshot({path:join(artifacts,'zip-saved-address.png'),fullPage:true});
 const savedBefore=await configSnapshot(f.locationId);
 for (const [postalCode,status] of [['bad',400],['',400],['10001',409]]) {
   const rejected=await page.request.post(`${baseUrl}/api/admin/location-taxes/${f.locationId}/setup/preview`,{data:{kind:'automatic',postalCode,expectedVersion:auto.taxSetup.version}});
   assert.equal(rejected.status(),status,await rejected.text());
 }
 assert.deepEqual(await configSnapshot(f.locationId),savedBefore,'Direct API invalid/mismatched ZIP cannot fall back to the saved address');
 const [savedPreview]=await Promise.all([page.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname.endsWith('/setup/preview')),page.getByRole('button',{name:'Find tax settings',exact:true}).click()]);
 assert.equal(savedPreview.status(),200,await savedPreview.text());
 const savedAddress='100 Main St, Test City, CA 90001';
 assert.deepEqual(savedPreview.request().postDataJSON(),{kind:'automatic',address:savedAddress,postalCode:'90001',expectedVersion:auto.taxSetup.version,defaultTransactionContext:'ordinary_retail_repair'});
 assert.equal((await savedPreview.json()).proposal.address,savedAddress);
 await page.getByRole('heading',{name:'Review tax setup',exact:true}).waitFor();
 assert.deepEqual(await configSnapshot(f.locationId),savedBefore,'Reusing ZIP/address only previews');
 await page.screenshot({path:join(artifacts,'zip-saved-address-review.png'),fullPage:true});
 const reapplied=await apply();
 assert.equal(reapplied.taxSetup.version,auto.taxSetup.version+1,'Explicit application saves the ZIP-based proposal');
 assert.equal(Number(reapplied.saved.components[0].rate),8.25);
 const appliedSnapshot=await configSnapshot(f.locationId);
 assert.deepEqual(appliedSnapshot.location,savedBefore.location,'Matching ZIP keeps the saved address');
 assert.equal(appliedSnapshot.audits,savedBefore.audits+1);
 await page.reload();
 await workspace.getByRole('status').filter({hasText:/^Saved$/}).waitFor();
 assert.equal(Number((await state(f.locationId)).saved.components[0].rate),8.25);
 await page.screenshot({path:join(artifacts,'zip-saved-address-applied.png'),fullPage:true});
 await page.getByRole('button',{name:'Change tax setup',exact:true}).click();
 await page.getByRole('textbox',{name:'ZIP code',exact:true}).fill('10001');
 await page.getByRole('button',{name:'Find tax settings',exact:true}).click();
 await page.getByLabel('Business address',{exact:true}).waitFor();
 assert.deepEqual(await configSnapshot(f.locationId),appliedSnapshot,'A different ZIP requests missing address details without changing the setup');
 await page.screenshot({path:join(artifacts,'zip-address-required.png'),fullPage:true});
 await page.getByRole('button',{name:'Cancel',exact:true}).click();
 console.log('PASS ZIP-first missing/invalid input, saved ZIP/address reuse after reload, different ZIP address requirement, no preview writes');
 await pool.query('update locations set address=$2 where id=$1',[f.locationId,'200 Main St, New York, NY 10001']);
 await page.reload();await page.getByRole('status').filter({hasText:'Needs review'}).waitFor();
 const invalidated=await state(f.locationId);assert.equal(invalidated.saved.profileVersionId,reapplied.saved.profileVersionId,'Prior saved profile remains visible after real address change');assert.equal(invalidated.saved.validity,'needs_review');
 await page.getByRole('button',{name:'Change tax setup',exact:true}).click();await previewAutomatic('200 Main St, New York, NY 10001');await apply();
 assert.notEqual((await state(f.locationId)).saved.profileVersionId,reapplied.saved.profileVersionId);
 assert.deepEqual((await pool.query('select snapshot,content_hash from customer_document_revisions where id=$1',[docs.revisionId])).rows[0],initialIssued,'Issued document retains original tax snapshot');
 // A separate legacy location explicitly permits a company default.
 const companyProfile=randomUUID(),companyVersion=randomUUID(),defaultLocation=randomUUID();
 await pool.query('insert into customer_document_profiles(id,company_id,created_by_user_id) values($1,$2,$3)',[companyProfile,f.companyId,f.otherOfficeId]);
 await pool.query(`insert into customer_document_profile_versions(id,company_id,profile_id,version,shop_identity,document_terms,authorization_text,discount_policy,default_currency,tax_profile_version_id,published_by_user_id,idempotency_key,request_hash,line_tax_policy)
 select $1,company_id,$2,1,shop_identity,document_terms,authorization_text,discount_policy,default_currency,tax_profile_version_id,published_by_user_id,$3,request_hash,line_tax_policy from customer_document_profile_versions where id=$4`,[companyVersion,companyProfile,randomUUID(),docs.profileVersionId]);
 await pool.query('update customer_document_profiles set current_version_id=$2 where id=$1',[companyProfile,companyVersion]);
 await pool.query("insert into locations(id,company_id,name) values($1,$2,'Company default shop')",[defaultLocation,f.companyId]);
 await pool.query("insert into location_tax_setups(location_id,company_id,customer_billing,company_fallback_allowed,version,tax_mode) values($1,$2,true,true,1,'manual')",[defaultLocation,f.companyId]);
 console.log('PASS automatic replacement, persisted address review and immutable issued snapshot');
 await taxes(defaultLocation);await workspace.locator('p').filter({hasText:/^Company default(?: ·|$)/}).waitFor();assert.equal(await page.getByLabel('Business address',{exact:true}).count(),0);
 const blankResponse=await page.request.post(`${baseUrl}/api/admin/locations`,{data:{companyId:f.companyId,name:'Fleet yard without tax',type:'yard',idempotencyKey:randomUUID()}});assert.equal(blankResponse.status(),201,await blankResponse.text());const blankId=(await blankResponse.json()).location.id;
 await taxes(blankId);await page.getByText('Tax isn’t set up.',{exact:true}).waitFor();assert.equal(await page.getByLabel('Business address',{exact:true}).count(),0);await page.getByRole('button',{name:'Set up tax',exact:true}).click();await page.getByRole('textbox',{name:'ZIP code',exact:true}).waitFor();
 assert.equal((await pool.query('select active from locations where id=$1',[blankId])).rows[0].active,true);
 await page.getByRole('button',{name:'Enter address',exact:true}).click();
 const entered='100 Main St, Phoenix, AZ 85001';
 const initialLocation=await state(blankId);
 const staleSave=async (expectedAddress,version)=>page.request.patch(`${baseUrl}/api/admin/locations/${blankId}`,{data:{
   address:'12 Other St, Phoenix, AZ 85001',addressGuard:{address:expectedAddress,version},
 }});
 assert.equal((await staleSave('stale address',initialLocation.taxSetup.version)).status(),409);
 assert.equal((await staleSave(initialLocation.address,initialLocation.taxSetup.version+1)).status(),409);
 assert.equal((await state(blankId)).address,initialLocation.address);
 await page.getByLabel('Business address',{exact:true}).fill(entered);
 await page.getByRole('button',{name:'Save shop address',exact:true}).click();
 await page.getByText('Shop address saved. Tax settings are unchanged.',{exact:true}).waitFor();
 await page.reload();
 await page.getByRole('button',{name:'Set up tax',exact:true}).click();
 assert.equal(await page.getByLabel('ZIP code',{exact:true}).inputValue(),'85001');
 assert.equal((await state(blankId)).address,entered);
 assert.equal((await state(blankId)).saved,null);
 await page.getByRole('button',{name:'Find tax settings',exact:true}).click();
 await page.getByRole('heading',{name:'Review tax setup',exact:true}).waitFor();
 await page.getByRole('button',{name:'Cancel',exact:true}).click();
 await page.getByRole('button',{name:'Set up tax',exact:true}).click();
 await previewAutomatic('100 Main St, Test City, OR 97035');await apply();const zero=await state(blankId);assert.equal(Number(zero.saved.components[0].rate),0);
 console.log('PASS permitted company default, missing first setup, fleet location continues, and verified zero rate');
 // Create compound components through the existing API and review without inventing a combined rate.
 const compound=await page.request.post(`${baseUrl}/api/office/inventory/tax-profiles`,{data:{companyId:f.companyId,currency:'USD',name:'Compound test tax',jurisdiction:'Explicit manual test',reason:'Disposable compound profile',components:[{name:'First tax',rate:'5',compound:false},{name:'Second tax',rate:'2',compound:true}],idempotencyKey:randomUUID()}});assert.equal(compound.status(),201,await compound.text());
 await page.getByRole('button',{name:'Change tax setup',exact:true}).click();await chooseProfile('Compound test tax');await apply();
 assert.equal(await workspace.getByText('7%',{exact:true}).count(),0,'Compound taxes do not show a fabricated sum');await page.getByText('View rates',{exact:true}).click();await page.getByText('Second tax: 2% · Compounds on previous components',{exact:true}).waitFor();
 for(const width of [1440,768,390]){await page.setViewportSize({width,height:900});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),`Saved summary no overflow at${width}`);await page.screenshot({path:join(artifacts,`saved-${width}.png`),fullPage:true});}
 const compoundProfile=(await compound.json()).profile;
 const foreignCurrency=await page.request.post(`${baseUrl}/api/office/inventory/tax-profiles`,{data:{companyId:f.companyId,currency:'CAD',name:'CAD-only profile',jurisdiction:'Manual test',reason:'Currency isolation fixture',components:[{name:'Other currency tax',rate:'5',compound:false}],idempotencyKey:randomUUID()}});assert.equal(foreignCurrency.status(),201);
 const eligible=await page.request.get(`${baseUrl}/api/admin/location-taxes/${blankId}/profiles`);assert.equal(eligible.status(),200);assert.ok((await eligible.json()).profiles.every(p=>p.currency==='USD'));
 const archived=await page.request.patch(`${baseUrl}/api/office/inventory/tax-profiles/${compoundProfile.id}/archive`,{data:{expectedVersion:compoundProfile.currentVersion,archived:true,reason:'Archive current fixture profile',idempotencyKey:randomUUID()}});assert.equal(archived.status(),200,await archived.text());
 await page.reload();await page.getByRole('status').filter({hasText:'Needs review'}).waitFor();
 const oldSaved=await state(blankId);assert.equal(oldSaved.saved.name,'Compound test tax');assert.equal(oldSaved.saved.validity,'needs_review','Archived current profile remains visible but is not billable');await page.getByText('Choose an active profile in Change tax setup.',{exact:true}).waitFor();
 const activeOnly=await page.request.get(`${baseUrl}/api/admin/location-taxes/${blankId}/profiles`);assert.ok(!(await activeOnly.json()).profiles.some(p=>p.name==='Compound test tax'));
 console.log('PASS archived binding remains visible as review-required; archived and currency-incompatible profiles excluded from selection');
 await pool.query('update locations set address=null where id=$1',[blankId]);await page.reload();await page.getByRole('button',{name:'Change tax setup',exact:true}).click();await chooseProfile('Replacement shop tax');await apply();
 await pool.query('update customer_document_profiles set current_version_id=null where id=$1',[companyProfile]);await page.reload();
 await workspace.getByText('Replacement shop tax',{exact:true}).waitFor();await page.getByText('Finish commercial setup in More options before billing.',{exact:true}).waitFor();
 assert.equal(await page.getByLabel('Business address',{exact:true}).count(),0,'A saved manual profile without commercial setup still opens as summary');
 assert.equal((await state(blankId)).saved.reason,'commercial_profile_required');
 console.log('PASS blank-address saved manual profile points to missing commercial setup, not an unnecessary address form');
 const otherContext=await browser.newContext(),other=await otherContext.newPage();await signIn(other,accounts[1]);
 for(const [method,path,body]of [['get',`/api/admin/location-taxes/${f.locationId}/profiles`],['post',`/api/admin/location-taxes/${f.locationId}/setup/preview`,{kind:'automatic',expectedVersion:0,address:'100 Main St, Test City, CA 90001'}],['post',`/api/admin/location-taxes/${f.locationId}/setup/apply`,{capability:'not-a-capability',expectedVersion:0,idempotencyKey:randomUUID()}]]){const denied=await other.request[method](`${baseUrl}${path}`,body?{data:body}:undefined);assert.ok([403,404].includes(denied.status()),`Office cannot${path}`);}await otherContext.close();
 console.log(`PASS compound saved rates, 1440/768/390 layouts, Office denial, saved-first location tax scenarios. Artifacts:${artifacts}`);
}catch(error){if(page){await page.screenshot({path:join(artifacts,'failure.png'),fullPage:true}).catch(()=>{});console.error(await page.locator('body').innerText().catch(()=>''));}console.error(`Artifacts:${artifacts}`);throw error;}
finally{await browser?.close();server.kill();await closePool();await new Promise(resolve=>provider.close(resolve));}
