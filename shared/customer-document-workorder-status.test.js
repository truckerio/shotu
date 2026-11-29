import test from "node:test";
import assert from "node:assert/strict";
import { isInvoiceReadyWorkorderStatus } from "./customer-document-workorder-status.js";

test("completed repairs remain billable after manager approval and Odoo recording", () => {
  for (const status of ["mechanic_done", "closed", "odoo_entered"]) {
    assert.equal(isInvoiceReadyWorkorderStatus(status), true);
  }
  for (const status of ["accepted", "in_progress", "cancelled", "draft", "", null, undefined]) {
    assert.equal(isInvoiceReadyWorkorderStatus(status), false);
  }
});
