import test from "node:test";
import assert from "node:assert/strict";
import { setupDraft, usesCustomerBilling, businessSetupUrl } from "./business-setup-model.js";

test("fleet-only setup never requests a billing step", () => {
  assert.equal(usesCustomerBilling("fleet_only"), false);
  assert.equal(usesCustomerBilling(""), false);
  assert.equal(usesCustomerBilling("customer_repairs"), true);
  assert.equal(usesCustomerBilling("both"), true);
});
test("resume keeps saved identity ahead of suggested defaults", () => {
  const saved = { legalName: "Saved", address: "Saved address", phone: "", email: "" };
  assert.deepEqual(setupDraft({ setup: { operatingMode: "fleet_only", shopIdentity: saved }, defaults: { legalName: "Other" } }).shopIdentity, saved);
  assert.equal(setupDraft({ setup: null, defaults: { legalName: "Company" } }).shopIdentity.legalName, "Company");
});
test("setup navigation preserves the selected company and location", () => {
  const url = new URL(businessSetupUrl("company&x", "location"), "http://localhost");
  assert.equal(url.searchParams.get("commercialCompany"), "company&x");
  assert.equal(url.searchParams.get("commercialLocation"), "location");
  assert.equal(url.searchParams.get("settingsTab"), "business");
});

import * as model from "./business-setup-model.js";
test("one ready shop cannot hide an incomplete location or manual approval", () => {
  const ready = { address: "1 Main St, Mesa, AZ 85201", taxSetup: { status: "ready" } };
  const unconfigured = { address: "", taxSetup: { status: "needs_attention" } };
  const needsDocuments = {...ready, saved: { profileVersionId: "saved" }, taxSetup: { status: "needs_attention", reason: "commercial_profile_required" }};
  for (const shops of [[ready, unconfigured, needsDocuments],[needsDocuments, unconfigured, ready]]) {
    const state = model.shopProgress(shops);
    assert.equal(state.ready,1);
    assert.equal(state.taxed,2);
    assert.equal(state.next,"shops");
    assert.equal(state.complete,false);
  }
  assert.equal(model.shopProgress([needsDocuments],{}).next,"documents");
  assert.equal(model.shopProgress([ready],{}).complete,true);
  assert.equal(model.shopProgress([]).complete,false);
  assert.equal(model.shopProgress([{...ready,taxSetup:{status:"ready",testMode:true}}]).ready,0);
});
test("saved location tax requiring transaction review cannot mark a shop billable", () => {
  const row = {saved:{scope:"location"},taxSetup:{status:"ready",version:1,defaultTransactionContext:"review_required"}};
  assert.equal(model.canBill(row),false);
  assert.equal(model.canBill({...row,taxSetup:{...row.taxSetup,defaultTransactionContext:"ordinary_retail_repair"}}),true);
});
