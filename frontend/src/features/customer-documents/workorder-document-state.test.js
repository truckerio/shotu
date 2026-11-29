import assert from "node:assert/strict";
import test from "node:test";
import { shouldReviewInvoice, workorderCustomerAuthorizationLabel } from "./workorder-document-state.js";

test("only completed, server-reconciled work opens an unissued invoice", () => {
  const ready = { status: "mechanic_done", reconciliation: { invoiceEligible: true }, documents: {} };
  assert.equal(shouldReviewInvoice(ready), true);
  assert.equal(shouldReviewInvoice({ ...ready, status: "in_progress" }), false);
  assert.equal(shouldReviewInvoice({ ...ready, reconciliation: { invoiceEligible: false } }), false);
  assert.equal(shouldReviewInvoice({ ...ready, reconciliation: { invoiceEligible: "true" } }), false);
  assert.equal(shouldReviewInvoice({ ...ready, documents: { invoice: { id: "issued" } } }), false);
  assert.equal(shouldReviewInvoice(null), false);
});

test("manager approval and Odoo entry keep an eligible uninvoiced workorder ready for invoice review", () => {
  for (const status of ["closed", "odoo_entered"]) {
    assert.equal(shouldReviewInvoice({ status, reconciliation: { invoiceEligible: true }, documents: {} }), true);
  }
});

test("Review describes recorded Estimate authorization without requiring a legacy signature", () => {
  assert.equal(workorderCustomerAuthorizationLabel({ authorizationClassification: "approval_not_required" }), "No approval required");
  const required = { authorizationClassification: "required_external_customer" };
  assert.equal(workorderCustomerAuthorizationLabel(required), "Awaiting customer approval");
  assert.equal(workorderCustomerAuthorizationLabel({
    ...required, documents: { estimate: { response: { status: "accepted", customerName: "Fleet manager" } } },
  }), "Accepted by Fleet manager");
  assert.equal(workorderCustomerAuthorizationLabel({
    ...required, documents: { estimate: { response: { status: "voided" } } },
  }), "Estimate voided");
});
