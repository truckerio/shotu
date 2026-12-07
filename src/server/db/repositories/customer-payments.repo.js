import { getPool, query } from "../pool.js";
import { AuthError, resourceNotFound } from "../../auth/errors.js";

const invoiceSql = `
  select document.document_number, current_revision.id as revision_id,
         current_revision.total_amount, current_revision.currency,
         customer_invoice_payment_customer_key(current_revision.recipient_snapshot) as customer_key,
         coalesce(nullif(current_revision.recipient_snapshot->>'company', ''),
                  current_revision.recipient_snapshot->>'name') as payer,
         exists (select 1 from customer_document_events event
           where event.company_id=document.company_id and event.revision_id=current_revision.id
             and event.event_type in ('voided','superseded')) as closed,
         coalesce(ledger.version, 0) as version, coalesce(ledger.confirmed, false) as confirmed,
         coalesce(ledger.received, 0)::text as received, coalesce(ledger.entries, '[]'::jsonb) as entries
    from customer_documents document
    join lateral (
      select revision.* from customer_document_revisions revision
       where revision.company_id=document.company_id and revision.document_id=document.id
       order by revision_number desc limit 1
    ) current_revision on true
    join lateral (
      select max(event.version) as version,
             bool_or(event.kind in ('tracking_started','opening_confirmed')) as confirmed,
             sum(case when event.kind='receipt' then event.amount else -event.amount end) as received,
             jsonb_agg(jsonb_build_object(
               'id',event.id,'kind',event.kind,'amount',event.amount::text,'receiptId',event.receipt_id,
               'payer',event.payer,'method',event.method,'date',event.occurred_on,
               'reference',event.reference,'reason',event.reason,'revisionId',event.revision_id,
               'revisionNumber',evidence.revision_number,'actorId',event.actor_id,
               'actorName',actor.display_name,'recordedAt',event.recorded_at
             ) order by event.version desc) filter (where $4::boolean and event.kind <> 'tracking_started') as entries
        from customer_invoice_payment_events event
        join customer_document_revisions evidence on evidence.company_id=event.company_id
          and evidence.document_id=event.document_id and evidence.id=event.revision_id
        join user_profiles actor on actor.id=event.actor_id
       where event.company_id=document.company_id and event.document_id=document.id
    ) ledger on true
   where document.company_id=$1 and document.location_id=$2 and document.id=$3 and document.document_type='invoice'
     and exists (select 1 from customer_document_events event
       where event.company_id=document.company_id and event.revision_id=current_revision.id and event.event_type='issued')`;

export async function readCustomerInvoicePayments(scope, { includeEntries = true, run = query } = {}) {
  const result = await run(invoiceSql, [scope.companyId, scope.locationId, scope.documentId, includeEntries]);
  return result.rows[0] || null;
}

const changed = () => new AuthError(409, "CUSTOMER_PAYMENT_STALE", "Invoice or payment history changed. Refresh and review the balance before saving.");

export async function appendCustomerInvoicePayment(scope, input, { pool = getPool() } = {}) {
  const client = await pool.connect();
  const run = client.query.bind(client);
  const identity = [scope.companyId, scope.locationId, scope.documentId];
  try {
    await run("begin");
    const locked = await run(
      "select id from customer_documents where company_id=$1 and location_id=$2 and id=$3 and document_type='invoice' for update",
      identity,
    );
    if (!locked.rows[0]) throw resourceNotFound("Invoice");
    const replay = (await run(
      `select id,request_hash from customer_invoice_payment_events
        where company_id=$1 and document_id=$2 and idempotency_key=$3`,
      [scope.companyId, scope.documentId, input.idempotencyKey],
    )).rows[0];
    if (replay && replay.request_hash !== input.requestHash) {
      throw new AuthError(409, "CUSTOMER_PAYMENT_IDEMPOTENCY_CONFLICT", "This save request was already used for a different payment.");
    }
    let invoice = await readCustomerInvoicePayments(scope, { run });
    if (replay) {
      await run("commit");
      return { invoice, eventId: replay.id, replayed: true };
    }
    if (!invoice || invoice.closed || invoice.revision_id !== scope.id || invoice.version !== input.expectedVersion) {
      throw changed();
    }
    if (!invoice.customer_key || !invoice.payer?.trim()) {
      throw new AuthError(409, "CUSTOMER_PAYMENT_CUSTOMER_UNAVAILABLE", "The issued invoice needs a billed customer before payment can be recorded.");
    }
    if (invoice.currency !== input.currency) {
      throw new AuthError(409, "CUSTOMER_PAYMENT_CURRENCY_MISMATCH", "Payment currency must match the issued invoice.");
    }
    if (input.kind === "opening_confirmed" && invoice.confirmed) throw changed();

    const original = input.receiptId && invoice.entries.find((entry) => entry.id === input.receiptId && entry.kind === "receipt");
    if (input.receiptId && !original) throw resourceNotFound("Receipt");
    const isReversal = input.kind === "reversal";
    const payer = input.kind === "receipt" ? input.payer || invoice.payer : null;
    const result = await run(
      `insert into customer_invoice_payment_events (
         company_id,location_id,document_id,revision_id,customer_key,currency,version,
         kind,amount,receipt_id,payer,method,occurred_on,reference,reason,actor_id,idempotency_key,request_hash
       ) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
       returning id`,
      [...identity, invoice.revision_id, invoice.customer_key, invoice.currency, invoice.version + 1,
        input.kind, isReversal ? original.amount : input.amount || "0", input.receiptId || null,
        payer, isReversal ? original.method : input.method || null, input.date || null,
        input.reference || null, input.reason || null, scope.actorId, input.idempotencyKey, input.requestHash],
    );
    invoice = await readCustomerInvoicePayments(scope, { run });
    await run("commit");
    return { invoice, eventId: result.rows[0].id, replayed: false };
  } catch (error) {
    await run("rollback").catch(() => {});
    if (error.constraint === "customer_payment_adjustment") {
      throw new AuthError(409, "CUSTOMER_PAYMENT_ADJUSTMENT_LIMIT", "Check the amount and date. A correction reverses only a receipt that has no refunds or corrections.");
    }
    if (error.code === "40001" || ["customer_payment_version", "customer_payment_active_invoice"].includes(error.constraint)) {
      throw changed();
    }
    throw error;
  } finally {
    client.release();
  }
}
