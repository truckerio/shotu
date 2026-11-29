import { canonicalFinancialHash } from './customer-financial-calculator.js';
import { commercialScopeHash, reconcileWorkorderEstimate } from './customer-document-reconciliation.js';

export async function reconcileInvoiceAuthorization(client, actualSource, acceptedEstimate, scope) {
  const existing = reconcileWorkorderEstimate({ actualSource, acceptedEstimate });
  const authorization = (await client.query(`select id,classification from workorder_authorization_events where company_id=$1 and workorder_id=$2 order by created_at desc,id desc limit 1`, [scope.companyId, scope.workorderId])).rows[0];
  if (authorization?.classification !== 'approval_not_required') return { ...existing, authorizationBasis: 'accepted_estimate' };

  const latest = (await client.query(`select r.id,r.snapshot,d.id document_id,d.document_number,r.revision_number
    from customer_documents d join customer_document_revisions r on r.company_id=d.company_id and r.document_id=d.id
    where d.company_id=$1 and d.workorder_id=$2 and d.document_type='estimate'
    order by r.issued_at desc,r.id desc limit 1 for share of r,d`, [scope.companyId, scope.workorderId])).rows[0];
  // Read terminal events only after the parent/revision locks are acquired. A
  // READ COMMITTED waiter needs a new statement snapshot; REPEATABLE READ is
  // protected by the parent authorization-event version fence.
  const terminal = latest?.id ? (await client.query(
    `select event_type from customer_document_events where company_id=$1 and revision_id=$2
       and event_type in ('voided','superseded') limit 1`,
    [scope.companyId, latest.id],
  )).rows[0] : null;
  if (latest) latest.terminal = Boolean(terminal);
  const compatible = Boolean(!latest?.terminal && latest?.snapshot && commercialScopeHash(latest.snapshot) === commercialScopeHash(actualSource)
    && latest.snapshot.profileVersionId === actualSource.profileVersionId
    && latest.snapshot.taxProfileVersionId === actualSource.taxProfileVersionId);
  const hasDiscount = Number(latest?.snapshot?.totals?.discountTotal || 0) > 0;
  const taxProfileMatches = !latest || (latest.snapshot?.taxProfileVersionId || null) === (actualSource.taxProfileVersionId || null);
  // Preserve issued discount evidence only for matching scope/tax. A changed
  // discounted job needs an updated staff Estimate, never invented acceptance.
  // Tax-profile changes always require an updated Estimate because rebuilding
  // an Invoice against the current profile would silently retax the issued quote.
  const invoiceEligible = !latest?.terminal && taxProfileMatches && (!hasDiscount || compatible);
  return {
    ...existing,
    status: invoiceEligible ? 'authorized' : 'updated_estimate_required',
    invoiceEligible,
    requiresRevisedEstimate: !invoiceEligible,
    acceptedEstimateRevisionId: null,
    authorizationBasis: 'approval_not_required',
    invoiceEstimate: compatible ? { id: latest.id, snapshot: latest.snapshot, documentId: latest.document_id, documentNumber: latest.document_number, revisionNumber: latest.revision_number } : null,
    reconciliationHash: canonicalFinancialHash({ authorizationEventId: authorization.id, classification: authorization.classification,
      estimateRevisionId: latest?.id || null, actualPricingFingerprint: actualSource.sourceEvidence.pricingFingerprint,
      workorderVersion: actualSource.sourceEvidence.version, financialFingerprint: actualSource.financialFingerprint,
      taxProfileMatches, invoiceEligible }),
  };
}
