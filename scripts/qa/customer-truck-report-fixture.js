import { createHash, randomUUID } from "node:crypto";
import { seedMaintenanceFixture } from "./inspection-maintenance-fixture.js";
import { seedWorkorderDocumentsFixture } from "./workorder-documents-fixture.js";

const hash = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export async function seedCustomerTruckReportFixture(pool) {
  const fixture = await seedMaintenanceFixture(pool);
  const customerAccountId = randomUUID();
  await pool.query(
    `insert into customer_directory_customers(id,company_id,name,created_by_user_id,updated_by_user_id)
     values($1,$2,'Truck report customer',$3,$3)`,
    [customerAccountId, fixture.companyId, fixture.officeId],
  );
  await pool.query(
    "update assets set vin='1QA234567890123456',license_plate='QA-204' where company_id=$1 and id=$2",
    [fixture.companyId, fixture.assetId],
  );
  const documents = await seedWorkorderDocumentsFixture(pool, fixture);
  await pool.query(
    `update operational_workorders
        set status='closed',mechanic_done_at=now()-interval '2 hours',closed_at=now()-interval '1 hour',
            work_performed='Replaced customer fuel filters',office_notes='PRIVATE-OFFICE-NOTES',
            form_data=form_data || $2::jsonb
      where id=$1`,
    [documents.workorderId, JSON.stringify({ customerAccountId, mileage: "123456" })],
  );
  const estimate = (await pool.query(
    "select * from customer_document_revisions where id=$1",
    [documents.revisionId],
  )).rows[0];
  await pool.query(
    `insert into customer_document_number_series(company_id,document_type,prefix,digits,next_number)
     values($1,'invoice','INV-QA-',6,1) on conflict(company_id,document_type) do nothing`,
    [fixture.companyId],
  );
  const series = (await pool.query(
    `select * from customer_document_number_series
      where company_id=$1 and document_type='invoice' order by created_at,id limit 1`,
    [fixture.companyId],
  )).rows[0];
  const numberValue = Number((await pool.query(
    "select coalesce(max(number_value),0)+1 value from customer_documents where company_id=$1 and number_series_id=$2",
    [fixture.companyId, series.id],
  )).rows[0].value);
  const invoiceDocumentId = randomUUID();
  const invoiceRevisionId = randomUUID();
  const invoiceNumber = `INV-TRUCK-${numberValue}`;
  const invoiceSnapshot = {
    ...estimate.snapshot,
    document: { ...estimate.snapshot.document, id: invoiceDocumentId, revisionId: invoiceRevisionId,
      type: "invoice", number: invoiceNumber, revision: 1, state: "issued", issuedAt: new Date().toISOString(), expiresAt: null },
    repairDescription: "Replaced customer fuel filters",
    lines: [{ ...estimate.snapshot.lines[0], type: "labor", description: "Customer filter service" },
      { ...estimate.snapshot.lines[0], id: "part-public", type: "part", description: "Customer fuel filter", quantity: "2", unit: "ea" }],
    internalNotes: "PRIVATE-INTERNAL-NOTES",
    supplierCost: "PRIVATE-SUPPLIER-COST",
    chat: "PRIVATE-CHAT",
  };
  await pool.query(
    `insert into customer_documents(id,company_id,location_id,draft_id,workorder_id,document_type,number_series_id,number_value,document_number,created_by_user_id)
     values($1,$2,$3,$4,$5,'invoice',$6,$7,$8,$9)`,
    [invoiceDocumentId, fixture.companyId, fixture.locationId, documents.draftId, documents.workorderId,
      series.id, numberValue, invoiceNumber, fixture.officeId],
  );
  await pool.query(
    `insert into customer_document_revisions(id,company_id,location_id,document_id,revision_number,profile_version_id,
       snapshot,content_hash,financial_fingerprint,recipient_snapshot,currency,subtotal,discount_total,tax_total,total_amount,
       invoice_readiness,issued_by_user_id,idempotency_key,request_hash)
     values($1,$2,$3,$4,1,$5,$6::jsonb,$7,$8,$9::jsonb,'USD',100,0,0,100,$10::jsonb,$11,$12,$13)`,
    [invoiceRevisionId, fixture.companyId, fixture.locationId, invoiceDocumentId, documents.profileVersionId,
      JSON.stringify(invoiceSnapshot), hash(invoiceSnapshot), estimate.financial_fingerprint,
      JSON.stringify({ name: "Truck report customer", company: "Truck report customer", customerId: customerAccountId }),
      JSON.stringify({ workorderVersion: 1, reconciliationHash: hash("reconciliation"), authorizationBasis: "approval_not_required" }),
      fixture.officeId, `truck-report-invoice-${randomUUID()}`, hash("invoice-request")],
  );
  return {
    ...fixture,
    ...documents,
    customerAccountId,
    invoiceDocumentId,
    invoiceRevisionId,
    invoiceNumber,
  };
}
