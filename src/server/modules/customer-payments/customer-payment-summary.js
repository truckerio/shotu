import { readCustomerInvoicePayments } from "../../db/repositories/customer-payments.repo.js";
import {
  currencyMinorDigits, formatMinorUnits, isSupportedFinancialCurrency, parseFinancialDecimal, roundHalfUp,
} from "../customer-documents/financial-money.js";

export function decimalMinorUnits(value, digits) {
  return roundHalfUp(parseFinancialDecimal(value, { signed: true, maximumScale: 4, maximumIntegerDigits: 30 }), digits);
}

export function customerInvoicePaymentSummary(invoice) {
  if (!invoice || !isSupportedFinancialCurrency(invoice.currency)) return null;
  const digits = currencyMinorDigits(invoice.currency);
  const total = decimalMinorUnits(invoice.total_amount, digits);
  const net = decimalMinorUnits(invoice.received, digits);
  const delta = total - net;
  const money = (value) => formatMinorUnits(value, digits);
  let status = "not_recorded";
  if (invoice.closed) status = "voided";
  else if (invoice.confirmed) {
    status = delta < 0n ? "credit_owed" : delta === 0n ? "paid" : net === 0n ? "unpaid" : "part_paid";
  }
  return {
    status,
    currency: invoice.currency,
    invoiceTotal: money(total),
    received: invoice.confirmed || invoice.version > 0 ? money(net) : null,
    balanceDue: invoice.confirmed && !invoice.closed ? money(delta > 0n ? delta : 0n) : null,
    creditOwed: invoice.confirmed && !invoice.closed && delta < 0n ? money(-delta) : null,
    historyConfirmed: invoice.confirmed,
  };
}

// The caller must first resolve its existing document-view capability. There is
// deliberately no public route that accepts a document or revision ID for this read.
export async function readGrantedInvoicePaymentSummary(revision, dependencies = {}) {
  if (revision?.documentType !== "invoice") return null;
  const invoice = await (dependencies.readPayments || readCustomerInvoicePayments)(revision, { includeEntries: false, run: dependencies.paymentQuery });
  if (invoice?.revision_id !== revision.id || invoice?.closed) return null;
  const summary = customerInvoicePaymentSummary(invoice);
  if (!summary) return null;
  return { ...summary, received: summary.historyConfirmed ? summary.received : null };
}
