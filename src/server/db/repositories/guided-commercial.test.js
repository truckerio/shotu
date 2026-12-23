import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { publishCustomerDocumentProfileSchema as schema } from "../../modules/customer-documents/customer-documents.schemas.js";
import { publishCustomerDocumentProfile } from "./customer-documents.repo.js";
import { locationTaxAddressHash } from "../../modules/location-tax/opentaxrate-provider.js";
import { reviewedRepairRules } from "../../modules/customer-documents/automatic-repair-tax.js";

const input = {
  companyId: randomUUID(), locationId: randomUUID(), expectedVersion: 0,
  shopIdentity: { legalName: "QA Garage", address: "Test address" },
  documentTerms: {}, authorizationText: "QA only", discountPolicy: {},
  lineTaxPolicy: null, automaticSetupVersion: 3, defaultCurrency: "USD",
  taxProfileVersionId: randomUUID(), idempotencyKey: randomUUID(),
};
const state = { tax_mode: "automatic", provider: "opentaxrate", version: 3,
  tax_profile_version_id: input.taxProfileVersionId, tax_state: "active", address: "Test address",
  automatic_evidence: { addressHash: locationTaxAddressHash("Test address"), state: "AZ", rules: reviewedRepairRules("AZ"),
    evidence: { effectiveDate: new Date().toISOString().slice(0,10) } } };

test("manual, company-wide and unversioned profile publication cannot skip line decisions", () => {
  assert(schema.safeParse(input).success);
  for (const fields of [{locationId:null},{automaticSetupVersion:undefined},{automaticSetupVersion:0},{lineTaxPolicy:{}}])
    assert.equal(schema.safeParse({...input,...fields}).success,false);
});

function publish(binding) {
  const client = { async query(sql, args) {
    if (sql.includes("from locations where")) return {rows:[{id:input.locationId}]};
    if (sql.includes("from location_tax_setups s") && sql.includes("for update of s")) return {rows:[binding]};
    if (sql.includes("select version.id,version.currency")) return {rows:[{id:input.taxProfileVersionId,currency:"USD"}]};
    if (sql.includes("insert into customer_document_profiles(")) return {rows:[{id:randomUUID()}]};
    if (sql.includes("insert into customer_document_profile_versions(")) return {rows:[{version:1,line_tax_policy:JSON.parse(args[8])}]};
    assert(!sql.includes("update location_tax_setups"),"must not downgrade location to manual");
    return {rows:[]};
  }};
  return publishCustomerDocumentProfile({...schema.parse(input), actorId:randomUUID(), requestHash:"a".repeat(64)},{client});
}
test("first publication retains automatic setup and never invents manual exemptions", async () => {
  const result = await publish(state);
  assert.deepEqual(result.profileVersion.lineTaxPolicy, Object.fromEntries(["labor","part","shop_supply","fee","core_charge","credit"].map(key=>[key,"not_configured"])));
});
test("stale, mismatched, changed address and inactive automatic bindings reject publication", async () => {
  for (const patch of [{version:4},{tax_profile_version_id:randomUUID()},{address:"Changed"},{tax_state:"archived"},{tax_mode:"manual"}])
    await assert.rejects(publish({...state,...patch}), {code:"LOCATION_TAX_VERSION_CONFLICT"});
});

test("PostgreSQL keeps automatic tax active across first publish, replay and failed stale republish", {
  skip: process.env.RUN_INSPECTION_MAINTENANCE_INTEGRATION !== "1",
}, async () => {
  const url = new URL(process.env.DATABASE_URL);
  assert.ok(["localhost","127.0.0.1","[::1]"].includes(url.hostname));
  assert.match(url.pathname,/^\/inspection_maintenance_test_[a-f0-9]{32}$/);
  const {getPool,closePool}=await import("../pool.js");
  const {seedMaintenanceFixture}=await import("../../../../scripts/qa/inspection-maintenance-fixture.js");
  const {provisionAutomaticTax}=await import("../../modules/location-tax/automatic-tax-binding.js");
  const {publishCustomerDocumentProfile:publishProfile}=await import("../../modules/customer-documents/customer-documents.service.js");
  const {readBusinessSetup}=await import("../../modules/business-setup/business-setup.service.js");
  const {permissionsForRole}=await import("../../auth/permissions.js");
  const pool=getPool();
  try {
    const {companyId,locationId,officeId,otherCompanyId}=await seedMaintenanceFixture(pool);
    const admin={actor:{id:officeId,role:"admin"},companyIds:new Set([companyId]),companyRoles:new Map([[companyId,"admin"]]),locationIds:new Set([locationId]),permissions:permissionsForRole("admin")};
    await pool.query("update locations set address=$1 where id=$2",[state.address,locationId]);
    const binding = await provisionAutomaticTax(pool,{companyId,locationId,actorId:officeId,result:{
      ...state.automatic_evidence,provider:"opentaxrate",rate:"8",components:[{name:"QA",rate:"8",compound:false}]}});
    await pool.query(`insert into location_tax_setups(company_id,location_id,customer_billing,version,tax_mode,provider,tax_profile_version_id,automatic_evidence,default_transaction_context)
      values($1,$2,true,3,'automatic','opentaxrate',$3,$4,'ordinary_retail_repair')`,[companyId,locationId,binding.versionId,binding.evidence]);
    const payload={...input,companyId,locationId,taxProfileVersionId:binding.versionId};
    await assert.rejects(publishProfile({...admin,companyRoles:new Map([[companyId,"office"]])},payload),{statusCode:403});
    await assert.rejects(publishProfile(admin,{...payload,companyId:otherCompanyId}),{statusCode:404});
    const published=await publishProfile(admin,payload);
    assert.equal(published.profileVersion.version,1);
    assert.equal((await publishProfile(admin,payload)).replayed,true);
    assert.equal((await readBusinessSetup(admin,{companyId,locationId})).billing.ready,true);
    const current=async()=> (await pool.query("select tax_mode,version from location_tax_setups where location_id=$1",[locationId])).rows[0];
    assert.deepEqual(await current(),{tax_mode:"automatic",version:3});
    await pool.query("update locations set address='Another address' where id=$1",[locationId]);
    await assert.rejects(publishProfile(admin,{...payload,expectedVersion:1,idempotencyKey:randomUUID()}),{code:"LOCATION_TAX_VERSION_CONFLICT"});
    assert.deepEqual(await current(),{tax_mode:"automatic",version:4});
    assert.equal((await readBusinessSetup(admin,{companyId,locationId})).billing.ready,false);
  } finally { await closePool(); }
});
