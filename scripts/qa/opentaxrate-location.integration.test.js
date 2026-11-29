import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { getPool, closePool } from "../../src/server/db/pool.js";
import { createLocationWithTemplate } from "../../src/server/db/repositories/locations.repo.js";
import { getCustomerDocumentProfileForScope, publishCustomerDocumentProfile } from "../../src/server/db/repositories/customer-documents.repo.js";
import { listLocationTaxes, saveLocationTax } from "../../src/server/modules/location-tax/location-tax.service.js";
import { buildCustomerDocumentSource } from "../../src/server/modules/customer-documents/customer-document-source.service.js";
import { buildCustomerDocumentProjection } from "../../src/server/modules/customer-documents/customer-document-projection.js";
import { seedMaintenanceFixture } from "./inspection-maintenance-fixture.js";
import { seedWorkorderDocumentsFixture } from "./workorder-documents-fixture.js";

// Run only through the existing disposable PostgreSQL fixture runner. This is a
// local HTTP fixture, not a call to or an assertion about live provider data.
test("automatic location tax binds a verified address and preserves commercial and issued evidence", {
  skip: process.env.RUN_INSPECTION_MAINTENANCE_INTEGRATION !== "1",
}, async () => {
  const database = new URL(process.env.DATABASE_URL);
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(database.hostname));
  assert.match(database.pathname, /^\/inspection_maintenance_test_[a-f0-9]{32}$/);
  const requests = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    requests.push(url);
    if (url.pathname === "/geocoder/locations/onelineaddress") {
      const address=url.searchParams.get("address");
      const [street,city,tail]=address.split(",").map(x=>x.trim()); const [state,zip]=tail.split(/\s+/);
      const words=street.split(" ");const suffixType=words.pop();words.shift();
      res.writeHead(200,{"content-type":"application/json"});
      return res.end(JSON.stringify({result:{addressMatches:[{matchedAddress:`${street}, ${city}, ${state}, ${zip}`,addressComponents:{streetName:words.join(" "),suffixType,city,state,zip}}]}}));
    }
    const state = url.searchParams.get("state");
    if (url.searchParams.get("street").startsWith("999")) {
      res.writeHead(422, { "content-type": "application/json" });
      return res.end(JSON.stringify({ code: "ADDRESS_NEEDS_CONFIRMATION" }));
    }
    const rate = state === "CA" ? 0.0875 : state === "NY" ? 0.08875 : 0;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ state, rate, source: "local-fixture", match: state === "OR" ? "statewide" : "street",
      parts: [{ kind: "state", code: state, name: "Fixture tax", rate }] }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const previousUrl = process.env.OPENTAXRATE_URL;
  const previousKey = process.env.OPENTAXRATE_API_KEY;
  const previousAddressUrl=process.env.OPENTAXRATE_ADDRESS_URL;
  process.env.OPENTAXRATE_URL = `http://127.0.0.1:${server.address().port}`;
  delete process.env.OPENTAXRATE_API_KEY;
  process.env.OPENTAXRATE_ADDRESS_URL=process.env.OPENTAXRATE_URL;
  const pool = getPool();
  try {
    const f = await seedMaintenanceFixture(pool);
    const docs = await seedWorkorderDocumentsFixture(pool, f);
    const issuedBefore = (await pool.query("select snapshot,content_hash from customer_document_revisions where id=$1", [docs.revisionId])).rows[0];
    const companyProfile = randomUUID();
    await pool.query("insert into customer_document_profiles(id,company_id,created_by_user_id) values($1,$2,$3)", [companyProfile, f.companyId, f.otherOfficeId]);
    const commercial = (await pool.query(`insert into customer_document_profile_versions(company_id,profile_id,version,shop_identity,document_terms,authorization_text,discount_policy,default_currency,tax_profile_version_id,published_by_user_id,idempotency_key,request_hash,line_tax_policy)
      select company_id,$2,1,shop_identity,document_terms,authorization_text,discount_policy,default_currency,tax_profile_version_id,published_by_user_id,$3,request_hash,line_tax_policy
      from customer_document_profile_versions where id=$1 returning id,tax_profile_version_id`, [docs.profileVersionId, companyProfile, randomUUID()])).rows[0];
    await pool.query("update customer_document_profiles set current_version_id=$2 where id=$1", [companyProfile, commercial.id]);
    const ctx = { actor: { id: f.otherOfficeId, role: "admin" }, companyIds: new Set([f.companyId]),
      companyRoles: new Map([[f.companyId, "admin"]]), locationIds: new Set([f.locationId]) };
    const create = (name, address) => createLocationWithTemplate({ companyId: f.companyId, name, type: "shop", address,
      actorId: f.otherOfficeId, customerBilling: true, idempotencyKey: randomUUID() });
    const ca = await create("Automatic CA", "100 Main Street, Los Angeles, CA 90001");
    let rows = await listLocationTaxes(ctx, f.companyId);
    const caSetup = rows.find((row) => row.id === ca.id).taxSetup;
    assert.equal(caSetup.status, "ready");
    assert.equal(caSetup.mode, "automatic");
    assert.equal(rows.find((row) => row.id === ca.id).saved.name,'Automatic CA tax');
    assert.equal(Number(caSetup.taxRate), 8.75);
    assert.ok(requests.some((url) => url.pathname === "/v1/rate" && url.searchParams.get("state") === "CA"));
    // Seed the result of the Settings preview/apply confirmation; the browser
    // setup suite covers the user interaction and authorization boundary.
    await pool.query("update location_tax_setups set default_transaction_context='ordinary_retail_repair' where company_id=$1 and location_id=$2", [f.companyId, ca.id]);
    const profile = await getCustomerDocumentProfileForScope({ companyId: f.companyId, locationId: ca.id });
    assert.equal(profile.id, commercial.id);
    const publishedIdentity=(await pool.query("select shop_identity from customer_document_profile_versions where id=$1",[commercial.id])).rows[0].shop_identity;
    assert.deepEqual(profile.shopIdentity,publishedIdentity,"Tax lookup cannot republish legal identity");
    assert.equal(profile.automaticTax.state, "ready");
    assert.equal(profile.taxProfileVersionId, caSetup.taxProfileVersionId);
    assert.notEqual(profile.taxProfileVersionId, commercial.tax_profile_version_id);
    const storedCommercial = (await pool.query("select tax_profile_version_id from customer_document_profile_versions where id=$1", [commercial.id])).rows[0];
    assert.equal(storedCommercial.tax_profile_version_id, commercial.tax_profile_version_id);

    // Exercise the real canonical source and financial projection using the bound profile.
    const saved = { id: randomUUID(), companyId: f.companyId, locationId: ca.id, status: "active", version: 1,
      payload: { companyId: f.companyId, locationId: ca.id, concern: "Repair", formData: {
        customerCompanyName: "Fixture customer", laborHours: "1", laborTaxKind: "ordinary_repair", partsTaxKind: "replacement_parts", repairTaxConfirmed: true,
        laborProduct: { productId: randomUUID(), name: "Repair", uomCode: "hr" },
        parts: [{ catalogPartId: randomUUID(), partNo: "P1", qty: "1", uomCode: "ea", repairOrder: "Part" }],
      } } };
    const price = { selection: "selling_price", unitPrice: "100", totalPrice: "100", currency: "USD" };
    const pricing = { fingerprint: "a".repeat(64),
      parts: [{ partIndex: 0, status: "known", taxCategoryCode: "replacement_part", price }],
      labor: { status: "known", taxCategoryCode: "ordinary_repair_labor", price } };
    const source = (activeProfile=profile) => buildCustomerDocumentSource(ctx, { kind: "draft", id: saved.id, expectedVersion: 1 },
      { lineDiscounts: [], documentDiscount: null, overrideReasons: [] }, activeProfile,
      { getDraft: async () => saved, readCreatePricing: async () => pricing });
    const projection = buildCustomerDocumentProjection(await source()).projection;
    assert.equal(projection.lines[0].taxTreatment, "out_of_scope");
    assert.equal(projection.lines[1].taxTreatment, "exclusive");
    assert.equal(projection.totals.tax, "8.75");
    saved.payload.formData.laborTaxKind = "fabrication";
    assert.equal(buildCustomerDocumentProjection(await source()).projection.totals.tax, "8.75", "Saved item categories own tax treatment, not legacy job selectors");
    pricing.labor.taxCategoryCode = "fabrication_labor";
    await assert.rejects(source(), { code: "CUSTOMER_DOCUMENT_TAX_NOT_CONFIGURED" });
    pricing.labor.taxCategoryCode = "ordinary_repair_labor";
    pricing.parts[0].taxCategoryCode = null;
    await assert.rejects(source(), { code: "CUSTOMER_DOCUMENT_TAX_NOT_CONFIGURED" });
    pricing.parts[0].taxCategoryCode = "replacement_part";

    const retry = { expectedVersion: caSetup.version, idempotencyKey: randomUUID(), customerBilling: true, mode: "automatic" };
    const refreshed = await saveLocationTax(ctx, ca.id, retry);
    assert.equal((await saveLocationTax(ctx, ca.id, retry)).taxSetup.taxProfileVersionId, refreshed.taxSetup.taxProfileVersionId);
    await assert.rejects(saveLocationTax(ctx, ca.id, { ...retry, idempotencyKey: randomUUID() }), { statusCode: 409 });
    await assert.rejects(listLocationTaxes(ctx, f.otherCompanyId), { statusCode: 403 });
    await assert.rejects(saveLocationTax({ ...ctx, companyRoles: new Map([[f.companyId, "office"]]) }, ca.id, retry), { statusCode: 404 });
    const priorId = refreshed.taxSetup.taxProfileVersionId;
    await pool.query("update locations set address=$2 where id=$1", [ca.id, "200 Main Street, New York, NY 10001"]);
    const stale = await getCustomerDocumentProfileForScope({ companyId: f.companyId, locationId: ca.id });
    assert.notEqual(stale?.automaticTax?.state, "ready");
    const staleView = (await listLocationTaxes(ctx, f.companyId)).find((row) => row.id === ca.id);
    const ny = await saveLocationTax(ctx, ca.id, { expectedVersion: staleView.taxSetup.version, idempotencyKey: randomUUID(), customerBilling: true, mode: "automatic" });
    assert.equal(Number(ny.taxSetup.taxRate), 8.875);
    assert.notEqual(ny.taxSetup.taxProfileVersionId, priorId);
    saved.payload.formData.laborTaxKind="ordinary_repair";
    const nyProfile=await getCustomerDocumentProfileForScope({companyId:f.companyId,locationId:ca.id});
    assert.equal(buildCustomerDocumentProjection(await source(nyProfile)).projection.totals.tax,"17.75","New York taxes the ordinary parts and repair labor, unlike California");

    assert.equal((await pool.query("select count(*)::int n from inventory_tax_profile_versions where id=$1", [priorId])).rows[0].n, 1);
    assert.deepEqual((await pool.query("select snapshot,content_hash from customer_document_revisions where id=$1", [docs.revisionId])).rows[0], issuedBefore);
    await pool.query("update operational_workorders set form_data=form_data || $2::jsonb where id=$1", [docs.workorderId, JSON.stringify({ laborTaxKind: "ordinary_repair", partsTaxKind: "replacement_parts", repairTaxConfirmed: true })]);
    await pool.query(`update operational_workorders set form_data=jsonb_set(form_data,'{laborProduct}',(form_data->'laborProduct') || '{"code":"CATALOG-CODE","externalId":""}'::jsonb) where id=$1`,[docs.workorderId]);
    const sameLabor=(await pool.query("select form_data from operational_workorders where id=$1",[docs.workorderId])).rows[0].form_data;
    assert.equal(sameLabor.repairTaxConfirmed,true,"Catalog hydration of the same labor identity preserves confirmation");
    assert.equal(sameLabor.laborTaxKind,"ordinary_repair");
    await pool.query("update operational_workorders set form_data=jsonb_set(form_data, '{laborHours}', '\"2\"'::jsonb) where id=$1", [docs.workorderId]);
    const invalidated = (await pool.query("select form_data from operational_workorders where id=$1", [docs.workorderId])).rows[0].form_data;
    assert.notEqual(invalidated.repairTaxConfirmed, true);
    const choice=await create("Manual choice", "100 Main Street, Los Angeles, CA 90001");
    const beforeManual=await getCustomerDocumentProfileForScope({companyId:f.companyId,locationId:choice.id});
    await publishCustomerDocumentProfile({companyId:f.companyId,locationId:choice.id,actorId:f.otherOfficeId,expectedVersion:0,
      shopIdentity:beforeManual.shopIdentity,documentTerms:beforeManual.documentTerms,authorizationText:beforeManual.authorizationText,
      discountPolicy:beforeManual.discountPolicy,lineTaxPolicy:beforeManual.lineTaxPolicy,defaultCurrency:"USD",
      taxProfileVersionId:beforeManual.taxProfileVersionId,documentNumbering:beforeManual.documentNumbering,
      estimateValidityDays:beforeManual.estimateValidityDays,idempotencyKey:randomUUID(),requestHash:"b".repeat(64)});
    const afterManual=await getCustomerDocumentProfileForScope({companyId:f.companyId,locationId:choice.id});
    assert.equal(afterManual.automaticTax.state,'ready','Identity-only publication preserves the selected automatic binding');
    assert.equal(afterManual.taxProfileVersionId,beforeManual.taxProfileVersionId);
    // Execute the actual worker principal query against PostgreSQL, including
    // its UUID membership versus text audit identity boundary.
    await pool.query("update user_company_memberships set company_id=$2,role='admin' where user_id=$1",[f.otherOfficeId,f.companyId]);
    await pool.query(`update location_tax_setups set automatic_evidence=jsonb_set(automatic_evidence,'{evidence,effectiveDate}',to_jsonb((current_date-1)::text)) where location_id=$1`,[ca.id]);
    const {runLocationTaxRefresh}=await import("../../src/server/modules/location-tax/location-tax-refresh.worker.js");
    const beforeSweep=requests.length;
    await runLocationTaxRefresh();
    assert.ok(requests.length>beforeSweep,"Privileged worker refreshed the expired saved location");
    assert.equal((await listLocationTaxes(ctx,f.companyId)).find(row=>row.id===ca.id).taxSetup.status,"ready");
    const failed = await create("Unconfirmed", "999 Main Street, Los Angeles, CA 90001");
    const unsupported = await create("Oregon", "100 Main Street, Phoenix, AZ 85001");
    rows = await listLocationTaxes(ctx, f.companyId);
    assert.notEqual(rows.find((row) => row.id === failed.id).taxSetup.status, "ready");
    assert.notEqual(rows.find((row) => row.id === unsupported.id).taxSetup.status, "ready");
    assert.equal(rows.find((row) => row.id === failed.id).taxSetup.taxRate, null);
    const manualChoice=await create("Manual override","100 Main Street, Los Angeles, CA 90001");
    const effective=await getCustomerDocumentProfileForScope({companyId:f.companyId,locationId:manualChoice.id});
    await publishCustomerDocumentProfile({companyId:f.companyId,locationId:manualChoice.id,actorId:f.otherOfficeId,
      expectedVersion:0,shopIdentity:effective.shopIdentity,documentTerms:effective.documentTerms,
      authorizationText:effective.authorizationText,discountPolicy:effective.discountPolicy,lineTaxPolicy:effective.lineTaxPolicy,
      defaultCurrency:effective.defaultCurrency,taxProfileVersionId:effective.taxProfileVersionId,
      documentNumbering:effective.documentNumbering,estimateValidityDays:effective.estimateValidityDays,
      idempotencyKey:randomUUID(),requestHash:"a".repeat(64)});
    const manualAfter=await getCustomerDocumentProfileForScope({companyId:f.companyId,locationId:manualChoice.id});
    assert.equal(manualAfter.automaticTax.state,'ready','Publishing identity with the same tax version preserves the binding');
    assert.equal(manualAfter.taxProfileVersionId,effective.taxProfileVersionId);
    const audit=(await pool.query("select setup from location_tax_setup_audit where location_id=$1 order by id desc limit 1",[ca.id])).rows[0].setup;
    assert.ok(audit.automaticEvidence?.evidence?.confirmedAddress,"Immutable audit retains exact address evidence");

  } finally {
    if (previousUrl === undefined) delete process.env.OPENTAXRATE_URL; else process.env.OPENTAXRATE_URL = previousUrl;
    if (previousKey === undefined) delete process.env.OPENTAXRATE_API_KEY; else process.env.OPENTAXRATE_API_KEY = previousKey;
    if(previousAddressUrl===undefined)delete process.env.OPENTAXRATE_ADDRESS_URL;else process.env.OPENTAXRATE_ADDRESS_URL=previousAddressUrl;
    await new Promise((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
    await closePool();
  }
});
