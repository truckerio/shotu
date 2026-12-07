import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { customerInvoicePaymentSummary, readGrantedInvoicePaymentSummary } from "./customer-payment-summary.js";
import { customerPaymentExportHtml } from "../../print/customer-payment-export.service.js";

test("payment balances keep exact minor units in the issued currency", () => {
  const summary = (currency, total, received) => customerInvoicePaymentSummary({
    currency, total_amount: total, received, confirmed: true, version: 2,
  });
  assert.equal(summary("USD", "100000000000.03", "100000000000.01").balanceDue, "0.02");
  assert.equal(summary("JPY", "300", "200").balanceDue, "100");
  assert.equal(summary("BHD", "4.071", "1.962").balanceDue, "2.109");
  assert.equal(summary("CLF", "4.0001", "4.0101").creditOwed, "0.0100");
});

test("authorized portal only displays the effective invoice and confirmed totals", async () => {
  const revision = { id: randomUUID(), companyId: randomUUID(), locationId: randomUUID(), documentId: randomUUID(), documentType: "invoice" };
  const readPayments = async (scope, options) => {
    assert.equal(scope, revision);
    assert.equal(options.includeEntries, false);
    return { revision_id: revision.id, currency: "USD", total_amount: "90.00", received: "40.00", version: 1, confirmed: false };
  };
  const summary = await readGrantedInvoicePaymentSummary(revision, { readPayments });
  assert.equal(summary.received, null);
  assert.equal(summary.balanceDue, null);
  assert.equal(summary.status, "not_recorded");
  assert.equal(await readGrantedInvoicePaymentSummary(revision, {
    readPayments: async (scope, options) => ({ ...await readPayments(scope, options), revision_id: randomUUID() }),
  }), null);
  assert.equal(await readGrantedInvoicePaymentSummary(revision, {
    readPayments: async (scope, options) => ({ ...await readPayments(scope, options), closed: true }),
  }), null);
});

test("payment exports retain money and adjustment evidence with escaped payer details", () => {
  const receipt = { id: randomUUID(), kind: "receipt", payer: '<img src="x">', amount: "100.05", date: "2026-01-01", method: "check", revisionNumber: 1 };
  const refund = { kind: "refund", receiptId: receipt.id, amount: "0.04", date: "2026-01-02", method: "check", revisionNumber: 2 };
  const history = {
    summary: {
      currency: "USD", invoiceTotal: "200.00", received: "100.01", balanceDue: "99.99",
      creditOwed: null, status: "part_paid", historyConfirmed: true,
    },
    entries: [refund, receipt], invoiceNumber: "INV-002", defaultPayer: "Customer",
  };
  const statement = customerPaymentExportHtml(history);
  assert.match(statement, /USD 99\.99/);
  assert.match(statement, /USD 100\.01/);
  const receiptHtml = customerPaymentExportHtml(history, { receiptId: receipt.id });
  assert.match(receiptHtml, /Recorded payment receipt/);
  assert.match(receiptHtml, /USD 100\.05/);
  assert.match(receiptHtml, /USD 0\.04/);
  assert.match(receiptHtml, /&lt;img src=&quot;x&quot;&gt;/);
  assert.doesNotMatch(receiptHtml, /<img/);
  assert.throws(() => customerPaymentExportHtml(history, { receiptId: randomUUID() }), { statusCode: 404 });
});
