import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import test from "node:test";
import { PERMISSION } from "../../src/server/auth/permissions.js";
import { closePool, getPool } from "../../src/server/db/pool.js";
import { createRepairGrant, revokeRepairGrant } from "../../src/server/db/repositories/customer-repair-portal.repo.js";
import { readCustomerRepairPortal } from "../../src/server/modules/customer-repair-portal/customer-repair-portal.service.js";
import { createCustomerDocumentGrant } from "../../src/server/db/repositories/customer-documents.repo.js";
import { handleCustomerPaymentsApi } from "../../src/server/routes/customer-payments.routes.js";
import { readCustomerPortalDocument, voidCustomerDocument } from "../../src/server/modules/customer-documents/customer-documents.service.js";
import { customerDocumentHtml } from "../../shared/customer-document-template.js";
import {
  fixtureContext, requireDisposablePaymentsDatabase, seedCustomerPaymentsFixture, seedInvoice, seedInvoiceRevision,
} from "./customer-payments-fixture.js";

const enabled = process.env.RUN_CUSTOMER_PAYMENT_INTEGRATION === "1";
const date = "2026-01-01";

async function paymentRequest(revisionId, context, body, { query, ...dependencies } = {}) {
  const url = new URL(`http://localhost/api/customer-documents/revisions/${revisionId}/payments${query || ""}`);
  let response;
  const handled = await handleCustomerPaymentsApi({ method: body ? "POST" : "GET" }, {}, url, {
    requestContext: context,
    readBody: async () => body,
    sendJson: (_res, status, data) => { response = { status, data }; },
    sendPdfBytes: (_res, bytes, fileName) => { response = { status: 200, bytes, fileName }; },
  }, dependencies);
  assert.equal(handled, true);
  return response;
}

function receipt(history, amount, overrides = {}) {
  return {
    kind: "receipt", idempotencyKey: randomUUID(), expectedVersion: history.version,
    currency: history.summary.currency, amount, method: "check", date, ...overrides,
  };
}

async function storedRevision(pool, revisionId) {
  return (await pool.query("select snapshot,content_hash from customer_document_revisions where id=$1", [revisionId])).rows[0];
}

test("migrated legacy invoice remains unknown until an Admin reconciles its paid history", { skip: !enabled }, async () => {
  requireDisposablePaymentsDatabase();
  const pool = getPool();
  try {
    const existing = (await pool.query(
      `select revision.id, revision.issued_by_user_id, revision.company_id, revision.location_id
       from customer_document_revisions revision join customer_documents document on document.id=revision.document_id
       where document.document_type='invoice'`,
    )).rows;
    assert.equal(existing.length, 1, "legacy invoice survives migration and replay");
    const invoice = existing[0];
    const office = fixtureContext(invoice.issued_by_user_id, invoice.company_id, invoice.location_id, "office");
    const adminId = (await pool.query("select user_id from user_company_memberships where company_id=$1 and role='admin'", [invoice.company_id])).rows[0].user_id;
    const admin = fixtureContext(adminId, invoice.company_id, invoice.location_id, "admin");
    const frozen = await storedRevision(pool, invoice.id);
    assert.equal(frozen.snapshot.totals.total, "731.13");

    let { data } = await paymentRequest(invoice.id, office);
    assert.deepEqual(data.summary, {
      status: "not_recorded", currency: "USD", invoiceTotal: "731.13", received: null,
      balanceDue: null, creditOwed: null, historyConfirmed: false,
    });
    assert.equal(data.version, 0);
    assert.equal(data.entries.length, 0);
    ({ data } = await paymentRequest(invoice.id, office, receipt(data, "300")));
    assert.equal(data.summary.received, "300.00");
    assert.equal(data.summary.balanceDue, null);
    assert.equal(data.summary.status, "not_recorded");

    const opening = {
      kind: "opening_confirmed", reason: "Reviewed fixture check log and entered all matching receipts.",
      expectedVersion: data.version, currency: "USD", idempotencyKey: randomUUID(),
    };
    await assert.rejects(paymentRequest(invoice.id, office, opening), { statusCode: 403 });
    ({ data } = await paymentRequest(invoice.id, admin, opening));
    assert.equal(data.summary.received, "300.00");
    assert.equal(data.summary.balanceDue, "431.13");
    assert.equal(data.summary.status, "part_paid");
    assert.equal(data.entries.find((entry) => entry.kind === "opening_confirmed").actorId, adminId);
    assert.deepEqual(await storedRevision(pool, invoice.id), frozen);
  } finally {
    await closePool();
  }
});

test("new invoice routes record exact allocations, protect scope, and preserve invoice and grant evidence", { skip: !enabled }, async () => {
  requireDisposablePaymentsDatabase();
  const pool = getPool();
  try {
    const fixture = await seedCustomerPaymentsFixture(pool);
    const { office, mechanic, admin, otherTenant, companyId, locationId } = fixture;
    const invoice = await seedInvoice(pool, fixture);
    const { revisionId } = invoice;
    const frozen = await storedRevision(pool, revisionId);
    const frozenPrint = customerDocumentHtml(frozen.snapshot);
    let { data } = await paymentRequest(revisionId, office);
    assert.equal(data.version, 1);
    assert.equal(data.summary.status, "unpaid");
    assert.equal(data.summary.balanceDue, "731.13");
    assert.equal(data.canManage, false);
    await assert.rejects(paymentRequest(revisionId, null), { statusCode: 401 });
    await assert.rejects(paymentRequest(revisionId, otherTenant), { statusCode: 404 });
    await assert.rejects(paymentRequest(revisionId, mechanic), { statusCode: 403 });
    await assert.rejects(paymentRequest(revisionId, { ...office, locationIds: new Set() }), { statusCode: 404 });

    const first = receipt(data, "300", { payer: "QA Driver", reference: "QA check 1234" });
    await assert.rejects(paymentRequest(revisionId, mechanic, first), { statusCode: 403 });
    await assert.rejects(paymentRequest(revisionId, office, { ...first, currency: "CAD" }), { code: "CUSTOMER_PAYMENT_CURRENCY_MISMATCH" });
    await assert.rejects(paymentRequest(revisionId, office, { ...first, amount: "0.001" }), { statusCode: 400 });
    assert.equal((await paymentRequest(revisionId, office, { ...first, reference: "4111 1111 1111 1111" })).status, 400);
    assert.equal((await paymentRequest(revisionId, office, { ...first, actorId: fixture.adminId })).status, 400);

    const duplicate = await Promise.all([
      paymentRequest(revisionId, office, first),
      paymentRequest(revisionId, office, first),
    ]);
    assert.deepEqual(duplicate.map((result) => result.status).sort(), [200, 201]);
    assert.equal(duplicate[0].data.eventId, duplicate[1].data.eventId);
    data = duplicate[0].data;
    const firstId = data.eventId;
    assert.equal(data.summary.received, "300.00");
    assert.equal(data.summary.balanceDue, "431.13");
    assert.equal(data.entries[0].payer, "QA Driver");
    assert.equal(data.entries[0].actorId, fixture.officeId);
    await assert.rejects(paymentRequest(revisionId, office, { ...first, amount: "301" }), { code: "CUSTOMER_PAYMENT_IDEMPOTENCY_CONFLICT" });

    const final = receipt(data, "431.13", { method: "cash" });
    const concurrent = await Promise.allSettled([
      paymentRequest(revisionId, office, final),
      paymentRequest(revisionId, office, { ...final, idempotencyKey: randomUUID() }),
    ]);
    assert.equal(concurrent.filter((result) => result.status === "fulfilled").length, 1);
    assert.equal(concurrent.find((result) => result.status === "rejected").reason.code, "CUSTOMER_PAYMENT_STALE");
    ({ data } = await paymentRequest(revisionId, office));
    assert.equal(data.summary.status, "paid");
    assert.equal(data.summary.balanceDue, "0.00");
    assert.equal(data.entries[0].payer, "QA Fleet");

    const grant = await createCustomerDocumentGrant({
      companyId, locationId, revisionId, actorId: fixture.officeId,
      expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      idempotencyKey: randomUUID(), requestHash: "a".repeat(64),
    });
    const portal = await readCustomerPortalDocument(grant.rawToken, { idempotencyKey: randomUUID() });
    assert.deepEqual(portal.paymentSummary, data.summary);
    assert.ok(!JSON.stringify(portal).includes("QA check 1234"));
    await assert.rejects(readCustomerPortalDocument("x".repeat(43), { idempotencyKey: randomUUID() }), { statusCode: 404 });

    const repair = await createRepairGrant({
      companyId, locationId, workorderId: invoice.workorderId, actorId: fixture.officeId,
      expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      idempotencyKey: randomUUID(), requestHash: "b".repeat(64),
    });
    const repairView = await readCustomerRepairPortal(repair.rawToken);
    assert.deepEqual(repairView.documents.invoice.paymentSummary, data.summary);
    assert.ok(!JSON.stringify(repairView).includes("QA check 1234"));
    const derivedToken = createHmac("sha256", repair.rawToken)
      .update(`customer-repair-revision:${revisionId}`).digest("base64url");
    await assert.rejects(readCustomerPortalDocument(derivedToken, { idempotencyKey: randomUUID() }), { statusCode: 404 });
    await revokeRepairGrant({
      companyId, locationId, workorderId: invoice.workorderId, actorId: fixture.officeId, grantId: repair.grant.id,
    });
    await assert.rejects(readCustomerRepairPortal(repair.rawToken), { statusCode: 404 });

    const voidInput = { companyId, locationId, reason: "QA void financial fence", idempotencyKey: randomUUID() };
    await assert.rejects(voidCustomerDocument(office, revisionId, voidInput), { code: "CUSTOMER_PAYMENT_VOID_WITH_FUNDS" });
    await assert.rejects(seedInvoiceRevision(pool, invoice, {
      predecessor: invoice, currency: "CAD",
    }), { constraint: "customer_payment_revision_identity" });
    await assert.rejects(seedInvoiceRevision(pool, invoice, {
      predecessor: invoice, customer: { company: "Other customer" },
    }), { constraint: "customer_payment_revision_identity" });
    const revised = await seedInvoiceRevision(pool, invoice, { predecessor: invoice, total: "700.00" });
    const revisedId = revised.revisionId;
    ({ data } = await paymentRequest(revisedId, office));
    assert.equal(data.summary.status, "credit_owed");
    assert.equal(data.summary.received, "731.13");
    assert.equal(data.summary.balanceDue, "0.00");
    assert.equal(data.summary.creditOwed, "31.13");
    assert.ok(data.entries.every((entry) => entry.revisionId === revisionId));
    await assert.rejects(paymentRequest(revisionId, office, receipt(data, "5")), { code: "CUSTOMER_PAYMENT_STALE" });
    assert.equal((await readCustomerPortalDocument(grant.rawToken, { idempotencyKey: randomUUID() })).paymentSummary, undefined);

    const refund = {
      kind: "refund", expectedVersion: data.version, idempotencyKey: randomUUID(),
      currency: "USD", amount: "31.13", method: "cash", receiptId: firstId, reason: "Recorded credit return", date,
    };
    await assert.rejects(paymentRequest(revisedId, office, refund), { statusCode: 403 });
    ({ data } = await paymentRequest(revisedId, admin, refund));
    assert.equal(data.summary.status, "paid");
    assert.equal(data.entries[0].receiptId, firstId);
    assert.equal(data.entries[0].revisionId, revisedId);
    await assert.rejects(paymentRequest(revisedId, admin, {
      ...refund, expectedVersion: data.version, idempotencyKey: randomUUID(), amount: "268.88",
    }), { code: "CUSTOMER_PAYMENT_ADJUSTMENT_LIMIT" });
    await assert.rejects(paymentRequest(revisedId, admin, {
      ...refund, expectedVersion: data.version, idempotencyKey: randomUUID(), receiptId: randomUUID(),
    }), { statusCode: 404 });

    const secondId = data.entries.find((entry) => entry.kind === "receipt" && entry.id !== firstId).id;
    const reversal = {
      kind: "reversal", expectedVersion: data.version, idempotencyKey: randomUUID(),
      currency: "USD", receiptId: secondId, date, reason: "Correct duplicate cash receipt",
    };
    await assert.rejects(paymentRequest(revisedId, admin, { ...reversal, receiptId: firstId }), { code: "CUSTOMER_PAYMENT_ADJUSTMENT_LIMIT" });
    ({ data } = await paymentRequest(revisedId, admin, reversal));
    assert.equal(data.summary.status, "part_paid");
    assert.equal(data.summary.received, "268.87");
    assert.equal(data.summary.balanceDue, "431.13");

    const exported = await paymentRequest(revisedId, office, null, {
      query: `/export?receiptId=${firstId}`,
      renderHtmlToPdf: async (input, output) => {
        const { readFile, writeFile } = await import("node:fs/promises");
        const html = await readFile(input, "utf8");
        assert.match(html, /Recorded payment receipt/);
        assert.match(html, /USD 300\.00/);
        assert.match(html, /USD 31\.13/);
        await writeFile(output, "%PDF-1.7 fixture");
      },
    });
    assert.match(exported.fileName, /receipt-.*\.pdf$/);
    assert.equal(exported.bytes.subarray(0, 5).toString(), "%PDF-");

    await assert.rejects(pool.query("update customer_invoice_payment_events set amount=0 where id=$1", [firstId]), { code: "55000" });
    assert.deepEqual(await storedRevision(pool, revisionId), frozen);
    assert.equal(customerDocumentHtml((await storedRevision(pool, revisionId)).snapshot), frozenPrint);

    ({ data } = await paymentRequest(revisedId, admin, {
      ...refund, amount: "268.87", expectedVersion: data.version, idempotencyKey: randomUUID(),
    }));
    assert.equal(data.summary.received, "0.00");
    await voidCustomerDocument(office, revisedId, { ...voidInput, idempotencyKey: randomUUID() });
    ({ data } = await paymentRequest(revisedId, office));
    assert.equal(data.summary.status, "voided");
    assert.equal(data.canRecord, false);
    assert.equal(data.summary.balanceDue, null);
    await assert.rejects(paymentRequest(revisedId, office, receipt(data, "10")), { code: "CUSTOMER_PAYMENT_STALE" });
  } finally {
    await closePool();
  }
});

test("repair portal resolves payment summary with one database connection and denies direct child-token reads", { skip: !enabled }, async () => {
  requireDisposablePaymentsDatabase();
  const previousLimit = process.env.DB_POOL_MAX;
  process.env.DB_POOL_MAX = "1";
  const pool = getPool();
  try {
    const fixture = await seedCustomerPaymentsFixture(pool);
    const invoice = await seedInvoice(pool, fixture, { total: "100.00" });
    const { data } = await paymentRequest(invoice.revisionId, fixture.office);
    const payment = await paymentRequest(invoice.revisionId, fixture.office, receipt(data, "110.01"));
    assert.equal(payment.data.summary.creditOwed, "10.01");
    assert.equal(payment.data.summary.balanceDue, "0.00");
    const scope = { companyId: fixture.companyId, locationId: fixture.locationId, workorderId: invoice.workorderId, actorId: fixture.officeId };
    const repair = await createRepairGrant({
      ...scope,
      expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      idempotencyKey: randomUUID(), requestHash: "c".repeat(64),
    });
    const views = await Promise.all([readCustomerRepairPortal(repair.rawToken), readCustomerRepairPortal(repair.rawToken)]);
    for (const view of views) {
      const selected = view.documents.invoice;
      assert.equal(selected.revisionId, invoice.revisionId);
      assert.deepEqual(selected.paymentSummary, payment.data.summary);
      assert.equal(selected.paymentSummary.entries, undefined);
    }
    const derived = createHmac("sha256", repair.rawToken)
      .update(`customer-repair-revision:${invoice.revisionId}`).digest("base64url");
    await assert.rejects(readCustomerPortalDocument(derived, { idempotencyKey: randomUUID() }), { statusCode: 404 });
    await revokeRepairGrant({ ...scope, grantId: repair.grant.id });
    await assert.rejects(readCustomerRepairPortal(repair.rawToken), { statusCode: 404 });
  } finally {
    await closePool();
    if (previousLimit === undefined) delete process.env.DB_POOL_MAX;
    else process.env.DB_POOL_MAX = previousLimit;
  }
});

test("a concurrent payment and invoice void cannot leave allocated cash on a voided invoice", { skip: !enabled }, async () => {
  requireDisposablePaymentsDatabase();
  const pool = getPool();
  try {
    const fixture = await seedCustomerPaymentsFixture(pool);
    const invoice = await seedInvoice(pool, fixture);
    const { data } = await paymentRequest(invoice.revisionId, fixture.office);
    const [post, voided] = await Promise.allSettled([
      paymentRequest(invoice.revisionId, fixture.office, receipt(data, "20")),
      voidCustomerDocument(fixture.office, invoice.revisionId, {
        companyId: fixture.companyId, locationId: fixture.locationId,
        idempotencyKey: randomUUID(), reason: "QA invoice void raced with receipt",
      }),
    ]);
    const current = (await paymentRequest(invoice.revisionId, fixture.office)).data;
    if (post.status === "fulfilled") {
      assert.equal(voided.status, "rejected");
      assert.equal(voided.reason.code, "CUSTOMER_PAYMENT_VOID_WITH_FUNDS");
      assert.equal(current.summary.received, "20.00");
      assert.equal(current.summary.status, "part_paid");
    } else {
      assert.equal(voided.status, "fulfilled");
      assert.equal(post.reason.code, "CUSTOMER_PAYMENT_STALE");
      assert.equal(current.summary.received, "0.00");
      assert.equal(current.summary.status, "voided");
    }
  } finally {
    await closePool();
  }
});


test("authorized customers see historical invoice lifecycle in both portals with an unchanged original snapshot", { skip: !enabled }, async (t) => {
  requireDisposablePaymentsDatabase();
  const pool = getPool();
  try {
    const fixture = await seedCustomerPaymentsFixture(pool);
    const invoice = await seedInvoice(pool, fixture);
    const { companyId, locationId, workorderId, officeId: actorId } = invoice;
    const scope = { companyId, locationId, workorderId, actorId };
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const share = (revisionId) => createCustomerDocumentGrant({
      ...scope, revisionId, expiresAt, idempotencyKey: randomUUID(), requestHash: "d".repeat(64),
    });
    const originalLink = await share(invoice.revisionId);
    const repair = await createRepairGrant({
      ...scope, expiresAt, idempotencyKey: randomUUID(), requestHash: "e".repeat(64),
    });
    const revised = await seedInvoiceRevision(pool, invoice, { predecessor: invoice, total: "700.00" });
    const revisedLink = await share(revised.revisionId);
    await voidCustomerDocument(fixture.office, revised.revisionId, {
      companyId, locationId, idempotencyKey: randomUUID(), reason: "QA terminal invoice status",
    });

    await t.test("superseded standalone link", async () => {
      const historical = await readCustomerPortalDocument(originalLink.rawToken, { idempotencyKey: randomUUID() });
      assert.equal(historical.invoiceStatus, "superseded");
      assert.equal(historical.paymentSummary, undefined);
      assert.equal(historical.document.document.state, "issued");
      assert.equal(historical.document.totals.total, "731.13");
      assert.equal(customerDocumentHtml(historical.document), customerDocumentHtml(invoice.snapshot));
    });
    await t.test("voided standalone link", async () => {
      const historical = await readCustomerPortalDocument(revisedLink.rawToken, { idempotencyKey: randomUUID() });
      assert.equal(historical.invoiceStatus, "voided");
      assert.equal(historical.paymentSummary, undefined);
      assert.equal(historical.document.document.state, "issued");
      assert.equal(customerDocumentHtml(historical.document), customerDocumentHtml(revised.snapshot));
    });
    await t.test("repair-scoped latest Invoice and history", async () => {
      const view = await readCustomerRepairPortal(repair.rawToken);
      assert.equal(view.documents.invoice.invoiceStatus, "voided");
      assert.equal(view.documents.invoice.paymentSummary, undefined);
      assert.equal(view.documents.invoice.document.document.state, "issued");
      assert.equal(view.history.find((entry) => entry.revisionId === invoice.revisionId).invoiceStatus, "superseded");
      assert.equal(view.history.find((entry) => entry.revisionId === revised.revisionId).invoiceStatus, "voided");
    });
  } finally {
    await closePool();
  }
});

test("receipt write authority requires the current shop module, individual permission and standard session", { skip: !enabled }, async (t) => {
  requireDisposablePaymentsDatabase();
  const pool = getPool();
  try {
    const fixture = await seedCustomerPaymentsFixture(pool);
    const invoice = await seedInvoice(pool, fixture);
    const { office, companyId, locationId, adminId } = fixture;
    const { data } = await paymentRequest(invoice.revisionId, office);
    const command = receipt(data, "20.00");
    await t.test("document read permission alone cannot record a receipt", async () => {
      const readOnly = { ...office, permissions: new Set([PERMISSION.CUSTOMER_DOCUMENT_READ]) };
      assert.equal((await paymentRequest(invoice.revisionId, readOnly)).data.canRecord, false);
      await assert.rejects(paymentRequest(invoice.revisionId, readOnly, command), { statusCode: 403 });
    });
    await t.test("kiosk session cannot access the staff ledger", async () => {
      const kiosk = { ...office, sessionMode: "kiosk" };
      await assert.rejects(paymentRequest(invoice.revisionId, kiosk), { statusCode: 403 });
      await assert.rejects(paymentRequest(invoice.revisionId, kiosk, command), { statusCode: 403 });
    });
    await t.test("read-only Workorders location cannot record a receipt", async () => {
      await pool.query(
        `insert into product_module_access_rules(company_id,location_id,module_key,subject_type,role_key,access_mode,updated_by_user_id)
          values ($1,$2,'workorders','role','office','read',$3)`,
        [companyId, locationId, adminId],
      );
      assert.equal((await paymentRequest(invoice.revisionId, office)).data.canRecord, false);
      await assert.rejects(paymentRequest(invoice.revisionId, office, command), { statusCode: 403 });
    });
    assert.equal((await paymentRequest(invoice.revisionId, fixture.admin)).data.version, data.version);
  } finally {
    await closePool();
  }
});
