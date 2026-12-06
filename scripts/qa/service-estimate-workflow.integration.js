import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { permissionsForRole } from "../../src/server/auth/permissions.js";
import { closePool, getPool } from "../../src/server/db/pool.js";
import { postLocalInventoryReceipt } from "../../src/server/db/repositories/local-inventory.repo.js";
import { closeOperationalWorkorder, markOperationalWorkorderDone, updateMechanicUsedParts } from "../../src/server/db/repositories/operational-workorders.repo.js";
import { voidCustomerDocumentRevision } from "../../src/server/db/repositories/customer-documents.repo.js";
import { saveLocationTaxSetup } from "../../src/server/db/repositories/location-tax.repo.js";
import { reconcileInvoiceAuthorization } from "../../src/server/modules/customer-documents/invoice-authorization.js";
import {
  activateApprovedCustomerEstimate,
  createCustomerDocumentGrant,
  issueCustomerDocument,
  previewCustomerDocument,
  publishCustomerDocumentProfile,
  readCustomerPortalDocument,
  readStaffCurrentEstimateByDraft,
  respondToCustomerDocument,
  voidCustomerDocument,
} from "../../src/server/modules/customer-documents/customer-documents.service.js";
import {
  createInventoryPosition,
  moveInventoryPosition,
  readPartPositions,
} from "../../src/server/modules/inventory/inventory-positions.service.js";
import { getPurchasing } from "../../src/server/modules/inventory/inventory-purchasing.service.js";
import { createInventoryTaxProfile } from "../../src/server/modules/inventory/inventory-tax-profiles.service.js";
import { locationTaxAddressHash } from "../../src/server/modules/location-tax/opentaxrate-provider.js";
import {
  createUserWorkorderDraft,
  getUserWorkorderDraft,
  submitUserWorkorderDraft,
} from "../../src/server/modules/workorders/workorder-drafts.service.js";
import { seedInspectionMaintenanceBase } from "./inspection-maintenance-fixture.js";
import * as repairPortal from "../../src/server/modules/customer-repair-portal/customer-repair-portal.service.js";

const enabled = process.env.RUN_CUSTOMER_REPAIR_INTEGRATION === "1";

if (enabled) {
  const database = new URL(process.env.DATABASE_URL);
  assert.match(database.protocol, /^postgres(?:ql)?:$/);
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(database.hostname));
  assert.match(database.pathname, /^\/inspection_maintenance_test_[a-f0-9]{32}$/);
  assert.equal(process.env.RUN_INSPECTION_MAINTENANCE_INTEGRATION, "1");
}

after(async () => {
  if (enabled) await closePool();
});

for (const authorizationClassification of ["approval_not_required", "required_external_customer"]) {
  test(`tax-profile replacement blocks Invoice until an updated Estimate for quoted hourly rows (${authorizationClassification})`, { skip: !enabled }, async () => {
    const scenario = await seedScenario();
    const { pool, companyId, locationId, officeId, office, scope, assetId, mechanicId, customerAccountId } = scenario;
    const services = [
      { id: randomUUID(), partNo: "PTR001", qty: "1.5", rate: 100 },
      { id: randomUUID(), partNo: "PTR005", qty: "2", rate: 80 },
    ];
    for (const service of services) {
      await pool.query(`insert into parts_catalog(id,company_id,normalized_part_number,part_number,description,uom_code,tracking_mode,tax_category_code)
        values($1,$2,$3,$3,'Hourly catalog labor','hr','no_stock','ordinary_repair_labor')`, [service.id, companyId, service.partNo]);
      await pool.query(`insert into inventory_part_selling_policy_versions
        (company_id,location_id,catalog_part_id,version,method,value,currency,reason,created_by,idempotency_key,request_hash)
        values($1,$2,$3,1,'fixed',$4,'USD','Hourly row regression',$5,$6,$7)`,
      [companyId, locationId, service.id, service.rate, officeId, randomUUID(), "e".repeat(64)]);
    }
    const serviceRow = (service) => ({ catalogPartId: service.id, partNo: service.partNo, qty: service.qty,
      uomCode: "hr", trackingMode: "no_stock", repairOrder: `Perform ${service.partNo}` });
    const draft = await createUserWorkorderDraft(office, {
      type: "workorder", locationId, authorizationClassification,
      payload: { ...scope, assetId, concern: "Hourly services and brake repair", mechanicUserIds: [mechanicId],
        formData: { unitNo: "QA-MAINT-1", unitType: "Truck", customerCompanyName: "Service Estimate Fleet", customerAccountId,
          laborHours: "", parts: [serviceRow(services[0]), {
            catalogPartId: scenario.catalogPartId, partNo: scenario.partNumber, qty: "2", uomCode: "ea",
            trackingMode: "quantity", repairOrder: "Replace brake hoses",
          }, serviceRow(services[1])] },
        pricing: { mode: "quotation", parts: [0, 1, 2].map((partIndex) => ({ partIndex, selection: "selling_price" })) } },
    });
    const source = { kind: "draft", id: draft.id, expectedVersion: draft.version };
    const { projection } = await previewCustomerDocument(office, { ...scope, source });
    assert.equal(projection.totals.total, "390.00");
    assert.deepEqual(projection.lines.map((line) => [line.type, line.quantity, line.unit]),
      [["labor", "1.5", "hr"], ["part", "2", "ea"], ["labor", "2", "hr"]]);
    await assertNoOperationalEffects(scenario);
    const { revision } = await issueCustomerDocument(office, {
      ...scope, source, draftId: draft.id, documentType: "estimate",
      expectedFinancialFingerprint: projection.financialFingerprint,
      recipient: { channel: "link", customerId: customerAccountId }, idempotencyKey: randomUUID(),
    });
    if (authorizationClassification === "required_external_customer") {
      const grant = await createCustomerDocumentGrant(office, {
        ...scope, revisionId: revision.id, expiresAt: new Date(Date.now() + 86_400_000).toISOString(), idempotencyKey: randomUUID(),
      });
      await respondToCustomerDocument(grant.rawToken, { response: "accepted", customerName: "QA Fleet Manager", idempotencyKey: randomUUID() });
    }
    await assertNoOperationalEffects(scenario);
    await receiveStock(scenario);
    const workorderId = authorizationClassification === "required_external_customer"
      ? (await activateApprovedCustomerEstimate(office, revision.id, { ...scope, expectedDraftVersion: draft.version, idempotencyKey: randomUUID() })).workorderId
      : (await submitUserWorkorderDraft(office, draft.id, quoteSubmission(draft, { projection }))).workorder.id;
    await assertReserved(scenario, workorderId);
    await completeWork(scenario, workorderId);
    await closeOperationalWorkorder(workorderId, officeId, "Reviewed hourly rows and physical installation");
    const current = (await pool.query("select progress_version from operational_workorders where id=$1", [workorderId])).rows[0];
    const workorderSource = { kind: "workorder", id: workorderId, expectedVersion: Number(current.progress_version) };
    assert.equal((await pool.query(
      `select count(*)::int n from workorder_part_price_snapshots
        where company_id=$1 and workorder_id=$2 and catalog_part_id=any($3::uuid[])`,
      [companyId, workorderId, services.map((service) => service.id)],
    )).rows[0].n, 0, "Quoted catalog labor must not need internal Workorder price snapshots");
    const immutableBefore = (await pool.query(
      "select snapshot,content_hash from customer_document_revisions where id=$1", [revision.id],
    )).rows[0];
    const changedTax = await publishChangedTaxProfile(scenario);
    assert.notEqual(changedTax.taxProfileVersionId, revision.snapshot.taxProfileVersionId);
    await assert.rejects(previewCustomerDocument(office, {
      ...scope, source: workorderSource, documentType: "invoice",
    }), { code: "CUSTOMER_DOCUMENT_INVOICE_NOT_READY", statusCode: 409 });
    const updatedPreview = await previewCustomerDocument(office, {
      ...scope, source: workorderSource, documentType: "estimate",
    });
    assert.equal(updatedPreview.projection.taxProfileVersionId, changedTax.taxProfileVersionId);
    assert.equal(updatedPreview.projection.totals.tax, "34.61");
    assert.equal(updatedPreview.projection.totals.total, "424.61");
    assert.ok(updatedPreview.projection.lines.every((line) => line.taxTreatment === "exclusive"));
    assert.ok(updatedPreview.projection.lines.every((line) => line.taxComponents[0]?.rate === "8.875"));
    const updated = await issueCustomerDocument(office, {
      ...scope, source: workorderSource, documentType: "estimate", workorderId, draftId: draft.id,
      documentId: revision.documentId, predecessorRevisionId: revision.id,
      expectedFinancialFingerprint: updatedPreview.projection.financialFingerprint,
      recipient: { channel: "link", customerId: customerAccountId }, idempotencyKey: randomUUID(),
    });
    if (authorizationClassification === "required_external_customer") {
      const grant = await createCustomerDocumentGrant(office, {
        ...scope, revisionId: updated.revision.id,
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(), idempotencyKey: randomUUID(),
      });
      await respondToCustomerDocument(grant.rawToken, {
        response: "accepted", customerName: "QA Fleet Manager", idempotencyKey: randomUUID(),
      });
    }
    const invoice = await assertIssuedInvoice(scenario,
      workorderSource,
      authorizationClassification === "required_external_customer" ? updated.revision.id : null, "424.61");
    assert.deepEqual(invoice.lines.map((line) => [line.type, line.quantity, line.unit]),
      projection.lines.map((line) => [line.type, line.quantity, line.unit]));
    assert.deepEqual(invoice.totals, updated.revision.snapshot.totals);
    assert.deepEqual((await pool.query(
      "select snapshot,content_hash from customer_document_revisions where id=$1", [revision.id],
    )).rows[0], immutableBefore);
    for (const table of ["inventory_items", "workorder_aggregate_part_usages", "workorder_serialized_part_usages", "inventory_stock_movements"]) {
      assert.equal((await pool.query(`select count(*)::int n from ${table} where company_id=$1 and catalog_part_id=any($2::uuid[])`,
        [companyId, services.map((service) => service.id)])).rows[0].n, 0, `${table} must never contain hourly service stock`);
    }
    assert.deepEqual((await pool.query("select quantity_on_hand,quantity_reserved from inventory_items where company_id=$1 and catalog_part_id=$2",
      [companyId, scenario.catalogPartId])).rows, [{ quantity_on_hand: "1.000", quantity_reserved: "0.000" }]);
  });
}

function companyContext({ companyId, locationId }, actorId, role) {
  return {
    actor: { id: actorId, role },
    companyIds: new Set([companyId]),
    companyRoles: new Map([[companyId, role]]),
    locationIds: new Set([locationId]),
    permissions: permissionsForRole(role),
  };
}

async function seedScenario({ selectedCustomer = true } = {}) {
  const pool = getPool();
  const fixture = await seedInspectionMaintenanceBase(pool);
  const { companyId, locationId, officeId, otherOfficeId } = fixture;
  const scope = { companyId, locationId };
  const office = companyContext(fixture, officeId, "office");
  const admin = companyContext(fixture, otherOfficeId, "admin");
  await pool.query(
    "update user_company_memberships set company_id=$2,role='admin' where user_id=$1",
    [otherOfficeId, companyId],
  );
  const tax = await createInventoryTaxProfile({
    companyId,
    name: "Service estimate tax",
    currency: "USD",
    jurisdiction: "Disposable QA fixture",
    components: [{ name: "Sales tax", rate: "0", compound: false }],
    reason: "Service estimate integration fixture",
    idempotencyKey: randomUUID(),
  }, admin);
  const customerProfile = await publishCustomerDocumentProfile(admin, {
    ...scope,
    expectedVersion: 0,
    shopIdentity: { legalName: "Service Estimate Shop" },
    documentTerms: { estimate: "Estimate for brake repair.", invoice: "Brake repair invoice." },
    authorizationText: "I authorize the quoted repairs.",
    discountPolicy: { maxOfficePercentage: "10", reasonRequired: true },
    lineTaxPolicy: {
      labor: "exempt", part: "exempt", shop_supply: "exempt", fee: "exempt",
      core_charge: "exempt", credit: "exempt",
    },
    defaultCurrency: "USD",
    taxProfileVersionId: tax.profile.current.id,
    idempotencyKey: randomUUID(),
  });
  const catalogPartId = randomUUID();
  const productId = randomUUID();
  const partNumber = "BRAKE-1";
  const customerAccountId = selectedCustomer ? randomUUID() : undefined;
  if (customerAccountId) {
    await pool.query(
      `insert into customer_directory_customers(id,company_id,name,created_by_user_id,updated_by_user_id)
       values($1,$2,'Service Estimate Fleet',$3,$3)`,
      [customerAccountId, companyId, officeId],
    );
  }
  await pool.query(
    `insert into parts_catalog(id,company_id,normalized_part_number,part_number,description,uom_code,tracking_mode,tax_category_code)
     values($1,$2,'BRAKE1',$3,'Brake hose','ea','quantity','replacement_part')`,
    [catalogPartId, companyId, partNumber],
  );
  await pool.query(
    `insert into inventory_part_selling_policy_versions
       (company_id,location_id,catalog_part_id,version,method,value,currency,reason,created_by,idempotency_key,request_hash)
     values($1,$2,$3,1,'fixed',40,'USD','Estimate fixture fixed rate',$4,$5,$6)`,
    [companyId, locationId, catalogPartId, officeId, randomUUID(), "a".repeat(64)],
  );
  await pool.query(
    `insert into local_labor_products(id,company_id,name,normalized_name,code,normalized_code,uom_code,tax_category_code,created_by_user_id)
      values($1,$2,'Brake labor','brake labor','BRAKE','brake','hr','ordinary_repair_labor',$3)`,
    [productId, companyId, officeId],
  );
  await pool.query(
    `insert into labor_rate_versions
       (company_id,location_id,labor_product_id,price_kind,version,amount,currency,reason,created_by,idempotency_key,request_hash)
      values($1,$2,$3,'selling_price',1,100,'USD','Estimate fixture labor rate',$4,$5,$6)`,
    [companyId, locationId, productId, officeId, randomUUID(), "b".repeat(64)],
  );
  return { ...fixture, scope, office, admin, pool, catalogPartId, partNumber, productId, customerAccountId,
    customerProfile: customerProfile.profileVersion };
}

async function publishChangedTaxProfile(scenario) {
  const address = "11 Broadway, New York, NY 10004";
  await scenario.pool.query(
    `insert into location_tax_setups(location_id,company_id,customer_billing,company_fallback_allowed,version,tax_mode,
       default_transaction_context)
     values($1,$2,true,true,1,'manual','ordinary_retail_repair')
     on conflict(location_id) do update set default_transaction_context='ordinary_retail_repair'`,
    [scenario.locationId, scenario.companyId],
  );
  const current = (await scenario.pool.query(
    "select version from location_tax_setups where location_id=$1", [scenario.locationId],
  )).rows[0];
  const saved = await saveLocationTaxSetup(scenario.locationId, scenario.companyId, {
    expectedVersion: Number(current.version), customerBilling: true, mode: "automatic", address,
    defaultTransactionContext: "ordinary_retail_repair", idempotencyKey: randomUUID(),
  }, scenario.officeId, { providerResult: {
    provider: "opentaxrate", state: "NY", rate: "8.875", addressHash: locationTaxAddressHash(address),
    components: [{ name: "NY sales tax", rate: "8.875", compound: false }],
    evidence: { effectiveDate: new Date().toISOString().slice(0, 10) },
  } });
  assert.equal(saved.provider, "opentaxrate");
  assert.equal(saved.automaticEvidence.state, "NY");
  assert.equal(saved.automaticEvidence.rate, "8.875");
  assert.deepEqual(saved.automaticEvidence.components, [{ name: "NY sales tax", rate: "8.875", compound: false }]);
  return saved;
}

async function startDraft(scenario, authorizationClassification, customerDocumentAdjustments, { typedUnit = false } = {}) {
  const { scope, office, assetId, mechanicId, catalogPartId, partNumber, productId, customerAccountId } = scenario;
  return createUserWorkorderDraft(office, {
    type: "workorder",
    locationId: scope.locationId,
    authorizationClassification,
    payload: {
      ...scope,
      ...(typedUnit ? {} : { assetId }),
      concern: "Replace worn brake hoses",
      mechanicUserIds: [mechanicId],
      formData: {
        customerCompanyName: "Service Estimate Fleet",
        customerAccountId,
        ...(customerDocumentAdjustments ? { customerDocumentAdjustments } : {}),
        unitNo: "QA-MAINT-1",
        ...(typedUnit ? { unitType: "Truck", vinNo: "QA-TYPED-VIN-1", licenseNo: "QA-TYPED-PLATE-1", model: "Cascadia" } : {}),
        laborHours: "1",
        laborProduct: { productId, code: "BRAKE", name: "Brake labor", uomCode: "hr" },
        parts: [{
          catalogPartId, partNo: partNumber, qty: "2", uomCode: "ea",
          trackingMode: "quantity", repairOrder: "Replace brake hoses",
        }],
      },
      pricing: {
        mode: "quotation",
        parts: [{ partIndex: 0, selection: "selling_price" }],
        labor: { selection: "selling_price" },
      },
    },
  });
}

async function previewDraft(scenario, draft) {
  const { office, scope } = scenario;
  const source = { kind: "draft", id: draft.id, expectedVersion: draft.version };
  const { projection } = await previewCustomerDocument(office, { ...scope, source });
  assert.equal(projection.totals.total, "180.00");
  assert.deepEqual(projection.lines.map((line) => ({
    type: line.type, quantity: Number(line.quantity), unitPrice: Number(line.unitPrice),
  })).sort((a, b) => a.type.localeCompare(b.type)), [
    { type: "labor", quantity: 1, unitPrice: 100 },
    { type: "part", quantity: 2, unitPrice: 40 },
  ]);
  return { projection, source };
}

function quoteSubmission(draft, preview) {
  return {
    version: draft.version,
    pricing: {
      ...draft.payload.pricing,
      expectedFingerprint: preview.projection.sourceEvidence.pricingFingerprint,
    },
  };
}

async function assertNoOperationalEffects({ pool, companyId }) {
  const { rows: [counts] } = await pool.query(
    `select
      (select count(*)::int from operational_workorders where company_id=$1) as workorders,
      (select count(*)::int from workorder_part_requests request
         join operational_workorders workorder on workorder.id=request.workorder_id
        where workorder.company_id=$1) as requests,
      (select count(*)::int from workorder_aggregate_part_usages where company_id=$1) as usages,
      (select count(*)::int from inventory_stock_movements where company_id=$1) as movements,
      (select count(*)::int from inventory_items where company_id=$1) as inventory`,
    [companyId],
  );
  assert.deepEqual(counts, { workorders: 0, requests: 0, usages: 0, movements: 0, inventory: 0 });
}

async function acceptEstimate(scenario, draft, { source, projection }) {
  const { office, scope } = scenario;
  const issueInput = {
    ...scope,
    source,
    draftId: draft.id,
    documentType: "estimate",
    expectedFinancialFingerprint: projection.financialFingerprint,
    recipient: { channel: "link", company: "Service Estimate Fleet" },
    idempotencyKey: randomUUID(),
  };
  await assert.rejects(issueCustomerDocument(office, {
    ...issueInput,
    expectedFinancialFingerprint: "e".repeat(64),
  }), { code: "CUSTOMER_DOCUMENT_SOURCE_CHANGED" });
  const issued = await issueCustomerDocument(office, issueInput);
  assert.equal(issued.revision.snapshot.totals.total, "180.00");
  await assert.rejects(
    activateApprovedCustomerEstimate(office, issued.revision.id, {
      ...scope, expectedDraftVersion: draft.version, idempotencyKey: randomUUID(),
    }),
    (error) => error.statusCode === 409,
  );
  const grant = await createCustomerDocumentGrant(office, {
    ...scope,
    revisionId: issued.revision.id,
    expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    idempotencyKey: randomUUID(),
  });
  const response = await respondToCustomerDocument(grant.rawToken, {
    response: "accepted", customerName: "Fleet Manager", idempotencyKey: randomUUID(),
  });
  assert.equal(response.responseType, "accepted");
  await assertNoOperationalEffects(scenario);
  return issued.revision.id;
}

async function receiveStock({ pool, scope, office, officeId, catalogPartId, partNumber }) {
  const runId = randomUUID();
  const receiptId = randomUUID();
  const requestHash = createHash("sha256").update(receiptId).digest("hex");
  const draft = {
    invoiceNumber: { value: "STOCK-1" },
    vendorName: { value: "Brake Parts Supplier" },
    currency: { value: "USD" },
    lines: [{ partNumber: { value: partNumber }, quantity: { value: 3 }, unitPrice: { value: 10 } }],
  };
  await pool.query(
    `insert into invoice_extraction_runs
      (id,company_id,location_id,created_by,reviewed_by,document_hash,file_name,mime_type,
       byte_size,idempotency_key,status,provider,model,prompt_version,reviewed_draft,reviewed_at)
     values($1,$2,$3,$4,$4,$5,'stock.pdf','application/pdf',1,$6,'reviewed','qa','qa','qa-v1',$7,now())`,
    [runId, scope.companyId, scope.locationId, officeId, requestHash, randomUUID(), JSON.stringify(draft)],
  );
  const received = await postLocalInventoryReceipt({
    receiptId,
    runId,
    actorId: officeId,
    companyIds: [scope.companyId],
    locationIds: [scope.locationId],
    idempotencyKey: randomUUID(),
    requestHash,
    reviewedRunVersion: 1,
    physicalConfirmation: "all_received_undamaged",
    confirmationHash: requestHash,
    labelBatchId: null,
    postingRoute: "no_purchase_order",
    noPurchaseOrderReason: "Estimate workflow fixture stock",
    lines: [{
      id: randomUUID(),
      lineIndex: 0,
      catalogPartId,
      normalizedPartNumber: "BRAKE1",
      partNumber,
      description: "Brake hose",
      quantity: 3,
      acceptedQuantity: 3,
      uomCode: "ea",
      trackingMode: "quantity",
      currency: "USD",
      unitCost: 10,
      lineTotal: 30,
      costSource: "invoice_line",
      serializedUnits: [],
    }],
  });
  assert.equal(received.kind, "posted");
  const { position } = await createInventoryPosition(scope.locationId, {
    code: "BRAKE-BIN",
    name: "Brake parts",
    kind: "bin",
    usage: "storage",
    canStore: true,
    isPickable: true,
    idempotencyKey: randomUUID(),
  }, office);
  const stock = await readPartPositions(catalogPartId, scope.locationId, office);
  const receiving = stock.positions.find((row) => row.usage === "receiving");
  assert.equal(receiving.available, 3);
  await moveInventoryPosition(catalogPartId, scope.locationId, {
    fromPositionId: receiving.id,
    toPositionId: position.id,
    quantity: 3,
    expectedSourceVersion: Number(receiving.version),
    idempotencyKey: randomUUID(),
    reason: "Put away received brake hoses",
  }, office);
}

async function assertReserved({ pool, companyId, catalogPartId }, workorderId) {
  const usages = await pool.query(
    `select catalog_part_id, quantity, status from workorder_aggregate_part_usages
     where company_id=$1 and workorder_id=$2`,
    [companyId, workorderId],
  );
  assert.deepEqual(usages.rows, [{ catalog_part_id: catalogPartId, quantity: "2.000", status: "reserved" }]);
  const balances = await pool.query(
    "select quantity_on_hand, quantity_reserved from inventory_items where company_id=$1 and catalog_part_id=$2",
    [companyId, catalogPartId],
  );
  assert.deepEqual(balances.rows, [{ quantity_on_hand: "3.000", quantity_reserved: "2.000" }]);
  const requests = await pool.query("select id from workorder_part_requests where workorder_id=$1", [workorderId]);
  assert.deepEqual(requests.rows, []);
}

async function completeWork(scenario, workorderId) {
  const { pool, office, scope, mechanicId } = scenario;
  const before = (await pool.query("select progress_version from operational_workorders where id=$1", [workorderId])).rows[0];
  const prematureSource = { kind: "workorder", id: workorderId, expectedVersion: Number(before.progress_version) };
  await assert.rejects(
    previewCustomerDocument(office, { ...scope, documentType: "invoice", source: prematureSource }),
    (error) => error.code === "CUSTOMER_DOCUMENT_INVOICE_NOT_READY",
  );
  await markOperationalWorkorderDone(workorderId, mechanicId, {
    diagnosis: "Brake hoses worn",
    workPerformed: "Replaced and tested two brake hoses",
    confirmPartsInstalled: true,
  });
  const completed = (await pool.query(
    "select progress_version, status from operational_workorders where id=$1",
    [workorderId],
  )).rows[0];
  assert.equal(completed.status, "mechanic_done");
  return { kind: "workorder", id: workorderId, expectedVersion: Number(completed.progress_version) };
}

async function assertIssuedInvoice(
  { scope, office }, source, expectedAcceptedEstimateRevisionId, expectedTotal = "180.00", customerId = null,
) {
  const invoiceInput = { ...scope, documentType: "invoice", source };
  const invoicePreview = await previewCustomerDocument(office, invoiceInput);
  assert.equal(invoicePreview.projection.totals.total, expectedTotal);
  assert.equal(invoicePreview.reconciliation.invoiceEligible, true);
  const invoice = await issueCustomerDocument(office, {
    ...invoiceInput,
    workorderId: source.id,
    expectedFinancialFingerprint: invoicePreview.projection.financialFingerprint,
    expectedReconciliationHash: invoicePreview.reconciliation.reconciliationHash,
    recipient: { channel: "link", company: "Service Estimate Fleet", ...(customerId ? { customerId } : {}) },
    idempotencyKey: randomUUID(),
  });
  assert.equal(invoice.revision.snapshot.totals.total, expectedTotal);
  assert.equal(invoice.revision.approvedEstimateRevisionId, expectedAcceptedEstimateRevisionId);
  assert.equal(invoice.revision.invoiceReadiness.authorizationBasis,
    expectedAcceptedEstimateRevisionId ? "accepted_estimate" : "approval_not_required");
  return invoice.revision.snapshot;
}

test("required approval quotes before inventory, reserves on activation, and invoices completed work", { skip: !enabled }, async () => {
  const scenario = await seedScenario();
  const { office, scope } = scenario;
  const draft = await startDraft(scenario, "required_external_customer");
  const preview = await previewDraft(scenario, draft);
  const otherTenant = companyContext({
    companyId: scenario.otherCompanyId, locationId: randomUUID(),
  }, scenario.otherOfficeId, "office");
  await assert.rejects(previewCustomerDocument(otherTenant, { ...scope, source: preview.source }),
    (error) => error.statusCode === 403 || error.statusCode === 404);
  await assertNoOperationalEffects(scenario);
  const revisionId = await acceptEstimate(scenario, draft, preview);
  await receiveStock(scenario);
  const { pool, companyId, locationId, catalogPartId, productId, officeId } = scenario;
  const priceChange = await pool.query(
    `insert into inventory_part_selling_policy_versions
       (company_id,location_id,catalog_part_id,version,method,value,currency,reason,created_by,
        idempotency_key,request_hash,previous_version_id)
     select company_id,location_id,catalog_part_id,2,'fixed',75,'USD','Raise current catalog price',$4,$5,$6,id
       from inventory_part_selling_policy_versions
      where company_id=$1 and location_id=$2 and catalog_part_id=$3 and version=1`,
    [companyId, locationId, catalogPartId, officeId, randomUUID(), "c".repeat(64)],
  );
  assert.equal(priceChange.rowCount, 1);
  const rateChange = await pool.query(
    `insert into labor_rate_versions
       (company_id,location_id,labor_product_id,price_kind,version,amount,currency,reason,created_by,
        idempotency_key,request_hash,previous_version_id)
     select company_id,location_id,labor_product_id,price_kind,2,125,'USD','Raise current labor rate',$4,$5,$6,id
       from labor_rate_versions
      where company_id=$1 and location_id=$2 and labor_product_id=$3 and version=1`,
    [companyId, locationId, productId, officeId, randomUUID(), "d".repeat(64)],
  );
  assert.equal(rateChange.rowCount, 1);
  const activation = {
    ...scope, expectedDraftVersion: draft.version, idempotencyKey: randomUUID(),
  };
  const { workorderId } = await activateApprovedCustomerEstimate(office, revisionId, activation);
  assert.ok(workorderId);
  const replay = await activateApprovedCustomerEstimate(office, revisionId, activation);
  assert.equal(replay.workorderId, workorderId);
  const freshKey = await activateApprovedCustomerEstimate(office, revisionId, {
    ...activation, idempotencyKey: randomUUID(),
  });
  assert.equal(freshKey.workorderId, workorderId);
  const otherActor = companyContext(scenario, scenario.otherOfficeId, "admin");
  await assert.rejects(activateApprovedCustomerEstimate(otherActor, revisionId, {
    ...activation, idempotencyKey: randomUUID(),
  }), (error) => error.statusCode === 403 || error.statusCode === 404);
  await assertReserved(scenario, workorderId);
  const source = await completeWork(scenario, workorderId);
  await assertIssuedInvoice(scenario, source, revisionId);
});

test("approval-not-required creates an informational Estimate and invoices completed work without an acceptance", { skip: !enabled }, async () => {
  const scenario = await seedScenario({ selectedCustomer: false });
  const { office, scope } = scenario;
  const draft = await startDraft(scenario, "approval_not_required");
  const preview = await previewDraft(scenario, draft);
  const issued = await issueCustomerDocument(office, {
    ...scope,
    source: preview.source,
    draftId: draft.id,
    documentType: "estimate",
    expectedFinancialFingerprint: preview.projection.financialFingerprint,
    recipient: { channel: "link", name: "Service Estimate Fleet", company: "Service Estimate Fleet" },
    idempotencyKey: randomUUID(),
  });
  const grant = await createCustomerDocumentGrant(office, {
    ...scope,
    revisionId: issued.revision.id,
    expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    idempotencyKey: randomUUID(),
  });
  const portal = await readCustomerPortalDocument(grant.rawToken, { idempotencyKey: randomUUID() });
  assert.equal(portal.document.response.status, "not_applicable");
  assert.equal(portal.grant.responseEligible, false);
  await assert.rejects(respondToCustomerDocument(grant.rawToken, {
    response: "accepted", customerName: "Fleet Manager", idempotencyKey: randomUUID(),
  }), (error) => error.statusCode === 403 || error.statusCode === 404 || error.statusCode === 409);
  await assertNoOperationalEffects(scenario);
  await receiveStock(scenario);
  const { workorder } = await submitUserWorkorderDraft(office, draft.id, quoteSubmission(draft, preview));
  const workorderId = workorder.id;
  const estimate = await readStaffCurrentEstimateByDraft(office, draft.id, scope);
  assert.equal(estimate.id, issued.revision.id);
  assert.equal(estimate.snapshot.totals.total, "180.00");
  assert.equal(estimate.workorderId, workorderId);
  const linkedPortal = await readCustomerPortalDocument(grant.rawToken, { idempotencyKey: randomUUID() });
  assert.equal(linkedPortal.document.totals.total, "180.00");
  assert.equal(linkedPortal.document.response.status, "not_applicable");
  const { rows: [binding] } = await scenario.pool.query(
    `select metadata from customer_document_events
      where company_id=$1 and revision_id=$2 and event_type='workorder_bound'`,
    [scope.companyId, estimate.id],
  );
  assert.equal(binding?.metadata.workorderId, workorderId);
  assert.equal(binding.metadata.approvalRequired, false);
  const replay = await submitUserWorkorderDraft(office, draft.id, quoteSubmission(draft, preview));
  assert.equal(replay.workorder.id, workorderId);
  await assertReserved(scenario, workorderId);
  const source = await completeWork(scenario, workorderId);
  await assertIssuedInvoice(scenario, source, null);
});

for (const classification of ["approval_not_required", "required_external_customer"]) {
  test(`typed customer unit activates from an assetless Estimate and appears in its customer truck report (${classification})`, { skip: !enabled }, async () => {
    const scenario = await seedScenario();
    const draft = await startDraft(scenario, classification, undefined, { typedUnit: true });
    assert.equal(draft.payload.assetId, undefined);
    const preview = await previewDraft(scenario, draft);
    const issued = await issueCustomerDocument(scenario.office, {
      ...scenario.scope, source: preview.source, draftId: draft.id, documentType: "estimate",
      expectedFinancialFingerprint: preview.projection.financialFingerprint,
      recipient: { channel: "link", customerId: scenario.customerAccountId }, idempotencyKey: randomUUID(),
    });
    assert.equal(issued.revision.snapshot.unit.id, null, "issued Estimate keeps the pre-activation assetless snapshot");
    if (classification === "required_external_customer") {
      const grant = await createCustomerDocumentGrant(scenario.office, { ...scenario.scope, revisionId: issued.revision.id,
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(), idempotencyKey: randomUUID() });
      await respondToCustomerDocument(grant.rawToken, { response: "accepted", customerName: "Fleet Manager", idempotencyKey: randomUUID() });
    }
    await assertNoOperationalEffects(scenario);
    assert.equal((await scenario.pool.query("select count(*)::int n from assets where company_id=$1 and customer_account_id=$2", [scenario.companyId, scenario.customerAccountId])).rows[0].n, 0, "Draft and issued/approved Estimate do not create an asset");
    await receiveStock(scenario);
    const workorderId = classification === "required_external_customer"
      ? (await activateApprovedCustomerEstimate(scenario.office, issued.revision.id, { ...scenario.scope, expectedDraftVersion: draft.version, idempotencyKey: randomUUID() })).workorderId
      : (await submitUserWorkorderDraft(scenario.office, draft.id, quoteSubmission(draft, preview))).workorder.id;
    const workorder = (await scenario.pool.query("select asset_id from operational_workorders where id=$1", [workorderId])).rows[0];
    assert.ok(workorder.asset_id, "activation links the canonical typed asset");
    assert.deepEqual((await scenario.pool.query("select snapshot from customer_document_revisions where id=$1", [issued.revision.id])).rows[0].snapshot, issued.revision.snapshot, "Activation preserves the immutable issued Estimate snapshot");
    assert.equal((await scenario.pool.query("select count(*)::int n from assets where company_id=$1 and customer_account_id=$2 and unit_no='QA-MAINT-1'", [scenario.companyId, scenario.customerAccountId])).rows[0].n, 1);
    const replay = classification === "required_external_customer"
      ? await activateApprovedCustomerEstimate(scenario.office, issued.revision.id, { ...scenario.scope, expectedDraftVersion: draft.version, idempotencyKey: randomUUID() })
      : await submitUserWorkorderDraft(scenario.office, draft.id, quoteSubmission(draft, preview));
    assert.equal(classification === "required_external_customer" ? replay.workorderId : replay.workorder.id, workorderId);
    await assertReserved(scenario, workorderId);
    await completeWork(scenario, workorderId);
    await closeOperationalWorkorder(workorderId, scenario.officeId, "Completed typed customer unit repair");
    const closed = (await scenario.pool.query("select progress_version from operational_workorders where id=$1", [workorderId])).rows[0];
    const source = { kind: "workorder", id: workorderId, expectedVersion: Number(closed.progress_version) };
    const invoice = await assertIssuedInvoice(scenario, source, classification === "required_external_customer" ? issued.revision.id : null, "180.00", scenario.customerAccountId);
    assert.equal(invoice.unit.id, workorder.asset_id);
    const link = await repairPortal.createCustomerRepairLink(scenario.office, workorderId, { ...scenario.scope,
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(), idempotencyKey: randomUUID(), includeTruckReport: true });
    const report = await repairPortal.readCustomerTruckReport(link.rawToken, { limit: 50 });
    assert.equal(report.history.find((entry) => entry.serviceId === workorderId)?.invoice?.revisionId != null, true);
  });
}

test("creating a Workorder for an unavailable quoted part generates demand without fabricating stock", { skip: !enabled }, async () => {
  const scenario = await seedScenario();
  const { office, pool, companyId, locationId, catalogPartId } = scenario;
  const draft = await startDraft(scenario, "approval_not_required");
  const preview = await previewDraft(scenario, draft);
  const { workorder } = await submitUserWorkorderDraft(office, draft.id, quoteSubmission(draft, preview));
  const workorderId = workorder.id;
  const demands = await pool.query(
    "select catalog_part_id, quantity, approval_status from workorder_part_requests where workorder_id=$1",
    [workorderId],
  );
  assert.deepEqual(demands.rows, [{ catalog_part_id: catalogPartId, quantity: "2.000", approval_status: "approved" }]);
  const { demand } = await getPurchasing(new URLSearchParams({ locationId, view: "purchases" }), office);
  assert.equal(demand.length, 1);
  assert.equal(demand[0].catalog_part_id, catalogPartId);
  assert.equal(Number(demand[0].buy_quantity), 2);
  assert.deepEqual(demand[0].workorders.map((row) => row.workorderId), [workorderId]);
  const { rows: [counts] } = await pool.query(
    `select
      (select count(*)::int from workorder_aggregate_part_usages where company_id=$1) as usages,
      (select count(*)::int from inventory_stock_movements where company_id=$1) as movements,
      (select count(*)::int from inventory_items where company_id=$1) as inventory`,
    [companyId],
  );
  assert.deepEqual(counts, { usages: 0, movements: 0, inventory: 0 });
});

test("changed recorded labor requires an accepted revised Estimate and invoices with the frozen rate", { skip: !enabled }, async () => {
  const scenario = await seedScenario();
  const { office, scope, mechanicId } = scenario;
  const draft = await startDraft(scenario, "required_external_customer");
  const preview = await previewDraft(scenario, draft);
  const originalRevisionId = await acceptEstimate(scenario, draft, preview);
  await receiveStock(scenario);
  const { workorderId } = await activateApprovedCustomerEstimate(office, originalRevisionId, {
    ...scope, expectedDraftVersion: draft.version, idempotencyKey: randomUUID(),
  });
  await updateMechanicUsedParts(workorderId, mechanicId, [], "1.25");
  const source = await completeWork(scenario, workorderId);
  const invoiceInput = { ...scope, documentType: "invoice", source };
  await assert.rejects(previewCustomerDocument(office, invoiceInput), {
    code: "CUSTOMER_DOCUMENT_INVOICE_NOT_READY",
  });
  const { projection } = await previewCustomerDocument(office, { ...scope, documentType: "estimate", source });
  assert.equal(projection.totals.total, "205.00");
  const original = await readStaffCurrentEstimateByDraft(office, draft.id, scope);
  const revised = await issueCustomerDocument(office, {
    ...scope, source, documentType: "estimate", workorderId,
    draftId: draft.id, documentId: original.documentId, predecessorRevisionId: originalRevisionId,
    expectedFinancialFingerprint: projection.financialFingerprint,
    recipient: { channel: "link", customerId: scenario.customerAccountId },
    idempotencyKey: randomUUID(),
  });
  await assert.rejects(previewCustomerDocument(office, invoiceInput), {
    code: "CUSTOMER_DOCUMENT_INVOICE_NOT_READY",
  });
  const grant = await createCustomerDocumentGrant(office, {
    ...scope, revisionId: revised.revision.id,
    expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    idempotencyKey: randomUUID(),
  });
  await respondToCustomerDocument(grant.rawToken, {
    response: "accepted", customerName: "Fleet Manager", idempotencyKey: randomUUID(),
  });
  await assertIssuedInvoice(scenario, source, revised.revision.id, "205.00");
});

test("retrying accepted activation with a fresh key never duplicates quoted shortages", { skip: !enabled }, async () => {
  const scenario = await seedScenario();
  const { office, scope, pool, catalogPartId } = scenario;
  const draft = await startDraft(scenario, "required_external_customer");
  const preview = await previewDraft(scenario, draft);
  const revisionId = await acceptEstimate(scenario, draft, preview);
  const activation = { ...scope, expectedDraftVersion: draft.version };
  const { workorderId } = await activateApprovedCustomerEstimate(office, revisionId, {
    ...activation, idempotencyKey: randomUUID(),
  });
  const demands = async () => (await pool.query(
    "select id, catalog_part_id, quantity from workorder_part_requests where workorder_id=$1",
    [workorderId],
  )).rows;
  const original = await demands();
  assert.equal(original.length, 1);
  assert.equal(original[0].catalog_part_id, catalogPartId);
  assert.equal(original[0].quantity, "2.000");
  const result = await activateApprovedCustomerEstimate(office, revisionId, {
    ...activation, idempotencyKey: randomUUID(),
  });
  assert.equal(result.workorderId, workorderId);
  assert.deepEqual(await demands(), original);
  const otherActor = companyContext(scenario, scenario.otherOfficeId, "admin");
  await assert.rejects(activateApprovedCustomerEstimate(otherActor, revisionId, {
    ...activation, idempotencyKey: randomUUID(),
  }), (error) => error.statusCode === 403 || error.statusCode === 404);
  assert.deepEqual(await demands(), original);
});

test("approval-not-required invoice waits for a replacement Estimate after void and preserves discounts", { skip: !enabled }, async () => {
  const scenario = await seedScenario();
  const { office, scope } = scenario;
  const adjustments = {
    lineDiscounts: [{ lineId: "part:0", discount: { kind: "percentage", value: "5", reason: "Parts discount" } }],
    documentDiscount: { kind: "percentage", value: "10", reason: "Fleet discount" },
  };
  const draft = await startDraft(scenario, "approval_not_required", adjustments);
  const { projection } = await previewCustomerDocument(office, {
    ...scope, source: { kind: "draft", id: draft.id, expectedVersion: draft.version }, adjustments,
  });
  assert.equal(projection.totals.total, "158.40");
  assert.equal(projection.totals.discountTotal, "21.60");
  await receiveStock(scenario);
  const { workorder } = await submitUserWorkorderDraft(office, draft.id, quoteSubmission(draft, { projection }));
  const estimate = await readStaffCurrentEstimateByDraft(office, draft.id, scope);
  assert.equal(estimate.snapshot.totals.total, "158.40");
  const source = await completeWork(scenario, workorder.id);
  const invoiceInput = { ...scope, source, documentType: "invoice" };
  const beforeVoid = await previewCustomerDocument(office, invoiceInput);
  assert.equal(beforeVoid.projection.totals.total, "158.40");
  await voidCustomerDocument(office, estimate.id, {
    ...scope, reason: "Replace the Estimate terms", idempotencyKey: randomUUID(),
  });
  await assert.rejects(previewCustomerDocument(office, invoiceInput),
    { code: "CUSTOMER_DOCUMENT_INVOICE_NOT_READY", statusCode: 409 });
  const replacementPreview = await previewCustomerDocument(office, {
    ...scope, source, documentType: "estimate", adjustments,
  });
  assert.equal(replacementPreview.projection.totals.total, "158.40");
  await issueCustomerDocument(office, {
    ...scope, source, documentType: "estimate", adjustments,
    workorderId: workorder.id, draftId: draft.id,
    documentId: estimate.documentId, predecessorRevisionId: estimate.id,
    expectedFinancialFingerprint: replacementPreview.projection.financialFingerprint,
    recipient: { channel: "link", customerId: scenario.customerAccountId },
    idempotencyKey: randomUUID(),
  });
  const invoice = await assertIssuedInvoice(scenario, source, null, "158.40");
  assert.deepEqual(invoice.totals, estimate.snapshot.totals);
  assert.equal(invoice.lines.find((line) => line.type === "part").lineDiscount, "4.00");
});

test("a voided informational Estimate blocks Workorder creation without inventory effects", { skip: !enabled }, async () => {
  const scenario = await seedScenario();
  const { office, scope } = scenario;
  const adjustments = {
    documentDiscount: { kind: "percentage", value: "10", reason: "Fleet discount" },
  };
  const draft = await startDraft(scenario, "approval_not_required", adjustments);
  const source = { kind: "draft", id: draft.id, expectedVersion: draft.version };
  const { projection } = await previewCustomerDocument(office, { ...scope, source, adjustments });
  assert.equal(projection.totals.total, "162.00");
  const { revision } = await issueCustomerDocument(office, {
    ...scope, source, draftId: draft.id, documentType: "estimate", adjustments,
    expectedFinancialFingerprint: projection.financialFingerprint,
    recipient: { channel: "link", customerId: scenario.customerAccountId },
    idempotencyKey: randomUUID(),
  });
  await voidCustomerDocument(office, revision.id, {
    ...scope, reason: "Incorrect terms", idempotencyKey: randomUUID(),
  });
  await assert.rejects(submitUserWorkorderDraft(office, draft.id, quoteSubmission(draft, { projection })),
    { code: "CUSTOMER_DOCUMENT_DRAFT_NOT_ISSUABLE", statusCode: 409 });
  await assertNoOperationalEffects(scenario);
  const unchangedDraft = await getUserWorkorderDraft(office, draft.id);
  assert.equal(unchangedDraft.status, "active");
  assert.equal(unchangedDraft.version, draft.version);
  const inactive = await readStaffCurrentEstimateByDraft(office, draft.id, scope);
  assert.equal(inactive.id, revision.id);
  assert.equal(inactive.response.status, "voided");
  assert.equal(inactive.snapshot.totals.discountTotal, "18.00");

  const replacementInput = {
    ...scope, source, draftId: draft.id, documentType: "estimate", adjustments,
    documentId: revision.documentId, predecessorRevisionId: revision.id,
    expectedFinancialFingerprint: projection.financialFingerprint,
    recipient: { channel: "link", customerId: scenario.customerAccountId },
    idempotencyKey: randomUUID(),
  };
  const replacement = await issueCustomerDocument(office, replacementInput);
  assert.equal(replacement.revision.predecessorRevisionId, revision.id);
  assert.equal(replacement.revision.snapshot.totals.total, "162.00");
  const replay = await issueCustomerDocument(office, replacementInput);
  assert.equal(replay.revision.id, replacement.revision.id);
  await assert.rejects(issueCustomerDocument(office, {
    ...replacementInput, idempotencyKey: randomUUID(),
  }), { code: "CUSTOMER_DOCUMENT_REVISION_CONFLICT", statusCode: 409 });
  await receiveStock(scenario);
  const submitted = await submitUserWorkorderDraft(office, draft.id, quoteSubmission(draft, { projection }));
  await assertReserved(scenario, submitted.workorder.id);
});

for (const classification of ["approval_not_required", "required_external_customer"]) {
  test(`manager-approved ${classification} work remains invoiceable without consuming stock twice`, { skip: !enabled }, async () => {
    const scenario = await seedScenario();
    const draft = await startDraft(scenario, classification);
    const preview = await previewDraft(scenario, draft);
    const revisionId = classification === "required_external_customer"
      ? await acceptEstimate(scenario, draft, preview) : null;
    await receiveStock(scenario);
    const workorderId = revisionId
      ? (await activateApprovedCustomerEstimate(scenario.office, revisionId, {
        ...scenario.scope, expectedDraftVersion: draft.version, idempotencyKey: randomUUID(),
      })).workorderId
      : (await submitUserWorkorderDraft(scenario.office, draft.id, quoteSubmission(draft, preview))).workorder.id;
    await assertReserved(scenario, workorderId);
    await completeWork(scenario, workorderId);
    await closeOperationalWorkorder(workorderId, scenario.officeId, "Manager reviewed before billing");
    const row = (await scenario.pool.query("select status,progress_version from operational_workorders where id=$1", [workorderId])).rows[0];
    assert.equal(row.status, "closed");
    const stockQuery = "select quantity_on_hand,quantity_reserved from inventory_items where company_id=$1 and catalog_part_id=$2";
    const stockArgs = [scenario.companyId, scenario.catalogPartId];
    const before = (await scenario.pool.query(stockQuery, stockArgs)).rows;
    assert.deepEqual(before, [{ quantity_on_hand: "1.000", quantity_reserved: "0.000" }]);
    const source = { kind: "workorder", id: workorderId, expectedVersion: Number(row.progress_version) };
    await assertIssuedInvoice(scenario, source, revisionId);
    assert.deepEqual((await scenario.pool.query(stockQuery, stockArgs)).rows, before);
    assert.equal((await scenario.pool.query("select count(*)::int n from workorder_aggregate_part_usages where workorder_id=$1 and status='consumed'", [workorderId])).rows[0].n, 1);
  });
}

test("an Invoice authorization waiting for a concurrent void observes the committed void", { skip: !enabled }, async () => {
  const scenario = await seedScenario();
  const draft = await startDraft(scenario, "approval_not_required");
  const preview = await previewDraft(scenario, draft);
  await receiveStock(scenario);
  const { workorder } = await submitUserWorkorderDraft(scenario.office, draft.id, quoteSubmission(draft, preview));
  const source = await completeWork(scenario, workorder.id);
  const actual = await previewCustomerDocument(scenario.office, { ...scenario.scope, source, documentType: "estimate" });
  const estimate = await readStaffCurrentEstimateByDraft(scenario.office, draft.id, scenario.scope);
  const writer = await scenario.pool.connect();
  const reader = await scenario.pool.connect();
  let pending;
  try {
    await writer.query("begin");
    await reader.query("begin");
    await voidCustomerDocumentRevision({
      ...scenario.scope, revisionId: estimate.id, actorId: scenario.officeId,
      reason: "Concurrent correction", idempotencyKey: randomUUID(), requestHash: "c".repeat(64),
    }, { client: writer });
    const pid = (await reader.query("select pg_backend_pid() pid")).rows[0].pid;
    pending = reconcileInvoiceAuthorization(reader, actual.projection, null, {
      companyId: scenario.companyId, workorderId: workorder.id,
    }).then(value => ({ value }), error => ({ error }));
    let waiting = false;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const activity = (await scenario.pool.query("select wait_event_type from pg_stat_activity where pid=$1", [pid])).rows[0];
      if (activity?.wait_event_type === "Lock") { waiting = true; break; }
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.equal(waiting, true, "Invoice lookup waits for the document lock held by void");
    await writer.query("commit");
    const result = await pending;
    if (result.error) throw result.error;
    assert.equal(result.value.invoiceEligible, false, "A void committed while waiting cannot authorize an Invoice");
  } finally {
    await writer.query("rollback");
    await reader.query("rollback");
    if (pending) await pending;
    writer.release(); reader.release();
  }
});

for (const classification of ["approval_not_required", "required_external_customer"]) {
  for (const outcome of ["commit", "rollback"]) {
    test(`repeatable-read Invoice ${classification} handles concurrent void ${outcome}`, { skip: !enabled }, async () => {
      const scenario = await seedScenario();
      const draft = await startDraft(scenario, classification);
      const quote = await previewDraft(scenario, draft);
      const acceptedId = classification === "required_external_customer"
        ? await acceptEstimate(scenario, draft, quote) : null;
      await receiveStock(scenario);
      const workorderId = acceptedId
        ? (await activateApprovedCustomerEstimate(scenario.office, acceptedId, {
          ...scenario.scope, expectedDraftVersion: draft.version, idempotencyKey: randomUUID(),
        })).workorderId
        : (await submitUserWorkorderDraft(scenario.office, draft.id, quoteSubmission(draft, quote))).workorder.id;
      const source = await completeWork(scenario, workorderId);
      const estimate = await readStaffCurrentEstimateByDraft(scenario.office, draft.id, scenario.scope);
      const immutableBefore = (await scenario.pool.query("select snapshot,content_hash from customer_document_revisions where id=$1", [estimate.id])).rows[0];
      const writer = await scenario.pool.connect();
      const reader = await scenario.pool.connect();
      let pending;
      try {
        await writer.query("begin");
        await voidCustomerDocumentRevision({
          ...scenario.scope, revisionId: estimate.id, actorId: scenario.officeId,
          reason: "Concurrent correction", idempotencyKey: randomUUID(), requestHash: "e".repeat(64),
        }, { client: writer });
        await reader.query("begin isolation level repeatable read");
        const pid = (await reader.query("select pg_backend_pid() pid")).rows[0].pid;
        pending = previewCustomerDocument(scenario.office, {
          ...scenario.scope, source, documentType: "invoice",
        }, { runIssueTransaction: work => work(reader) }).then(value => ({ value }), error => ({ error }));
        let waiting = false;
        for (let attempt = 0; attempt < 100; attempt += 1) {
          const activity = (await scenario.pool.query("select wait_event_type from pg_stat_activity where pid=$1", [pid])).rows[0];
          if (activity?.wait_event_type === "Lock") { waiting = true; break; }
          await new Promise(resolve => setTimeout(resolve, 10));
        }
        assert.equal(waiting, true, "Invoice waits on the concurrently changed Estimate");
        await writer.query(outcome);
        const result = await pending;
        if (outcome === "commit") {
          assert.equal(result.error?.statusCode, 409);
          assert.equal(result.error?.code, "CUSTOMER_DOCUMENT_SOURCE_CHANGED");
          await assert.rejects(previewCustomerDocument(scenario.office, {
            ...scenario.scope, source, documentType: "invoice",
          }), error => error.statusCode === 409);
        } else {
          if (result.error) throw result.error;
          assert.equal(result.value.projection.totals.total, "180.00");
        }
        assert.deepEqual((await scenario.pool.query("select snapshot,content_hash from customer_document_revisions where id=$1", [estimate.id])).rows[0], immutableBefore);
        assert.equal((await scenario.pool.query("select count(*)::int n from customer_documents where workorder_id=$1 and document_type='invoice'", [workorderId])).rows[0].n, 0);
        await reader.query("rollback");
        await assert.rejects(scenario.pool.query("update customer_documents set document_number='MUTATED' where id=$1", [estimate.documentId]), error => error.code === "55000");
      } finally {
        await writer.query("rollback");
        if (pending) await pending;
        await reader.query("rollback");
        writer.release(); reader.release();
      }
    });
  }
}
