import { permissionsForRole } from "../../src/server/auth/permissions.js";
import { previewCustomerDocument } from "../../src/server/modules/customer-documents/customer-documents.service.js";
import { calculateCustomerFinancials } from "../../src/server/modules/customer-documents/customer-financial-calculator.js";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { getPool, closePool } from "../../src/server/db/pool.js";
import { createLocationWithTemplate } from "../../src/server/db/repositories/locations.repo.js";
import { saveLocationTaxSetup } from "../../src/server/db/repositories/location-tax.repo.js";
import { getCustomerDocumentProfileForScope, ensureInformationalCustomerDocumentProfile } from "../../src/server/db/repositories/customer-documents.repo.js";
import { listLocationTaxes, saveLocationTax } from "../../src/server/modules/location-tax/location-tax.service.js";
import { seedMaintenanceFixture } from "./inspection-maintenance-fixture.js";
import { seedWorkorderDocumentsFixture } from "./workorder-documents-fixture.js";
import { handleAdminApi } from "../../src/server/routes/admin.routes.js";
import { DEFAULT_COMPANY_ID } from "../../src/server/db/company.js";

if (process.env.RUN_INSPECTION_MAINTENANCE_INTEGRATION === "1" && process.env.QA_LOCATION_TAX_PROVIDER === "local_fixture") process.env.BETTER_AUTH_URL ||= "http://localhost:4211";

test("location API creates and reloads a legacy-company shop without weakening tenant access", { skip: process.env.RUN_INSPECTION_MAINTENANCE_INTEGRATION !== "1" }, async () => {
  const url = new URL(process.env.DATABASE_URL);
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(url.hostname));
  assert.match(url.pathname, /^\/inspection_maintenance_test_[a-f0-9]{32}$/);
  const pool = getPool();
  try {
    const f = await seedMaintenanceFixture(pool);
    await pool.query("insert into user_company_memberships(user_id,company_id,role) values($1,$2,'admin')", [f.otherOfficeId, DEFAULT_COMPANY_ID]);
    const context = { actor: { id: f.otherOfficeId, role: "admin" }, companyIds: new Set([DEFAULT_COMPANY_ID]), companyRoles: new Map([[DEFAULT_COMPANY_ID, "admin"]]), locationIds: new Set() };
    const input = { companyId: DEFAULT_COMPANY_ID, name: `QA Legacy Shop ${randomUUID()}`, address: "QA test address", type: "shop", idempotencyKey: randomUUID() };
    const call = async (method, path, body, requestContext = context) => {
      let response;
      assert.equal(await handleAdminApi({ method }, {}, new URL(path, "http://localhost"), {
        requestContext, readBody: async () => body,
        sendJson: (_, status, data) => { response = { status, data }; },
      }), true);
      return response;
    };
    const created = await call("POST", "/api/admin/locations", input);
    assert.equal(created.status, 201);
    assert.equal(created.data.location.company_id, DEFAULT_COMPANY_ID);
    const id = created.data.location.id;
    assert.equal((await call("POST", "/api/admin/locations", input)).data.location.id, id, "idempotent retry");
    const loaded = await call("GET", `/api/admin/locations/${id}`);
    assert.equal(loaded.status, 200);
    assert.equal(loaded.data.location.name, input.name);
    assert.equal((await pool.query("select count(*)::int as n from location_workorder_templates where location_id=$1", [id])).rows[0].n, 1);
    await assert.rejects(call("POST", "/api/admin/locations", { ...input, companyId: "invalid" }), { name: "ZodError" });
    await assert.rejects(call("POST", "/api/admin/locations", { ...input, companyId: f.companyId }), { statusCode: 404 });
    const office = { ...context, companyRoles: new Map([[DEFAULT_COMPANY_ID, "office"]]) };
    await assert.rejects(call("POST", "/api/admin/locations", input, office), { statusCode: 404 });
    await assert.rejects(call("POST", "/api/admin/locations", input, { companyIds: new Set(), companyRoles: new Map() }), { statusCode: 404 });
    assert.equal((await pool.query("select count(*)::int as n from locations where company_id=$1 and name=$2", [DEFAULT_COMPANY_ID, input.name])).rows[0].n, 1);
  } finally { await closePool(); }
});

test("location tax setup preserves legacy profiles and protects new locations", {skip:process.env.RUN_INSPECTION_MAINTENANCE_INTEGRATION!=="1"}, async()=>{
  const url=new URL(process.env.DATABASE_URL);
  assert.ok(["localhost","127.0.0.1","[::1]"].includes(url.hostname));
  assert.match(url.pathname,/^\/inspection_maintenance_test_[a-f0-9]{32}$/);
  const pool=getPool();
  try {
    const f=await seedMaintenanceFixture(pool);
    const docs=await seedWorkorderDocumentsFixture(pool,f);
    // The real Workorder and published location profile remain usable for legacy false rows.
    await pool.query("insert into location_tax_setups(location_id,company_id,customer_billing,company_fallback_allowed,version,tax_mode) values($1,$2,false,true,1,'manual')",[f.locationId,f.companyId]);
    const workorder=(await pool.query("select progress_version from operational_workorders where id=$1",[docs.workorderId])).rows[0];
    const docContext={actor:{id:f.otherOfficeId,role:"admin"},companyIds:new Set([f.companyId]),companyRoles:new Map([[f.companyId,"admin"]]),locationIds:new Set([f.locationId]),permissions:permissionsForRole("admin")};
    const docInput={companyId:f.companyId,locationId:f.locationId,source:{kind:"workorder",id:docs.workorderId,expectedVersion:Number(workorder.progress_version)},adjustments:{}};
    const preview=await previewCustomerDocument(docContext,docInput);
    assert.equal(preview.projection.profileVersionId,docs.profileVersionId);
    const companyProfile=randomUUID();
    await pool.query("insert into customer_document_profiles(id,company_id,created_by_user_id) values($1,$2,$3)",[companyProfile,f.companyId,f.otherOfficeId]);
    const cloned=(await pool.query(`insert into customer_document_profile_versions(company_id,profile_id,version,shop_identity,document_terms,authorization_text,discount_policy,default_currency,tax_profile_version_id,published_by_user_id,idempotency_key,request_hash,line_tax_policy)
      select company_id,$2,1,shop_identity,document_terms,authorization_text,discount_policy,default_currency,tax_profile_version_id,published_by_user_id,$3,request_hash,line_tax_policy
      from customer_document_profile_versions where id=$1 returning id`,[docs.profileVersionId,companyProfile,randomUUID()])).rows[0];
    await pool.query("update customer_document_profiles set current_version_id=$2 where id=$1",[companyProfile,cloned.id]);
    const legacy=randomUUID();
    await pool.query("insert into locations(id,company_id,name,type,address) values($1,$2,'Legacy','shop','Legacy Address')",[legacy,f.companyId]);
    assert.equal((await getCustomerDocumentProfileForScope({companyId:f.companyId,locationId:legacy})).id,cloned.id);
    const createInput={companyId:f.companyId,name:"New shop",type:"shop",address:"123 Main",actorId:f.otherOfficeId,customerBilling:false,idempotencyKey:randomUUID()};
    const [created,replayed]=await Promise.all([createLocationWithTemplate(createInput),createLocationWithTemplate(createInput)]);
    assert.equal(replayed.id,created.id);
    await assert.rejects(createLocationWithTemplate({...createInput,name:"Changed"}),{statusCode:409});
    await assert.rejects(createLocationWithTemplate({...createInput,idempotencyKey:randomUUID()}),{code:"23505"});
    assert.notEqual((await createLocationWithTemplate({...createInput,name:"Another shop",idempotencyKey:randomUUID()})).id,created.id);
    await assert.rejects(createLocationWithTemplate({...createInput,name:"Must roll back",actorId:randomUUID(),idempotencyKey:randomUUID()}));
    assert.equal((await pool.query("select count(*)::int as n from locations where company_id=$1 and name='Must roll back'",[f.companyId])).rows[0].n,0);
    assert.equal((await pool.query("select count(*)::int as n from location_workorder_templates where location_id=$1",[created.id])).rows[0].n,1);
    assert.equal((await pool.query("select customer_billing from location_tax_setups where location_id=$1",[created.id])).rows[0].customer_billing,true);
    await pool.query("update location_tax_setups set customer_billing=false where location_id=$1",[created.id]);
    const wrongLocationContext={...docContext,locationIds:new Set([f.locationId,created.id])};
    await assert.rejects(previewCustomerDocument(wrongLocationContext,{...docInput,locationId:created.id}),{statusCode:404});
    const pendingAutomatic=await getCustomerDocumentProfileForScope({companyId:f.companyId,locationId:created.id});
    assert.equal(pendingAutomatic.taxProfileVersionId,null,"An unverified automatic location never inherits company tax");
    assert.equal(pendingAutomatic.automaticTax.state,"needs_attention");
    await assert.rejects(pool.query("insert into location_tax_setups(location_id,company_id,customer_billing,version) values($1,$2,true,1)",[legacy,f.otherCompanyId]),{code:"23503"});
    const context={actor:{id:f.otherOfficeId},companyIds:new Set([f.companyId]),companyRoles:new Map([[f.companyId,"admin"]])};
    const listed=await listLocationTaxes(context,f.companyId);
    assert.equal(listed.find(row=>row.id===created.id).taxSetup.reason,"address_needs_confirmation");
    assert.equal(listed.find(row=>row.id===created.id).saved,null);
    assert.equal(listed.find(row=>row.id===legacy).taxSetup.status,"ready");
    assert.equal(listed.find(row=>row.id===legacy).saved.scope,'company_default');
    assert.equal(listed.find(row=>row.id===legacy).saved.profileVersionId,cloned.tax_profile_version_id || (await pool.query('select tax_profile_version_id from customer_document_profile_versions where id=$1',[cloned.id])).rows[0].tax_profile_version_id);
    await assert.rejects(saveLocationTax(context,created.id,{expectedVersion:0,idempotencyKey:randomUUID(),customerBilling:true}),{statusCode:409});
    await assert.rejects(saveLocationTax({...context,companyRoles:new Map([[f.companyId,"office"]])},created.id,{expectedVersion:1,idempotencyKey:randomUUID(),customerBilling:true}),{statusCode:404});
    await assert.rejects(listLocationTaxes(context,f.otherCompanyId),{statusCode:403});
    const saved=await saveLocationTaxSetup(legacy,f.companyId,{expectedVersion:0,idempotencyKey:randomUUID(),customerBilling:true},f.otherOfficeId);
    assert.equal(saved.version,1);
    assert.equal((await getCustomerDocumentProfileForScope({companyId:f.companyId,locationId:legacy})).id,cloned.id);
    const before=(await pool.query("select current_version_id from customer_document_profiles where id=$1",[companyProfile])).rows[0];
    await pool.query("update locations set address='Changed' where id=$1",[legacy]);
    assert.equal(await getCustomerDocumentProfileForScope({companyId:f.companyId,locationId:legacy}),null);
    await assert.rejects(saveLocationTaxSetup(legacy,f.companyId,{expectedVersion:1,idempotencyKey:randomUUID(),customerBilling:true},f.otherOfficeId),{statusCode:409});
    await assert.rejects(pool.query("update location_tax_setup_audit set setup='{}' where location_id=$1",[legacy]),/immutable/);
    assert.deepEqual((await pool.query("select current_version_id from customer_document_profiles where id=$1",[companyProfile])).rows[0],before);
    // A location-specific manual profile remains immutable when a later address change makes it stale.
    await saveLocationTaxSetup(f.locationId,f.companyId,{expectedVersion:1,idempotencyKey:randomUUID(),customerBilling:true},f.otherOfficeId);
    await pool.query("update locations set address='New address' where id=$1",[f.locationId]);
    const client=await pool.connect();
    try {
      await assert.rejects(ensureInformationalCustomerDocumentProfile({companyId:f.companyId,locationId:f.locationId,actorId:f.otherOfficeId},client),{statusCode:409,code:"CUSTOMER_DOCUMENT_PROFILE_UNAVAILABLE"});
    } finally {client.release();}
    assert.equal((await pool.query("select current_version_id from customer_document_profiles where location_id=$1",[f.locationId])).rows[0].current_version_id,docs.profileVersionId);
  } finally {await closePool();}
});

test("local fixture binds isolated rates and retains immutable versions on changes", {skip:process.env.RUN_INSPECTION_MAINTENANCE_INTEGRATION!=="1" || process.env.QA_LOCATION_TAX_PROVIDER!=="local_fixture"}, async()=>{
  const pool=getPool();
  try {
    const f=await seedMaintenanceFixture(pool);
    const context={actor:{id:f.otherOfficeId},companyIds:new Set([f.companyId]),companyRoles:new Map([[f.companyId,"admin"]])};
    const address1="100 Test Road, Test City, CA 90001",address2="200 Test Road, Test City, CA 90001";
    const create=(name,address)=>createLocationWithTemplate({companyId:f.companyId,name,type:"shop",address,actorId:f.otherOfficeId,customerBilling:true,idempotencyKey:randomUUID()});
    const first=await create("Test one",address1),second=await create("Test two",address2),missing=await create("No fixture","Missing");
    let views=await listLocationTaxes(context,f.companyId);
    const a=views.find(v=>v.id===first.id).taxSetup,b=views.find(v=>v.id===second.id).taxSetup;
    assert.deepEqual([a.status,a.mode,a.testMode,a.taxRate],["ready","automatic",true,"5"]);
    assert.deepEqual([b.status,b.mode,b.testMode,b.taxRate],["ready","automatic",true,"7"]);
    assert.notEqual(a.taxProfileVersionId,b.taxProfileVersionId);
    for (const [view,expected] of [[a,"5.00"],[b,"7.00"]]) {
      const components=(await pool.query("select components from inventory_tax_profile_versions where id=$1",[view.taxProfileVersionId])).rows[0].components;
      const calculation=calculateCustomerFinancials({currency:"USD",basis:"estimated",documentDiscount:null,lines:[{id:"test",type:"labor",description:"Local test",quantity:"1",unit:"hr",unitPrice:"100",priceBasis:"selling_price",taxCategory:"labor",taxTreatment:"exclusive",taxComponents:components,discountEligible:true,lineDiscount:null,source:{kind:"labor_snapshot",id:"local-test"}}]});
      assert.equal(calculation.summary.tax,expected);
    }
    assert.equal(views.find(v=>v.id===missing.id).taxSetup.status,"needs_attention");
    const input={expectedVersion:a.version,idempotencyKey:randomUUID(),customerBilling:true};
    const saved=await saveLocationTax(context,first.id,input);
    assert.equal(saved.taxSetup.taxProfileVersionId,a.taxProfileVersionId);
    assert.equal((await saveLocationTax(context,first.id,input)).taxSetup.taxProfileVersionId,a.taxProfileVersionId);
    const changed=await saveLocationTax(context,first.id,{expectedVersion:saved.taxSetup.version,idempotencyKey:randomUUID(),customerBilling:true,address:address2});
    assert.equal(changed.taxSetup.taxRate,"7"); assert.notEqual(changed.taxSetup.taxProfileVersionId,a.taxProfileVersionId);
    assert.equal((await pool.query("select count(*)::int as n from inventory_tax_profile_versions where id=$1",[a.taxProfileVersionId])).rows[0].n,1);
    const disabled=await saveLocationTax(context,first.id,{expectedVersion:changed.taxSetup.version,idempotencyKey:randomUUID(),customerBilling:false});
    assert.equal(disabled.taxSetup.status,"ready");
    assert.equal((await pool.query("select customer_billing from location_tax_setups where location_id=$1",[first.id])).rows[0].customer_billing,true);
  } finally {await closePool();}
});

test('saved manual location tax previews without writes and applies once with address-bound billing', {skip:process.env.RUN_INSPECTION_MAINTENANCE_INTEGRATION!=='1'}, async()=>{
  const pool=getPool();
  try {
    const f=await seedMaintenanceFixture(pool);
    const docs=await seedWorkorderDocumentsFixture(pool,f);
    const {previewLocationTax,applyLocationTax,listLocationTaxProfiles}=await import('../../src/server/modules/location-tax/location-tax.service.js');
    const context={actor:{id:f.otherOfficeId,role:'admin'},companyIds:new Set([f.companyId]),companyRoles:new Map([[f.companyId,'admin']]),locationIds:new Set([f.locationId])};
    const priorDoc=(await pool.query('select snapshot,content_hash from customer_document_revisions where id=$1',[docs.revisionId])).rows[0];
    const location=(await pool.query('select address from locations where id=$1',[f.locationId])).rows[0];
    const list=await listLocationTaxProfiles(context,f.locationId);
    const publishedTaxId=(await pool.query('select tax_profile_version_id from customer_document_profile_versions where id=$1',[docs.profileVersionId])).rows[0].tax_profile_version_id;
    const selected=list.find(item=>item.profileVersionId===publishedTaxId);
    assert.ok(selected,'published manual tax is available for explicit reuse');
    const auditBefore=(await pool.query('select count(*)::int n from location_tax_setup_audit where location_id=$1',[f.locationId])).rows[0].n;
    const profileBefore=(await pool.query('select count(*)::int n from inventory_tax_profile_versions where company_id=$1',[f.companyId])).rows[0].n;
    const preview=await previewLocationTax(context,f.locationId,{kind:'existing',profileVersionId:selected.profileVersionId,expectedVersion:0,address:''});
    assert.equal(preview.profile.name,selected.name);
    assert.equal((await pool.query('select address from locations where id=$1',[f.locationId])).rows[0].address,location.address);
    assert.equal((await pool.query('select count(*)::int n from location_tax_setup_audit where location_id=$1',[f.locationId])).rows[0].n,auditBefore);
    assert.equal((await pool.query('select count(*)::int n from inventory_tax_profile_versions where company_id=$1',[f.companyId])).rows[0].n,profileBefore);
    const input={capability:preview.capability,expectedVersion:0,idempotencyKey:randomUUID()};
    await assert.rejects(applyLocationTax({...context,companyRoles:new Map([[f.companyId,'office']])},f.locationId,input),{statusCode:404});
    await assert.rejects(applyLocationTax({...context,actor:{id:f.officeId,role:'admin'}},f.locationId,input),{statusCode:404});
    await assert.rejects(applyLocationTax({...context,companyIds:new Set([f.otherCompanyId]),companyRoles:new Map([[f.otherCompanyId,'admin']])},f.locationId,input),{statusCode:404});
    const actualNow=Date.now;
    try { Date.now=()=>actualNow()+601000;
      await assert.rejects(applyLocationTax(context,f.locationId,{...input,idempotencyKey:randomUUID()}),{code:'LOCATION_TAX_PREVIEW_EXPIRED'});
    } finally { Date.now=actualNow; }
    assert.equal((await pool.query('select count(*)::int n from location_tax_setup_audit where location_id=$1',[f.locationId])).rows[0].n,auditBefore);
    assert.equal((await pool.query('select count(*)::int n from inventory_tax_profile_versions where company_id=$1',[f.companyId])).rows[0].n,profileBefore);
    await assert.rejects(applyLocationTax(context,f.locationId,{...input,capability:`${input.capability[0]==='A'?'B':'A'}${input.capability.slice(1)}`}),{code:'LOCATION_TAX_PREVIEW_INVALID'});
    const applied=await applyLocationTax(context,f.locationId,input);
    assert.equal(applied.address,'');
    assert.equal(applied.saved.profileVersionId,selected.profileVersionId);
    assert.equal(applied.saved.validity,'ready');
    assert.equal(applied.taxSetup.status,'ready');
    assert.equal((await getCustomerDocumentProfileForScope({companyId:f.companyId,locationId:f.locationId})).taxProfileVersionId,selected.profileVersionId);
    const {handleLocationTaxApi}=await import('../../src/server/routes/location-tax.routes.js');
    const state=async()=>({setup:(await pool.query('select * from location_tax_setups where location_id=$1',[f.locationId])).rows[0],
      address:(await pool.query('select address from locations where id=$1',[f.locationId])).rows[0].address,
      audit:(await pool.query('select count(*)::int n from location_tax_setup_audit where location_id=$1',[f.locationId])).rows[0].n,
      profiles:(await pool.query('select count(*)::int n from inventory_tax_profile_versions where company_id=$1',[f.companyId])).rows[0].n});
    const beforeLegacy=await state();
    async function legacyRequest(requestContext,address) {
      let response;
      await handleLocationTaxApi({method:'POST'}, {},new URL(`http://localhost/api/admin/location-taxes/${f.locationId}/setup`),
        {requestContext,readBody:async()=>{throw new Error(`Legacy body should not be read: ${address}`);},
          sendJson:(_res,status,data)=>{response={status,data};}},{});
      return response;
    }
    for (const address of ['100 Main Street, Los Angeles, CA 90001','999 Unconfirmed, Nowhere, CA 90001']) {
      const response=await legacyRequest(context,address);
      assert.equal(response.status,409);
      assert.equal(response.data.code,'LOCATION_TAX_PREVIEW_REQUIRED');
      assert.deepEqual(await state(),beforeLegacy,'legacy POST cannot replace the saved binding or trigger a lookup');
    }
    await assert.rejects(legacyRequest({...context,companyRoles:new Map([[f.companyId,'office']])},'ignored'),{statusCode:404});
    await assert.rejects(legacyRequest({},'ignored'),{statusCode:401});
    assert.deepEqual(await state(),beforeLegacy);

    const {issueCustomerDocumentRevision}=await import('../../src/server/db/repositories/customer-documents.repo.js');
    const originalRevision=(await pool.query('select * from customer_document_revisions where id=$1',[docs.revisionId])).rows[0];
    const issueInput={companyId:f.companyId,locationId:f.locationId,documentId:docs.documentId,draftId:docs.draftId,
      workorderId:docs.workorderId,documentType:'estimate',profileVersionId:docs.profileVersionId,
      predecessorRevisionId:docs.revisionId,snapshot:originalRevision.snapshot,contentHash:originalRevision.content_hash,
      financialFingerprint:originalRevision.snapshot.financialFingerprint,recipientSnapshot:originalRevision.recipient_snapshot,
      currency:originalRevision.snapshot.totals.currency,subtotal:originalRevision.snapshot.totals.subtotal,discountTotal:originalRevision.snapshot.totals.discountTotal,
      taxTotal:originalRevision.snapshot.totals.tax,totalAmount:originalRevision.snapshot.totals.total,actorId:f.otherOfficeId,
      idempotencyKey:randomUUID(),requestHash:'c'.repeat(64)};
    const secondIssue=await issueCustomerDocumentRevision(issueInput,{pool});
    assert.notEqual(secondIssue.revision.id,docs.revisionId,'locked issuance accepts the effective manual binding');
    let replay;
    try { Date.now=()=>actualNow()+601000; replay=await applyLocationTax(context,f.locationId,input); }
    finally { Date.now=actualNow; }
    assert.equal(replay.taxSetup.version,applied.taxSetup.version);
    assert.equal((await pool.query('select count(*)::int n from location_tax_setup_audit where location_id=$1',[f.locationId])).rows[0].n,auditBefore+1);
    await assert.rejects(applyLocationTax(context,f.locationId,{...input,idempotencyKey:randomUUID()}),{code:'LOCATION_TAX_VERSION_CONFLICT'});
    assert.deepEqual((await pool.query('select snapshot,content_hash from customer_document_revisions where id=$1',[docs.revisionId])).rows[0],priorDoc);
    await pool.query('update locations set address=$2 where id=$1',[f.locationId,'200 Main Street, New York, NY 10001']);
    await assert.rejects(issueCustomerDocumentRevision({...issueInput,idempotencyKey:randomUUID(),requestHash:'d'.repeat(64),
      predecessorRevisionId:secondIssue.revision.id},{pool}),{code:'CUSTOMER_DOCUMENT_TAX_PROFILE_UNAVAILABLE'});
    const stale=(await listLocationTaxes(context,f.companyId)).find(item=>item.id===f.locationId);
    assert.equal(stale.saved.profileVersionId,selected.profileVersionId);
    assert.equal(stale.saved.validity,'needs_review');
    assert.equal(stale.taxSetup.status,'needs_attention');
    assert.equal((await getCustomerDocumentProfileForScope({companyId:f.companyId,locationId:f.locationId})).taxProfileVersionId,null);
    const beforeAuto=(await pool.query('select version,tax_profile_version_id from location_tax_setups where location_id=$1',[f.locationId])).rows[0];
    await assert.rejects(previewLocationTax(context,f.locationId,{kind:'automatic',expectedVersion:stale.taxSetup.version,address:'999 Main Street, Los Angeles, CA 90001'},
      {lookup:async()=>({provider:null,errorReason:'address_needs_confirmation'})}),{code:'address_needs_confirmation'});
    assert.deepEqual((await pool.query('select version,tax_profile_version_id from location_tax_setups where location_id=$1',[f.locationId])).rows[0],beforeAuto);
    const proposedAddress='100 Main Street, Los Angeles, CA 90001';
    const {locationTaxAddressHash}=await import('../../src/server/modules/location-tax/opentaxrate-provider.js');
    const automaticResult={provider:'opentaxrate',addressHash:locationTaxAddressHash(proposedAddress),state:'CA',rate:'8.75',
      components:[{name:'California tax',rate:'8.75',compound:false}],evidence:{effectiveDate:new Date().toISOString().slice(0,10),confirmedAddress:proposedAddress}};
    const autoPreview=await previewLocationTax(context,f.locationId,{kind:'automatic',postalCode:'90001',expectedVersion:stale.taxSetup.version,address:proposedAddress},
      {lookup:async()=>automaticResult});
    assert.equal((await pool.query('select address from locations where id=$1',[f.locationId])).rows[0].address,'200 Main Street, New York, NY 10001');
    const automatic=await applyLocationTax(context,f.locationId,{capability:autoPreview.capability,expectedVersion:stale.taxSetup.version,idempotencyKey:randomUUID()});
    assert.equal(automatic.saved.mode,'automatic');
    assert.equal(automatic.saved.name,`${automatic.name} tax`);
    assert.equal(automatic.taxSetup.status,'ready');
    assert.equal(automatic.address,proposedAddress);
    assert.notEqual(automatic.saved.profileVersionId,selected.profileVersionId);
    assert.ok(automatic.history.some(item=>item.profileVersionId===selected.profileVersionId),'previous manual setup remains in history');
    const savedZipBefore=await state();
    const reused=await previewLocationTax(context,f.locationId,{kind:'automatic',postalCode:'90001',expectedVersion:automatic.taxSetup.version},{lookup:async(address)=>{assert.equal(address,proposedAddress);return automaticResult;}});
    assert.equal(reused.address,proposedAddress);
    for (const postalCode of ['10001','bad','']) {
      await assert.rejects(previewLocationTax(context,f.locationId,{kind:'automatic',postalCode,expectedVersion:automatic.taxSetup.version}, {lookup:async()=>assert.fail('A mismatched ZIP cannot trigger lookup')}),{code:'LOCATION_TAX_ADDRESS_REQUIRED'});
    }
    assert.deepEqual(await state(),savedZipBefore,'ZIP-only matching preview and rejected ZIPs preserve saved configuration and history');
  } finally {await closePool();}
});

test('migration 210 recovers a previously cleared automatic profile as review-only', {skip:process.env.RUN_INSPECTION_MAINTENANCE_INTEGRATION!=='1'}, async()=>{
  const pool=getPool(); const client=await pool.connect();
  try {
    const f=await seedMaintenanceFixture(pool);
    const docs=await seedWorkorderDocumentsFixture(pool,f);
    const taxId=(await pool.query('select tax_profile_version_id from customer_document_profile_versions where id=$1',[docs.profileVersionId])).rows[0].tax_profile_version_id;
    await client.query('begin');
    await client.query('alter table location_tax_setups drop constraint location_tax_setups_binding_check');
    await client.query('alter table location_tax_setups drop column binding_address');
    await client.query(`create or replace function location_tax_address_changed() returns trigger language plpgsql as $$
    begin if new.address is distinct from old.address then
      update location_tax_setups set version=version+1,updated_at=now(),address_changed_at=now(),tax_profile_version_id=null,provider=null,automatic_evidence=null,lookup_error='address_needs_confirmation' where location_id=new.id;
      insert into location_tax_setup_audit(location_id,actor_id,setup) select location_id,null,jsonb_build_object('event','address_changed','version',version) from location_tax_setups where location_id=new.id;
    end if; return new; end $$`);
    const locationId=randomUUID();
    await client.query("insert into locations(id,company_id,name,type,address) values($1,$2,'Old automatic','shop','100 Main Street, Los Angeles, CA 90001')",[locationId,f.companyId]);
    await client.query(`insert into location_tax_setups(location_id,company_id,customer_billing,company_fallback_allowed,version,tax_profile_version_id,provider,tax_mode,automatic_evidence)
      values($1,$2,true,false,1,$3,'opentaxrate','automatic',$4::jsonb)`,[locationId,f.companyId,taxId,JSON.stringify({evidence:{inputAddress:'100 Main Street, Los Angeles, CA 90001'}})]);
    await client.query('insert into location_tax_setup_audit(location_id,actor_id,setup) select location_id,null,to_jsonb(location_tax_setups) from location_tax_setups where location_id=$1',[locationId]);
    await client.query("update locations set address='200 Main Street, New York, NY 10001' where id=$1",[locationId]);
    assert.equal((await client.query('select tax_profile_version_id from location_tax_setups where location_id=$1',[locationId])).rows[0].tax_profile_version_id,null);
    const {readFile}=await import('node:fs/promises');
    const migration=await readFile(new URL('../../src/server/db/migrations/210_saved_location_tax_profiles.sql',import.meta.url),'utf8');
    await client.query(migration);
    const restored=(await client.query('select tax_profile_version_id,provider,binding_address,address_changed_at from location_tax_setups where location_id=$1',[locationId])).rows[0];
    assert.equal(restored.tax_profile_version_id,taxId);
    assert.equal(restored.provider,'opentaxrate');
    assert.equal(restored.binding_address,'100 Main Street, Los Angeles, CA 90001');
    assert.ok(restored.address_changed_at,'restored metadata must retain invalid billing state');
    await client.query('rollback');
  } catch(error) {await client.query('rollback').catch(()=>{});throw error;} finally {client.release();await closePool();}
});

test('staged tax application rejects changed scope, currency, policy, and archived source without writes', {skip:process.env.RUN_INSPECTION_MAINTENANCE_INTEGRATION!=='1'}, async()=>{
  const pool=getPool();
  try {
    const f=await seedMaintenanceFixture(pool);
    const docs=await seedWorkorderDocumentsFixture(pool,f);
    const {previewLocationTax,applyLocationTax}=await import('../../src/server/modules/location-tax/location-tax.service.js');
    const taxId=(await pool.query('select tax_profile_version_id from customer_document_profile_versions where id=$1',[docs.profileVersionId])).rows[0].tax_profile_version_id;
    const context={actor:{id:f.otherOfficeId,role:'admin'},companyIds:new Set([f.companyId]),companyRoles:new Map([[f.companyId,'admin']])};
    const original=(await pool.query('select snapshot,content_hash from customer_document_revisions where id=$1',[docs.revisionId])).rows[0];
    const counts=async()=>({
      audit:(await pool.query('select count(*)::int n from location_tax_setup_audit where location_id=$1',[f.locationId])).rows[0].n,
      setup:(await pool.query('select count(*)::int n from location_tax_setups where location_id=$1',[f.locationId])).rows[0].n,
      requests:(await pool.query('select count(*)::int n from location_tax_setup_requests where location_id=$1',[f.locationId])).rows[0].n,
    });
    const before=await counts();
    const euroProfile=(await pool.query('insert into inventory_tax_profiles(company_id) values($1) returning id',[f.companyId])).rows[0].id;
    const euro=(await pool.query(`insert into inventory_tax_profile_versions(company_id,profile_id,version,name,currency,jurisdiction,components,state,reason,created_by,idempotency_key,request_hash)
      select company_id,$2,1,'Euro manual tax','EUR',jurisdiction,components,'active','Manual euro tax',created_by,$3,$4 from inventory_tax_profile_versions where id=$1 returning id`,
      [taxId,euroProfile,randomUUID(),'e'.repeat(64)])).rows[0];
    await pool.query('update inventory_tax_profiles set current_version_id=$2 where id=$1',[euroProfile,euro.id]);
    await assert.rejects(previewLocationTax(context,f.locationId,{kind:'existing',profileVersionId:euro.id,expectedVersion:0}),{code:'LOCATION_TAX_PROFILE_UNAVAILABLE'});
    assert.deepEqual(await counts(),before);

    const otherLocation=randomUUID();
    await pool.query("insert into locations(id,company_id,name,type,address) values($1,$2,'Other site','shop','100 Main Street, Los Angeles, CA 90001')",[otherLocation,f.companyId]);
    await pool.query("insert into location_tax_setups(location_id,company_id,customer_billing,version,tax_mode) values($1,$2,true,1,'manual')",[otherLocation,f.companyId]);
    const addressPreview=await previewLocationTax(context,otherLocation,{kind:'existing',profileVersionId:taxId,expectedVersion:1});
    await pool.query("update locations set address='200 Main Street, New York, NY 10001' where id=$1",[otherLocation]);
    const addressBefore=(await pool.query('select version,tax_profile_version_id from location_tax_setups where location_id=$1',[otherLocation])).rows[0];
    await assert.rejects(applyLocationTax(context,otherLocation,{capability:addressPreview.capability,expectedVersion:1,idempotencyKey:randomUUID()}),{code:'LOCATION_TAX_VERSION_CONFLICT'});
    assert.deepEqual((await pool.query('select version,tax_profile_version_id from location_tax_setups where location_id=$1',[otherLocation])).rows[0],addressBefore);
    assert.equal((await pool.query('select count(*)::int n from location_tax_setup_requests where location_id=$1',[otherLocation])).rows[0].n,0);

    const {locationTaxAddressHash}=await import('../../src/server/modules/location-tax/opentaxrate-provider.js');
    const autoAddress='100 Main Street, Los Angeles, CA 90001';
    const failingContext={...context,actor:{id:randomUUID(),role:'admin'}};
    const fixtureResult={provider:'opentaxrate',addressHash:locationTaxAddressHash(autoAddress),state:'CA',rate:'8.75',
      components:[{name:'California tax',rate:'8.75',compound:false}],evidence:{effectiveDate:new Date().toISOString().slice(0,10),confirmedAddress:autoAddress}};
    const failedAuto=await previewLocationTax(failingContext,f.locationId,{kind:'automatic',address:autoAddress,expectedVersion:0},
      {lookup:async()=>fixtureResult});
    const taxRowsBefore=(await pool.query('select count(*)::int n from inventory_tax_profile_versions where company_id=$1',[f.companyId])).rows[0].n;
    const profileRowsBefore=(await pool.query('select count(*)::int n from inventory_tax_profiles where company_id=$1',[f.companyId])).rows[0].n;
    const locationAddressBefore=(await pool.query('select address from locations where id=$1',[f.locationId])).rows[0].address;
    await assert.rejects(applyLocationTax(failingContext,f.locationId,{capability:failedAuto.capability,expectedVersion:0,idempotencyKey:randomUUID()}),{code:'23503'});
    assert.deepEqual(await counts(),before,'failed automatic version insert rolls back setup, audit, and request');
    assert.equal((await pool.query('select count(*)::int n from inventory_tax_profile_versions where company_id=$1',[f.companyId])).rows[0].n,taxRowsBefore);
    assert.equal((await pool.query('select count(*)::int n from inventory_tax_profiles where company_id=$1',[f.companyId])).rows[0].n,profileRowsBefore);
    assert.equal((await pool.query('select address from locations where id=$1',[f.locationId])).rows[0].address,locationAddressBefore);

    const policyPreview=await previewLocationTax(context,f.locationId,{kind:'existing',profileVersionId:taxId,expectedVersion:0});
    const profileId=(await pool.query('select profile_id from customer_document_profile_versions where id=$1',[docs.profileVersionId])).rows[0].profile_id;
    const changed=(await pool.query(`insert into customer_document_profile_versions(company_id,profile_id,version,previous_version_id,shop_identity,document_terms,authorization_text,
      discount_policy,line_tax_policy,default_currency,tax_profile_version_id,published_by_user_id,idempotency_key,request_hash,estimate_number_prefix,
      estimate_number_digits,invoice_number_prefix,invoice_number_digits,estimate_validity_days,informational_only)
      select company_id,profile_id,version+1,id,shop_identity,document_terms,authorization_text,discount_policy,
      jsonb_set(line_tax_policy,'{labor}','"inclusive"'::jsonb),default_currency,tax_profile_version_id,published_by_user_id,$2,$3,
      estimate_number_prefix,estimate_number_digits,invoice_number_prefix,invoice_number_digits,estimate_validity_days,informational_only
      from customer_document_profile_versions where id=$1 returning id`,[docs.profileVersionId,randomUUID(),'f'.repeat(64)])).rows[0];
    await pool.query('update customer_document_profiles set current_version_id=$2 where id=$1',[profileId,changed.id]);
    await assert.rejects(applyLocationTax(context,f.locationId,{capability:policyPreview.capability,expectedVersion:0,idempotencyKey:randomUUID()}),{code:'LOCATION_TAX_POLICY_CHANGED'});
    assert.deepEqual(await counts(),before);

    const archivedPreview=await previewLocationTax(context,f.locationId,{kind:'existing',profileVersionId:taxId,expectedVersion:0});
    const inventoryProfileId=(await pool.query('select profile_id from inventory_tax_profile_versions where id=$1',[taxId])).rows[0].profile_id;
    await pool.query('update inventory_tax_profiles set current_version_id=null where id=$1',[inventoryProfileId]);
    await assert.rejects(applyLocationTax(context,f.locationId,{capability:archivedPreview.capability,expectedVersion:0,idempotencyKey:randomUUID()}),{code:'LOCATION_TAX_PROFILE_UNAVAILABLE'});
    assert.deepEqual(await counts(),before);
    assert.deepEqual((await pool.query('select snapshot,content_hash from customer_document_revisions where id=$1',[docs.revisionId])).rows[0],original);
  } finally {await closePool();}
});

test('manual binding without a commercial profile stays visible at a blank address with the correct next action', {skip:process.env.RUN_INSPECTION_MAINTENANCE_INTEGRATION!=='1'}, async()=>{
  const pool=getPool();
  try {
    const f=await seedMaintenanceFixture(pool);
    const docs=await seedWorkorderDocumentsFixture(pool,f);
    const taxId=(await pool.query('select tax_profile_version_id from customer_document_profile_versions where id=$1',[docs.profileVersionId])).rows[0].tax_profile_version_id;
    const locationId=randomUUID();
    await pool.query("insert into locations(id,company_id,name,type,address) values($1,$2,'Blank manual site','shop',null)",[locationId,f.companyId]);
    await pool.query("insert into location_tax_setups(location_id,company_id,customer_billing,version,tax_mode) values($1,$2,true,1,'manual')",[locationId,f.companyId]);
    const {previewLocationTax,applyLocationTax}=await import('../../src/server/modules/location-tax/location-tax.service.js');
    const context={actor:{id:f.otherOfficeId,role:'admin'},companyIds:new Set([f.companyId]),companyRoles:new Map([[f.companyId,'admin']])};
    const preview=await previewLocationTax(context,locationId,{kind:'existing',profileVersionId:taxId,expectedVersion:1});
    const bound=await applyLocationTax(context,locationId,{capability:preview.capability,expectedVersion:1,idempotencyKey:randomUUID()});
    assert.equal(bound.address,'');
    assert.equal(bound.saved.profileVersionId,taxId);
    assert.equal(bound.saved.validity,'needs_review');
    assert.equal(bound.taxSetup.reason,'commercial_profile_required');
    const profileId=(await pool.query('select profile_id from inventory_tax_profile_versions where id=$1',[taxId])).rows[0].profile_id;
    await pool.query('update inventory_tax_profiles set current_version_id=null where id=$1',[profileId]);
    const stale=(await listLocationTaxes(context,f.companyId)).find(item=>item.id===locationId);
    assert.equal(stale.saved.profileVersionId,taxId);
    assert.equal(stale.taxSetup.reason,'tax_profile_unavailable');
  } finally {await closePool();}
});
