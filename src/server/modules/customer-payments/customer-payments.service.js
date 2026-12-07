import { z } from "zod";
import { shopCalendarDate } from "../../../../shared/inspection-maintenance.js";
import { effectiveCompanyContext, requireCompanyRole } from "../../auth/company-role.js";
import { PERMISSION } from "../../auth/permissions.js";
import { modeAllows } from "../../../../shared/product-modules.js";
import { resolveProductModuleAccess } from "../access/product-module-access.service.js";
import { AuthError, invalidRequest, permissionDenied, resourceNotFound } from "../../auth/errors.js";
import { appendCustomerInvoicePayment, readCustomerInvoicePayments } from "../../db/repositories/customer-payments.repo.js";
import { readStaffCustomerDocumentRevision } from "../customer-documents/customer-documents.service.js";
import { canonicalFinancialHash } from "../customer-documents/customer-financial-calculator.js";
import {
  currencyMinorDigits, formatMinorUnits, isSupportedFinancialCurrency,
} from "../customer-documents/financial-money.js";

import { customerInvoicePaymentSummary, decimalMinorUnits } from "./customer-payment-summary.js";

const method = z.enum(["cash", "card", "bank_transfer", "check", "other"]);
const date = z.iso.date();
const text = (limit) => z.string().trim().min(1).max(limit)
  .refine((value) => !/\b\d(?:[ -]?\d){11,}\b/.test(value), "Use a short reference without card or bank account numbers.");
const reference = text(120).optional();
const reason = text(500);
const amount = z.string().trim().regex(/^\d{1,14}(?:\.\d{1,4})?$/);
const command = {
  expectedVersion: z.number().int().min(0).max(2_147_483_646),
  currency: z.string().length(3).refine(isSupportedFinancialCurrency).transform((value) => value.toUpperCase()),
  idempotencyKey: z.uuid(),
};

const entrySchema = z.discriminatedUnion("kind", [
  z.strictObject({ ...command, kind: z.literal("receipt"), amount, method, date, payer: text(240).optional(), reference }),
  z.strictObject({ ...command, kind: z.literal("refund"), amount, method, date, receiptId: z.uuid(), reason, reference }),
  z.strictObject({ ...command, kind: z.literal("reversal"), date, receiptId: z.uuid(), reason }),
  z.strictObject({ ...command, kind: z.literal("opening_confirmed"), reason }),
]);

async function staffScope(context, revisionId, dependencies) {
  if (context?.sessionMode === "kiosk") throw permissionDenied();
  const revision = await (dependencies.readStaffRevision || readStaffCustomerDocumentRevision)(context, revisionId);
  if (revision.documentType !== "invoice") throw resourceNotFound("Invoice");
  const { companyId, locationId } = revision;
  const role = requireCompanyRole(context, companyId, ["office", "admin"]);
  const effective = effectiveCompanyContext(context, companyId);
  const canWriteDocuments = effective.permissions.has(PERMISSION.CUSTOMER_DOCUMENT_WRITE);
  const module = canWriteDocuments
    ? await (dependencies.resolveWorkorderModule || resolveProductModuleAccess)(effective, {
      companyId, locationId, moduleKey: "workorders",
    }) : null;
  return { ...revision, actorId: effective.actor.id, role, canWrite: modeAllows(module?.mode, "write") };
}

function staffProjection(invoice, scope, calendarDate) {
  const summary = customerInvoicePaymentSummary(invoice);
  if (!summary) throw resourceNotFound("Invoice");
  const current = invoice.revision_id === scope.id;
  return {
    summary, current, version: invoice.version, revisionId: invoice.revision_id,
    invoiceNumber: invoice.document_number, calendarDate,
    defaultPayer: invoice.payer,
    canRecord: scope.canWrite && current && !invoice.closed && Boolean(invoice.customer_key && invoice.payer),
    canManage: scope.canWrite && scope.role === "admin" && current && !invoice.closed,
    entries: invoice.entries,
  };
}

export async function readStaffInvoicePaymentHistory(context, revisionId, dependencies = {}) {
  const scope = await staffScope(context, revisionId, dependencies);
  const invoice = await (dependencies.readPayments || readCustomerInvoicePayments)(scope);
  return staffProjection(invoice, scope, shopCalendarDate());
}

export async function recordStaffInvoicePayment(context, revisionId, rawInput, dependencies = {}) {
  const input = entrySchema.parse(rawInput);
  const calendarDate = shopCalendarDate();
  if (input.date && input.date > calendarDate) {
    throw invalidRequest("Enter the date the payment was actually received or adjusted.");
  }
  const scope = await staffScope(context, revisionId, dependencies);
  if (!scope.canWrite) throw permissionDenied();
  if (input.kind !== "receipt") requireCompanyRole(context, scope.companyId, ["admin"]);
  if (input.currency !== scope.currency) {
    throw new AuthError(409, "CUSTOMER_PAYMENT_CURRENCY_MISMATCH", "Payment currency must match the issued invoice.");
  }
  if (input.amount) {
    const digits = currencyMinorDigits(input.currency);
    if ((input.amount.split(".")[1]?.length || 0) > digits || decimalMinorUnits(input.amount, digits) <= 0n) {
      throw invalidRequest(`Enter a positive amount with up to ${digits} decimal places for ${input.currency}.`);
    }
    input.amount = formatMinorUnits(decimalMinorUnits(input.amount, digits), digits);
  }
  const requestHash = canonicalFinancialHash({ ...input, actorId: scope.actorId, revisionId: scope.id });
  const { invoice, eventId, replayed } = await (dependencies.appendPayment || appendCustomerInvoicePayment)(
    scope, { ...input, requestHash },
  );
  return { ...staffProjection(invoice, scope, calendarDate), eventId, replayed };
}

