import { test } from "node:test";
import assert from "node:assert/strict";
import { handleBusinessSetupApi } from "./business-setup.routes.js";
const companyId = "00000000-0000-0000-0000-000000000001";
const ctx = { actor: { role: "admin", id: "admin" }, sessionMode: "standard", companyIds: new Set([companyId]), companyRoles: new Map([[companyId,"admin"]]) };
const body = { companyId, expectedVersion: 0, idempotencyKey: "key-123456", laborRate: "90", locationLaborRates: {},
  invoiceTerms: "Net 15", authorizationMode: "estimate", authorizationText: "Approval required", partsPricing: "saved", markupPercent: "" };
async function run(method, context = ctx, payload = body) {
  let status, data;
  const route = new URL("http://localhost/api/admin/business-setup/preferences?companyId="+companyId);
  const helpers = { requestContext: context, sendJson: (_, code, result) => { status=code;data=result; }, readBody: async()=>payload };
  const handled = await handleBusinessSetupApi({ method }, {}, route, helpers, {
    readPreferences: async id => ({ preferences: { companyId: id } }),
    savePreferences: async input => ({ preferences: input })
  });
  assert.ok(handled);
  return { status, data };
}
test("billing preferences read and write are scoped to a live company admin",async()=>{
  assert.equal((await run("GET")).data.preferences.companyId,companyId);
  assert.equal((await run("PUT")).data.preferences.laborRate,"90");
  for (const method of ["GET","PUT"]) {
    await assert.rejects(run(method,{ ...ctx, companyRoles:new Map([[companyId,"office"]]) }),{statusCode:403});
    await assert.rejects(run(method,{ ...ctx, companyIds:new Set() }),{statusCode:403});
    await assert.rejects(run(method,{ ...ctx, companyRoles:new Map() }),{statusCode:404});
    await assert.rejects(run(method,{ ...ctx, sessionMode:"kiosk" }),{statusCode:403});
  }
});
test("preference controls cannot forge prices, override approvals, or inject malformed shops",async()=>{
  for(const invalid of [{laborRate:"-1"},{locationLaborRates:{invalid:"0"}},{partsPricing:"markup"},{markupPercent:"5"},
    {partsPricing:"markup",markupPercent:"not a number"},{applyPrices:true},{authorizationMode:"bypass"},{expectedVersion:-1}])
    assert.equal((await run("PUT",ctx,{...body,...invalid})).status,400);
});
