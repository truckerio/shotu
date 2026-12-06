import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { permissionsForRole } from "../../src/server/auth/permissions.js";
import { closePool, getPool } from "../../src/server/db/pool.js";
import * as service from "../../src/server/modules/customer-repair-portal/customer-repair-portal.service.js";
import { createCustomerDocumentGrant, issueCustomerDocumentRevision, voidCustomerDocumentRevision } from "../../src/server/db/repositories/customer-documents.repo.js";
import { readCustomerPortalDocument } from "../../src/server/modules/customer-documents/customer-documents.service.js";
import { seedCustomerTruckReportFixture } from "./customer-truck-report-fixture.js";
import { handleCustomerDocumentExportApi } from "../../src/server/routes/customer-document-export.routes.js";
import { handleCustomerDocumentsApi } from "../../src/server/routes/customer-documents.routes.js";

const enabled = process.env.RUN_CUSTOMER_TRUCK_REPORT_INTEGRATION === "1";
function assertDisposable() {
  const url = new URL(process.env.DATABASE_URL);
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(url.hostname));
  assert.match(url.pathname, /^\/inspection_maintenance_test_[a-f0-9]{32}$/);
}
function context(fixture) {
  return {
    actor: { id: fixture.officeId, role: "office" },
    companyIds: new Set([fixture.companyId]),
    companyRoles: new Map([[fixture.companyId, "office"]]),
    locationIds: new Set([fixture.locationId]),
    permissions: permissionsForRole("office"),
  };
}
const input = (fixture, includeTruckReport) => ({
  companyId: fixture.companyId,
  locationId: fixture.locationId,
  expiresAt: new Date(Date.now() + 86400000).toISOString(),
  idempotencyKey: randomUUID(),
  includeTruckReport,
});

test("truck report grant is explicit, scoped, paginated, private, revocable, and migration-safe", { skip: !enabled }, async () => {
  assertDisposable();
  const pool = getPool();
  try {
    const fixture = await seedCustomerTruckReportFixture(pool);
    const old = await service.createCustomerRepairLink(context(fixture), fixture.workorderId, input(fixture, false));
    assert.equal(old.grant.includesTruckReport, false);
    await assert.rejects(service.readCustomerTruckReport(old.rawToken), (error) => error.statusCode === 404);

    const link = await service.createCustomerRepairLink(context(fixture), fixture.workorderId, input(fixture, true));
    assert.equal(link.grant.includesTruckReport, true);
    const portal = await service.readCustomerRepairPortal(link.rawToken);
    assert.equal(portal.truckReport.enabled, true);
    const first = await service.readCustomerTruckReport(link.rawToken, { limit: "1" });
    assert.equal(first.history.length, 1);
    assert.equal(first.history[0].invoice.revisionId, fixture.invoiceRevisionId);
    assert.equal(first.history[0].recordedMileage.value, "123456");
    assert.equal(first.currentRepair.status, "Complete");
    assert.ok(!JSON.stringify(first).includes("PRIVATE-"));
    await assert.rejects(
      service.readCustomerTruckReport(link.rawToken, { cursor: Buffer.from(JSON.stringify({ completedAt: new Date().toISOString(), id: "not-a-uuid" })).toString("base64url") }),
      (error) => error.statusCode === 400 && error.code === "CUSTOMER_TRUCK_REPORT_PAGE_INVALID",
    );

    const document = await service.readCustomerTruckReportDocument(link.rawToken, fixture.invoiceRevisionId);
    assert.equal(document.canRespond, false);
    assert.equal(document.document.document.type, "invoice");
    assert.ok(!JSON.stringify(document).includes("PRIVATE-"));
    await assert.rejects(service.readCustomerTruckReportDocument(link.rawToken, randomUUID()), (error) => error.statusCode === 404);

    await pool.query("update operational_workorders set status='odoo_entered' where id=$1", [fixture.workorderId]);
    const entered = await service.readCustomerTruckReport(link.rawToken, { limit: 50 });
    assert.equal(entered.history.find(entry => entry.serviceId === fixture.workorderId)?.invoice?.revisionId, fixture.invoiceRevisionId, "A completed native service remains visible after being entered in Odoo");
    await service.readCustomerTruckReportDocument(link.rawToken, fixture.invoiceRevisionId);
    await pool.query("update operational_workorders set status='closed' where id=$1", [fixture.workorderId]);
    const otherCustomerId = randomUUID();
    await pool.query(
      "insert into customer_directory_customers(id,company_id,name,created_by_user_id,updated_by_user_id) values($1,$2,'Other customer',$3,$3)",
      [otherCustomerId, fixture.companyId, fixture.officeId],
    );
    // A corrected bill-to on a job must not expose the prior customer's immutable invoice.
    await pool.query("update operational_workorders set form_data=jsonb_set(form_data,'{customerAccountId}',to_jsonb($2::text)) where id=$1", [fixture.workorderId, otherCustomerId]);
    const corrected = await service.createCustomerRepairLink(context(fixture), fixture.workorderId, input(fixture, true));
    const correctedReport = await service.readCustomerTruckReport(corrected.rawToken, { limit: 50 });
    assert.equal(correctedReport.history.find(entry => entry.serviceId === fixture.workorderId).invoice, null, "An invoice remains bound to its issued customer after a job customer correction");
    await assert.rejects(service.readCustomerTruckReportDocument(corrected.rawToken, fixture.invoiceRevisionId), error => error.statusCode === 404);
    await pool.query("update operational_workorders set form_data=jsonb_set(form_data,'{customerAccountId}',to_jsonb($2::text)) where id=$1", [fixture.workorderId, fixture.customerAccountId]);
    const excludedId = randomUUID();
    await pool.query(
      `insert into operational_workorders(id,company_id,serial,asset_id,location_id,created_by_user_id,status,concern,work_performed,form_data,closed_at)
       values($1,$2,$3,$4,$5,$6,'closed','Other customer','PRIVATE-OTHER-CUSTOMER',$7::jsonb,now())`,
      [excludedId, fixture.companyId, `WO-OTHER-${randomUUID()}`, fixture.assetId, fixture.locationId, fixture.officeId,
        JSON.stringify({ customerAccountId: otherCustomerId })],
    );
    const otherAssetId = randomUUID();
    const otherLocationId = randomUUID();
    await pool.query("insert into locations(id,company_id,name) values($1,$2,'Other report shop')", [otherLocationId, fixture.companyId]);
    await pool.query(
      "insert into assets(id,company_id,location_id,provider,unit_type,unit_no,name) values($1,$2,$3,'manual','Truck','QA-OTHER-ASSET','Other asset')",
      [otherAssetId, fixture.companyId, fixture.locationId],
    );
    await pool.query(
      `insert into operational_workorders(id,company_id,serial,asset_id,location_id,created_by_user_id,status,concern,work_performed,form_data,closed_at)
       values($1,$2,$3,$4,$5,$6,'closed','Other asset','PRIVATE-OTHER-ASSET',$7::jsonb,now()),
             ($8,$2,$9,$10,$11,$6,'closed','Other location','PRIVATE-OTHER-LOCATION',$7::jsonb,now())`,
      [randomUUID(), fixture.companyId, `WO-ASSET-${randomUUID()}`, otherAssetId, fixture.locationId, fixture.officeId,
        JSON.stringify({ customerAccountId: fixture.customerAccountId }), randomUUID(), `WO-LOCATION-${randomUUID()}`,
        fixture.assetId, otherLocationId],
    );
    const isolated = await service.readCustomerTruckReport(link.rawToken, { limit: 50 });
    assert.ok(!JSON.stringify(isolated).includes("PRIVATE-OTHER-CUSTOMER"));
    assert.ok(!JSON.stringify(isolated).includes("PRIVATE-OTHER-ASSET"));
    assert.ok(!JSON.stringify(isolated).includes("PRIVATE-OTHER-LOCATION"));

    await voidCustomerDocumentRevision({
      companyId: fixture.companyId, locationId: fixture.locationId, revisionId: fixture.invoiceRevisionId,
      actorId: fixture.officeId, reason: "QA invoice correction", idempotencyKey: randomUUID(),
      requestHash: createHash("sha256").update("void truck report invoice").digest("hex"),
    }, { pool });
    const afterVoid = await service.readCustomerTruckReport(link.rawToken, { limit: 50 });
    assert.equal(afterVoid.history.find((entry) => entry.serviceId === fixture.workorderId).invoice, null);
    await assert.rejects(service.readCustomerTruckReportDocument(link.rawToken, fixture.invoiceRevisionId), (error) => error.statusCode === 404);

    await service.revokeCustomerRepairLink(context(fixture), link.grant.id, {
      companyId: fixture.companyId, locationId: fixture.locationId, workorderId: fixture.workorderId,
    });
    await assert.rejects(service.readCustomerTruckReport(link.rawToken), (error) => error.statusCode === 404);
    await assert.rejects(service.readCustomerTruckReportDocument(link.rawToken, fixture.invoiceRevisionId), (error) => error.statusCode === 404);

    const reassigned = await service.createCustomerRepairLink(context(fixture), fixture.workorderId, input(fixture, true));
    await pool.query(
      "update operational_workorders set form_data=jsonb_set(form_data,'{customerAccountId}',to_jsonb($2::text)) where id=$1",
      [fixture.workorderId, otherCustomerId],
    );
    await assert.rejects(service.readCustomerTruckReport(reassigned.rawToken), (error) => error.statusCode === 404);
    await assert.rejects(service.readCustomerTruckReportDocument(reassigned.rawToken, fixture.invoiceRevisionId), (error) => error.statusCode === 404);

    const legacyCount = Number((await pool.query(
      "select count(*) count from customer_repair_access_grants where company_id=$1 and includes_truck_report=false and report_asset_id is null and report_customer_account_id is null",
      [fixture.companyId],
    )).rows[0].count);
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query(await readFile(new URL("../../src/server/db/migrations/224_customer_truck_report_scope.sql", import.meta.url), "utf8"));
      await client.query("commit");
    } finally { client.release(); }
    assert.equal(Number((await pool.query(
      "select count(*) count from customer_repair_access_grants where company_id=$1 and includes_truck_report=false and report_asset_id is null and report_customer_account_id is null",
      [fixture.companyId],
    )).rows[0].count), legacyCount);
  } finally {
    await closePool();
  }
});

test("repair links keep documents, exports, and chat within the issued recipient", { skip: !enabled }, async () => {
  assertDisposable();
  const pool = getPool();
  try {
    const fixture = await seedCustomerTruckReportFixture(pool);
    const correctedCustomerId = randomUUID();
    await pool.query(
      "insert into customer_directory_customers(id,company_id,name,created_by_user_id,updated_by_user_id) values($1,$2,'Corrected customer',$3,$3)",
      [correctedCustomerId, fixture.companyId, fixture.officeId],
    );
    const initial = await service.createCustomerRepairLink(context(fixture), fixture.workorderId, input(fixture, true));
    const legacy = await service.createCustomerRepairLink(context(fixture), fixture.workorderId, input(fixture, false));
    assert.equal((await service.readCustomerRepairPortal(initial.rawToken)).documents.invoice.revisionId, fixture.invoiceRevisionId);
    assert.equal((await service.readCustomerRepairPortal(legacy.rawToken)).documents.invoice.revisionId, fixture.invoiceRevisionId);
    const standalone = await createCustomerDocumentGrant({
      companyId: fixture.companyId, locationId: fixture.locationId, revisionId: fixture.invoiceRevisionId,
      actorId: fixture.officeId, expiresAt: input(fixture, false).expiresAt, idempotencyKey: randomUUID(),
      requestHash: createHash("sha256").update("standalone historical invoice").digest("hex"),
    }, { pool });
    await service.sendStaffRepairChat(context(fixture), fixture.workorderId, {
      companyId: fixture.companyId, locationId: fixture.locationId, body: "Prior recipient message", idempotencyKey: randomUUID(),
    });
    assert.equal((await service.readCustomerRepairChat(initial.rawToken)).messages.length, 1);
    await pool.query("update operational_workorders set form_data=jsonb_set(form_data,'{customerAccountId}',to_jsonb($2::text)) where id=$1", [fixture.workorderId, correctedCustomerId]);
    const corrected = await service.createCustomerRepairLink(context(fixture), fixture.workorderId, input(fixture, true));

    const correctedPortal = await service.readCustomerRepairPortal(corrected.rawToken);
    assert.equal(correctedPortal.documents.invoice, null, "A new recipient cannot see the former recipient's issued invoice");
    assert.equal(correctedPortal.documents.estimate, null, "An unbound legacy estimate cannot enter expanded scope");
    assert.deepEqual(correctedPortal.history, []);
    assert.deepEqual((await service.readCustomerRepairChat(corrected.rawToken)).messages, []);
    await assert.rejects(service.respondToCustomerRepairEstimate(corrected.rawToken, {
      revisionId: fixture.revisionId, response: "accepted", customerName: "Corrected customer", idempotencyKey: randomUUID(),
    }), error => error.statusCode === 409);
    await assert.rejects(service.sendCustomerRepairChat(corrected.rawToken, {
      body: "Customer reply", customerName: "Corrected customer", idempotencyKey: randomUUID(),
    }), error => error.statusCode === 409);
    const url = new URL(`http://localhost/api/customer-repair/export?revisionId=${fixture.invoiceRevisionId}`);
    const exportInvoice = rawToken => handleCustomerDocumentExportApi({
      method: "GET", headers: { "x-customer-repair-grant": rawToken },
    }, {}, url, {}, {
      readRepairPortal: service.readCustomerRepairPortal,
      renderPdf: () => assert.fail("An unauthorized document reached the PDF renderer"),
    });
    await assert.rejects(exportInvoice(corrected.rawToken), error => error.statusCode === 404);
    for (const link of [initial, legacy]) {
      await assert.rejects(service.readCustomerRepairPortal(link.rawToken), error => error.statusCode === 404);
      await assert.rejects(service.readCustomerRepairChat(link.rawToken), error => error.statusCode === 404);
      await assert.rejects(exportInvoice(link.rawToken), error => error.statusCode === 404);
    }
    const originalInvoice = await readCustomerPortalDocument(standalone.rawToken, { idempotencyKey: randomUUID() });
    assert.equal(originalInvoice.document.document.number, fixture.invoiceNumber, "Standalone access remains on the original immutable document");
    assert.equal(Number((await pool.query(
      "select count(*) from customer_repair_revision_grants where repair_grant_id=$1",
      [corrected.grant.id],
    )).rows[0].count), 0);
  } finally {
    await closePool();
  }
});

test("job-only grants created before documents remember their recipient and old unverified grants fail closed", { skip: !enabled }, async () => {
  assertDisposable();
  const pool = getPool();
  try {
    const fixture = await seedCustomerTruckReportFixture(pool);
    const workorderId = randomUUID();
    const nextCustomerId = randomUUID();
    await pool.query(
      "insert into customer_directory_customers(id,company_id,name,created_by_user_id,updated_by_user_id) values($1,$2,'Replacement customer',$3,$3)",
      [nextCustomerId, fixture.companyId, fixture.officeId],
    );
    await pool.query(
      `insert into operational_workorders(id,company_id,serial,asset_id,location_id,created_by_user_id,status,concern,form_data)
       values($1,$2,$3,$4,$5,$6,'accepted','QA pre-document repair',$7::jsonb)`,
      [workorderId, fixture.companyId, `WO-PRE-DOCUMENT-${workorderId}`, fixture.assetId, fixture.locationId, fixture.officeId,
        JSON.stringify({ customerAccountId: fixture.customerAccountId })],
    );
    async function oldLink(anchorWorkorderId) {
      const rawToken = randomBytes(32).toString("base64url");
      await pool.query(
        `insert into customer_repair_access_grants
           (company_id,location_id,workorder_id,token_hash,token_hint,issued_by_user_id,expires_at,idempotency_key,request_hash)
         values($1,$2,$3,$4,$5,$6,$7,$8,$4)`,
        [fixture.companyId, fixture.locationId, anchorWorkorderId, createHash("sha256").update(rawToken).digest("hex"), rawToken.slice(-8),
          fixture.officeId, input(fixture, false).expiresAt, randomUUID()],
      );
      return rawToken;
    }
    const historical = await oldLink(fixture.workorderId);
    const unverifiable = await oldLink(workorderId);
    const created = await service.createCustomerRepairLink(context(fixture), workorderId, input(fixture, false));
    const empty = await service.readCustomerRepairPortal(created.rawToken);
    assert.equal(empty.workorder.id, workorderId);
    assert.deepEqual(empty.documents, { estimate: null, invoice: null });
    assert.equal((await service.readCustomerRepairPortal(historical)).documents.invoice.revisionId, fixture.invoiceRevisionId);
    await assert.rejects(service.readCustomerRepairPortal(unverifiable), error => error.statusCode === 404);
    const legacyHash = createHash("sha256").update(unverifiable).digest("hex");
    const legacyScope = async () => (await pool.query(
      "select recipient_scope_recorded,recipient_customer_account_id from customer_repair_access_grants where token_hash=$1",
      [legacyHash],
    )).rows[0];
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query(await readFile(new URL("../../src/server/db/migrations/225_customer_repair_recipient_scope.sql", import.meta.url), "utf8"));
      await client.query("commit");
    } finally { client.release(); }
    assert.deepEqual(await legacyScope(), { recipient_scope_recorded: false, recipient_customer_account_id: null });
    await assert.rejects(pool.query(
      "update customer_repair_access_grants set recipient_customer_account_id=$2 where id=$1",
      [created.grant.id, nextCustomerId],
    ), error => error.code === "55000");

    const prior = (await pool.query("select * from customer_document_revisions where id=$1", [fixture.revisionId])).rows[0];
    const revision = await issueCustomerDocumentRevision({
      companyId: fixture.companyId, locationId: fixture.locationId, workorderId, documentType: "estimate",
      profileVersionId: prior.profile_version_id, snapshot: prior.snapshot, contentHash: prior.content_hash,
      financialFingerprint: prior.financial_fingerprint,
      recipientSnapshot: { ...prior.recipient_snapshot, customerId: fixture.customerAccountId },
      currency: prior.snapshot.totals.currency, subtotal: prior.snapshot.totals.subtotal,
      discountTotal: prior.snapshot.totals.discountTotal, taxTotal: prior.snapshot.totals.tax,
      totalAmount: prior.snapshot.totals.total, actorId: fixture.officeId, idempotencyKey: randomUUID(),
      requestHash: createHash("sha256").update("new estimate after repair link").digest("hex"),
    }, { pool });
    assert.equal((await service.readCustomerRepairPortal(created.rawToken)).documents.estimate.revisionId, revision.revision.id);
    await assert.rejects(service.readCustomerRepairPortal(unverifiable), error => error.statusCode === 404);
    await pool.query(
      "update operational_workorders set form_data=jsonb_set(form_data,'{customerAccountId}',to_jsonb($2::text)) where id=$1",
      [workorderId, nextCustomerId],
    );
    await assert.rejects(service.readCustomerRepairPortal(created.rawToken), error => error.statusCode === 404);
  } finally {
    await closePool();
  }
});

test("expanded repair capabilities stop exposing a transferred truck and cannot be reissued to its former customer", { skip: !enabled }, async () => {
  assertDisposable();
  const pool = getPool();
  try {
    const fixture = await seedCustomerTruckReportFixture(pool);
    const newOwnerId = randomUUID();
    await pool.query(
      "insert into customer_directory_customers(id,company_id,name,created_by_user_id,updated_by_user_id) values($1,$2,'New owner',$3,$3)",
      [newOwnerId, fixture.companyId, fixture.officeId],
    );
    await pool.query("update assets set customer_account_id=$2 where id=$1", [fixture.assetId, fixture.customerAccountId]);
    const link = await service.createCustomerRepairLink(context(fixture), fixture.workorderId, input(fixture, true));
    assert.equal((await service.readCustomerTruckReport(link.rawToken)).asset.plate, "QA-204");
    await pool.query("update assets set customer_account_id=$2,license_plate='NEW-OWNER' where id=$1", [fixture.assetId, newOwnerId]);
    await assert.rejects(service.readCustomerTruckReport(link.rawToken), error => error.statusCode === 404);
    await assert.rejects(service.readCustomerTruckReportExport(link.rawToken), error => error.statusCode === 404);
    await assert.rejects(service.readCustomerTruckReportDocument(link.rawToken, fixture.invoiceRevisionId), error => error.statusCode === 404);
    await assert.rejects(service.readCustomerRepairPortal(link.rawToken), error => error.statusCode === 404);
    await assert.rejects(service.createCustomerRepairLink(context(fixture), fixture.workorderId, input(fixture, true)),
      error => error.code === "CUSTOMER_TRUCK_REPORT_INELIGIBLE");
  } finally {
    await closePool();
  }
});

for (const scopeChange of ["workorder customer change", "truck ownership transfer"]) {
  test(`linked document access stays inside the repair portal after ${scopeChange}`, { skip: !enabled }, async () => {
    assertDisposable();
    const pool = getPool();
    try {
      const fixture = await seedCustomerTruckReportFixture(pool);
      const replacementId = randomUUID();
      await pool.query(
        "insert into customer_directory_customers(id,company_id,name,created_by_user_id,updated_by_user_id) values($1,$2,'Replacement customer',$3,$3)",
        [replacementId, fixture.companyId, fixture.officeId],
      );
      await pool.query(
        "update workorder_drafts set authorization_classification='required_external_customer' where id=$1",
        [fixture.draftId],
      );
      await pool.query("update assets set customer_account_id=$2 where id=$1", [fixture.assetId, fixture.customerAccountId]);
      const parent = await service.createCustomerRepairLink(context(fixture), fixture.workorderId, input(fixture, true));
      const issueDocumentGrant = () => createCustomerDocumentGrant({
        companyId: fixture.companyId, locationId: fixture.locationId, revisionId: fixture.revisionId,
        actorId: fixture.officeId, expiresAt: input(fixture, false).expiresAt, idempotencyKey: randomUUID(),
        requestHash: createHash("sha256").update("QA document access scope").digest("hex"),
      }, { pool });
      const linked = await issueDocumentGrant();
      const independent = await issueDocumentGrant();
      assert.ok(linked.grant.allowedActions.includes("respond_revision"));
      await pool.query(
        "insert into customer_repair_revision_grants(repair_grant_id,revision_grant_id) values($1,$2)",
        [parent.grant.id, linked.grant.id],
      );
      assert.equal((await service.readCustomerRepairPortal(parent.rawToken)).documents.invoice.revisionId, fixture.invoiceRevisionId);
      if (scopeChange === "workorder customer change") {
        await pool.query(
          "update operational_workorders set form_data=jsonb_set(form_data,'{customerAccountId}',to_jsonb($2::text)) where id=$1",
          [fixture.workorderId, replacementId],
        );
      } else {
        await pool.query("update assets set customer_account_id=$2 where id=$1", [fixture.assetId, replacementId]);
      }
      await assert.rejects(service.readCustomerRepairPortal(parent.rawToken), error => error.statusCode === 404);

      async function request(method, pathname, rawToken, body) {
        const response = {};
        assert.equal(await handleCustomerDocumentsApi(
          { method, headers: { "x-customer-grant": rawToken } }, response, new URL(pathname, "http://localhost"),
          { readBody: async () => body, sendJson: (res, status, value) => Object.assign(res, { status, value }) },
        ), true);
        assert.ok(response.status < 400, `Unexpected error response to ${method} ${pathname}`);
        return response.value;
      }
      let pdfRendered = false;
      const exportDocument = () => handleCustomerDocumentExportApi(
        { method: "GET", headers: { "x-customer-grant": linked.rawToken } },
        { writeHead() {}, end() {} }, new URL("http://localhost/api/customer-portal/export"), {},
        { renderPdf: () => {
          pdfRendered = true;
          return { bytes: Buffer.from("QA test"), fileName: "qa.pdf" };
        } },
      );
      const response = { response: "accepted", customerName: "QA Customer", idempotencyKey: randomUUID() };
      const message = { body: "QA linked document message", customerName: "QA Customer", idempotencyKey: randomUUID() };
      const checks = [
        () => request("GET", "/api/customer-portal/document", linked.rawToken),
        () => request("POST", "/api/customer-portal/responses", linked.rawToken, response),
        () => request("GET", "/api/customer-portal/chat", linked.rawToken),
        () => request("POST", "/api/customer-portal/chat", linked.rawToken, message),
        exportDocument,
      ];
      const outcomes = [];
      for (const check of checks) {
        outcomes.push(await check().then(() => ({ code: "granted" }), error => ({ code: error.code, statusCode: error.statusCode })));
      }
      assert.deepEqual(outcomes, [
        "CUSTOMER_DOCUMENT_GRANT_UNAVAILABLE", "CUSTOMER_DOCUMENT_GRANT_UNAVAILABLE",
        "CUSTOMER_DOCUMENT_CHAT_UNAVAILABLE", "CUSTOMER_DOCUMENT_CHAT_UNAVAILABLE",
        "CUSTOMER_DOCUMENT_GRANT_UNAVAILABLE",
      ].map(code => ({ code, statusCode: 404 })));
      assert.equal(pdfRendered, false);
      const document = await request("GET", "/api/customer-portal/document", independent.rawToken);
      assert.equal(document.document.document.type, "estimate");
      assert.deepEqual(await request("GET", "/api/customer-portal/chat", independent.rawToken), { messages: [] });
      assert.equal((await request("POST", "/api/customer-portal/responses", independent.rawToken, response)).responseType, "accepted");
    } finally {
      await closePool();
    }
  });
}

test("truck report only publishes issued repair text, including when an invoice is missing or voided", { skip: !enabled }, async () => {
  assertDisposable();
  const pool = getPool();
  try {
    const fixture = await seedCustomerTruckReportFixture(pool);
    const noInvoiceId = randomUUID();
    await pool.query("update operational_workorders set concern='PRIVATE-CURRENT-CONCERN',work_performed='PRIVATE-STAFF-EDIT' where id=$1", [fixture.workorderId]);
    await pool.query(
      `insert into operational_workorders(id,company_id,serial,asset_id,location_id,created_by_user_id,status,concern,work_performed,form_data,closed_at)
       values($1,$2,$3,$4,$5,$6,'closed','PRIVATE-NO-INVOICE-CONCERN','PRIVATE-NO-INVOICE-STAFF',$7::jsonb,now())`,
      [noInvoiceId, fixture.companyId, `WO-PRIVATE-${noInvoiceId}`, fixture.assetId, fixture.locationId, fixture.officeId,
        JSON.stringify({ customerAccountId: fixture.customerAccountId })],
    );
    const link = await service.createCustomerRepairLink(context(fixture), fixture.workorderId, input(fixture, true));
    const first = await service.readCustomerTruckReport(link.rawToken);
    assert.equal(first.history.find(entry => entry.serviceId === fixture.workorderId).description, "Replaced customer fuel filters");
    assert.equal(first.history.find(entry => entry.serviceId === noInvoiceId).description, "Completed service");
    assert.ok(!JSON.stringify(first).includes("PRIVATE-"));
    await voidCustomerDocumentRevision({
      companyId: fixture.companyId, locationId: fixture.locationId, revisionId: fixture.invoiceRevisionId,
      actorId: fixture.officeId, reason: "QA invoice correction", idempotencyKey: randomUUID(),
      requestHash: createHash("sha256").update("void private history invoice").digest("hex"),
    }, { pool });
    const exported = await service.readCustomerTruckReportExport(link.rawToken);
    assert.equal(exported.history.find(entry => entry.serviceId === fixture.workorderId).description, "Completed service");
    assert.ok(!JSON.stringify(exported).includes("PRIVATE-"));
  } finally {
    await closePool();
  }
});

test("truck report walks sub-millisecond and tied completion times exactly once", { skip: !enabled }, async () => {
  assertDisposable();
  const pool = getPool();
  try {
    const fixture = await seedCustomerTruckReportFixture(pool);
    const [higherTieId, lowerTieId, earliestId] = Array.from({ length: 3 }, randomUUID).sort().reverse();
    for (const [id, completedAt] of [
      [higherTieId, "2001-01-01T00:00:00.123999Z"],
      [lowerTieId, "2001-01-01T00:00:00.123999Z"],
      [earliestId, "2001-01-01T00:00:00.123001Z"],
    ]) {
      await pool.query(
        `insert into operational_workorders(id,company_id,serial,asset_id,location_id,created_by_user_id,status,concern,form_data,closed_at)
         values($1,$2,$3,$4,$5,$6,'closed','QA precise completion',$7::jsonb,$8)`,
        [id, fixture.companyId, `WO-CURSOR-${id}`, fixture.assetId, fixture.locationId, fixture.officeId,
          JSON.stringify({ customerAccountId: fixture.customerAccountId }), completedAt],
      );
    }
    const link = await service.createCustomerRepairLink(context(fixture), fixture.workorderId, input(fixture, true));
    let cursor;
    for (const serviceId of [fixture.workorderId, higherTieId, lowerTieId, earliestId]) {
      const page = await service.readCustomerTruckReport(link.rawToken, { limit: 1, cursor });
      assert.deepEqual(page.history.map(entry => entry.serviceId), [serviceId]);
      assert.equal(page.coverage.hasMore, serviceId !== earliestId);
      cursor = page.coverage.nextCursor;
    }
    assert.equal(cursor, null);
  } finally {
    await closePool();
  }
});
