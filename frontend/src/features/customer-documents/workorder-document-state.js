import { isInvoiceReadyWorkorderStatus } from "../../../../shared/customer-document-workorder-status.js";

// Issuance eligibility remains server-owned; the UI only chooses the next review.
export function shouldReviewInvoice(summary) {
  return isInvoiceReadyWorkorderStatus(summary?.status)
    && summary.reconciliation?.invoiceEligible === true
    && !summary.documents?.invoice;
}

export function workorderCustomerAuthorizationLabel(summary) {
  switch (summary?.authorizationClassification) {
    case "approval_not_required": return "No approval required";
    case "internal_fleet": return "Internal fleet";
    case "exempt": return "Exempt";
    case "required_external_customer": {
      const response = summary.documents?.estimate?.response;
      switch (response?.status) {
        case "accepted": return response.customerName ? `Accepted by ${response.customerName}` : "Accepted";
        case "changes_requested": return "Changes requested";
        case "declined": return "Declined";
        case "voided": return "Estimate voided";
        default: return "Awaiting customer approval";
      }
    }
    default: return "";
  }
}
