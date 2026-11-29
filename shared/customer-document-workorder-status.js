// Repair completion and billing are separate milestones. Manager approval and
// recording the Odoo handoff must not remove billing access to completed work.
const INVOICE_READY_STATUSES = new Set(["mechanic_done", "closed", "odoo_entered"]);

export function isInvoiceReadyWorkorderStatus(status) {
  return INVOICE_READY_STATUSES.has(status);
}
