import assert from "node:assert/strict";
import test from "node:test";
import { projectProtectedWorkorderDetail } from "../src/server/modules/workorders/workorder-module-projection.js";
import { buildOfficeWorkorderPatch } from "../frontend/src/features/office/useOfficeWorkorderActions.js";

test("classification save preserves customer identity from projected workorder detail", () => {
  const account = "11111111-1111-4111-8111-111111111111";
  const contact = "22222222-2222-4222-8222-222222222222";
  const detail = {workorder:{id:"wo",formData:{unitNo:"T1",customerAccountId:account,customerContactId:contact,customerEmail:"private@example.com",customerPhone:"555-0100",laborTaxKind:"ordinary_repair"}}};
  const decisions = {unit:{access:"read"},concern:{access:"write"}};
  const projected = projectProtectedWorkorderDetail(detail, decisions, {viewerRole:"office",canReadCustomerFinancials:true});
  const patch = buildOfficeWorkorderPatch({activeWorkorder:projected, form:{unitNo:"T1",laborTaxKind:"fabrication",parts:[]}});
  assert.equal(patch.formData.customerAccountId,account);
  assert.equal(patch.formData.customerContactId,contact);
  assert.equal(Object.hasOwn(projected.workorder.formData,"customerEmail"),false);
  assert.equal(Object.hasOwn(projected.workorder.formData,"customerPhone"),false);
  const hidden=projectProtectedWorkorderDetail(detail,{unit:{access:"hidden"},concern:{access:"write"}},{viewerRole:"office",canReadCustomerFinancials:true});
  assert.equal(Object.hasOwn(hidden.workorder.formData,"customerAccountId"),false);
  assert.equal(Object.hasOwn(hidden.workorder.formData,"customerContactId"),false);
});
