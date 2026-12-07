import { createHash, randomUUID } from "node:crypto";
import { permissionsForRole } from "../../src/server/auth/permissions.js";
import { createInventoryTaxProfile } from "../../src/server/modules/inventory/inventory-tax-profiles.service.js";
import { publishCustomerDocumentProfile } from "../../src/server/modules/customer-documents/customer-documents.service.js";
import { getPool, closePool } from "../../src/server/db/pool.js";
import { seedInspectionMaintenanceBase } from "./inspection-maintenance-fixture.js";

export function requireDisposablePaymentsDatabase() {
  const target = new URL(process.env.DATABASE_URL || "");
  if (!["localhost", "127.0.0.1", "[::1]"].includes(target.hostname)
    || !/^\/customer_payments_test_[a-f0-9]{32}$/.test(target.pathname)
    || process.env.RUN_CUSTOMER_PAYMENT_INTEGRATION !== "1") {
    throw new Error("Payment tests require the runner's disposable loopback PostgreSQL database.");
  }
}

const hash = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export function fixtureContext(actorId, companyId, locationId, role) {
  return {
    actor: { id: actorId, role }, companyIds: new Set([companyId]),
    companyRoles: new Map([[companyId, role]]),
    locationIds: new Set(locationId ? [locationId] : []),
    permissions: permissionsForRole(role), sessionMode: "standard",
  };
}

export async function seedCustomerPaymentsFixture(pool) {
  requireDisposablePaymentsDatabase();
  const base = await seedInspectionMaintenanceBase(pool);
  const { companyId, locationId, officeId, mechanicId } = base;
  const adminId = randomUUID();
  await pool.query("insert into user_profiles(id,display_name) values($1,'QA payment admin')", [adminId]);
  await pool.query("insert into user_company_memberships(user_id,company_id,role) values($1,$2,'admin')", [adminId, companyId]);
  const admin = fixtureContext(adminId, companyId, locationId, "admin");
  const office = fixtureContext(officeId, companyId, locationId, "office");
  const mechanic = fixtureContext(mechanicId, companyId, locationId, "mechanic");
  const otherTenant = fixtureContext(base.otherOfficeId, base.otherCompanyId, null, "office");
  const tax = await createInventoryTaxProfile({
    companyId, name: "QA invoice payment tax", currency: "USD", jurisdiction: "QA", reason: "Disposable payment fixture",
    components: [{ name: "Exempt", rate: "0", compound: false }], idempotencyKey: randomUUID(),
  }, admin);
  const profile = await publishCustomerDocumentProfile(admin, {
    companyId, locationId, expectedVersion: 0, shopIdentity: { legalName: "QA Payment Shop" },
    documentTerms: { estimate: "", invoice: "", warranty: "", footer: "" },
    authorizationText: "I authorize the work shown.",
    discountPolicy: { maxOfficePercentage: "0", reasonRequired: true },
    lineTaxPolicy: { labor: "exempt", part: "exempt", shop_supply: "exempt", fee: "exempt", core_charge: "exempt", credit: "exempt" },
    documentNumbering: { estimate: { prefix: "EST-PAY-QA-", digits: 6 }, invoice: { prefix: "INV-PAY-QA-", digits: 6 } },
    estimateValidityDays: 30, defaultCurrency: "USD", taxProfileVersionId: tax.profile.current.id, idempotencyKey: randomUUID(),
  });
  return { ...base, office, admin, adminId, mechanic, otherTenant, profileVersionId: profile.profileVersion.id };
}

export async function seedInvoice(pool, fixture, options = {}) {
  requireDisposablePaymentsDatabase();
  const { companyId, locationId, officeId, assetId, profileVersionId } = fixture;
  const workorderId = randomUUID();
  const documentId = randomUUID();
  const invoiceNumber = `INV-PAY-QA-${documentId.slice(0, 8)}`;
  const series = (await pool.query(
    `insert into customer_document_number_series(company_id,document_type,prefix,next_number)
       values($1,'invoice','INV-PAY-QA-',2)
     on conflict (company_id,document_type) do update set next_number=customer_document_number_series.next_number+1
     returning id, next_number-1 as number_value`,
    [companyId],
  )).rows[0];
  await pool.query(
    `insert into operational_workorders (id,company_id,serial,asset_id,location_id,created_by_user_id,status,concern,form_data)
     values($1,$2,$3,$4,$5,$6,'closed','QA invoice payment fixture','{"customerCompanyName":"QA Fleet"}')`,
    [workorderId, companyId, `WO-PAY-QA-${workorderId.slice(0, 8)}`, assetId, locationId, officeId],
  );
  await pool.query(
    `insert into customer_documents(id,company_id,location_id,workorder_id,document_type,number_series_id,
      number_value,document_number,created_by_user_id) values($1,$2,$3,$4,'invoice',$5,$6,$7,$8)`,
    [documentId, companyId, locationId, workorderId, series.id, series.number_value, invoiceNumber, officeId],
  );
  const first = await seedInvoiceRevision(pool, {
    documentId, companyId, locationId, officeId, profileVersionId, invoiceNumber,
  }, options);
  return { ...first, documentId, companyId, locationId, officeId, profileVersionId, invoiceNumber, workorderId };
}

export async function seedInvoiceRevision(pool, invoice, {
  total = "731.13", currency = "USD", customer = { company: "QA Fleet", name: "QA Fleet Contact" }, predecessor = null,
} = {}) {
  requireDisposablePaymentsDatabase();
  const { companyId, locationId, documentId, officeId, profileVersionId, invoiceNumber } = invoice;
  const revisionId = randomUUID();
  const revision = predecessor ? predecessor.revision + 1 : 1;
  const snapshot = {
    schemaVersion: 1, document: { id: documentId, revisionId, type: "invoice", number: invoiceNumber, revision, state: "issued" },
    shop: { legalName: "QA Payment Shop" }, customer, unit: { label: "QA-MAINT-1" },
    concern: "QA invoice payment fixture",
    lines: [{ id: "qa", type: "labor", description: "QA invoiced work", quantity: "1", unit: "hr", unitPrice: total, net: total, tax: "0.00", total }],
    totals: { currency, subtotal: total, discountTotal: "0.00", tax: "0.00", total },
  };
  const contentHash = hash(snapshot);
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query(
      `insert into customer_document_revisions(id,company_id,location_id,document_id,revision_number,
        predecessor_revision_id,profile_version_id,snapshot,content_hash,financial_fingerprint,
        recipient_snapshot,currency,subtotal,discount_total,tax_total,total_amount,invoice_readiness,issued_by_user_id,
        idempotency_key,request_hash)
       values($1,$2,$3,$4,$5,$6,$7,$8,$9,$9,$10,$11,$12,0,0,$12,$13,$14,$15,$9)`,
      [revisionId, companyId, locationId, documentId, revision, predecessor?.revisionId || null,
        profileVersionId, snapshot, contentHash, customer, currency, total,
        { workorderVersion: 1, reconciliationHash: contentHash, authorizationBasis: "approval_not_required" },
        officeId, randomUUID()],
    );
    await client.query(
      `insert into customer_document_events(company_id,location_id,document_id,revision_id,revision_hash,event_type,
        actor_type,actor_user_id,displayed_amount,currency,idempotency_key,request_hash)
       values($1,$2,$3,$4,$5,'issued','staff',$6,$7,$8,$9,$5)`,
      [companyId, locationId, documentId, revisionId, contentHash, officeId, total, currency, randomUUID()],
    );
    if (predecessor) await client.query(
      `insert into customer_document_events(company_id,location_id,document_id,revision_id,revision_hash,event_type,
        actor_type,actor_user_id,displayed_amount,currency,idempotency_key,request_hash,metadata)
       values($1,$2,$3,$4,$5,'superseded','staff',$6,$7,$8,$9,$10,$11)`,
      [companyId, locationId, documentId, predecessor.revisionId, predecessor.contentHash, officeId,
        predecessor.total, predecessor.currency, randomUUID(), contentHash, { successorRevisionId: revisionId }],
    );
    await client.query("commit");
    return { revisionId, revision, contentHash, snapshot, total, currency };
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

if (process.argv[2] === "--seed-legacy") {
  const pool = getPool();
  try {
    const fixture = await seedCustomerPaymentsFixture(pool);
    await seedInvoice(pool, fixture);
  } finally {
    await closePool();
  }
}
