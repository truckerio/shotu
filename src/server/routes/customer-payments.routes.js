import { z, ZodError } from "zod";
import { readStaffInvoicePaymentHistory, recordStaffInvoicePayment } from "../modules/customer-payments/customer-payments.service.js";
import { renderCustomerPaymentPdf } from "../print/customer-payment-export.service.js";

const endpoint = /^\/api\/customer-documents\/revisions\/([^/]+)\/payments(?:\/(export))?$/;

export async function handleCustomerPaymentsApi(req, res, url, helpers, dependencies = {}) {
  const match = endpoint.exec(url.pathname);
  if (!match || (req.method !== "GET" && (req.method !== "POST" || match[2]))) return false;
  const { requestContext, sendJson, readBody, sendPdfBytes } = helpers;
  try {
    const revisionId = z.uuid().parse(match[1]);
    if (req.method === "POST") {
      const result = await (dependencies.recordPayment || recordStaffInvoicePayment)(requestContext, revisionId, await readBody(req));
      sendJson(res, result.replayed ? 200 : 201, result);
    } else {
      const history = await (dependencies.readHistory || readStaffInvoicePaymentHistory)(requestContext, revisionId);
      if (match[2]) {
        const rawReceiptId = url.searchParams.get("receiptId");
        const receiptId = rawReceiptId === null ? undefined : z.uuid().parse(rawReceiptId);
        const { bytes, fileName } = await (dependencies.renderPdf || renderCustomerPaymentPdf)(history, { receiptId }, dependencies);
        sendPdfBytes(res, bytes, fileName);
      } else {
        sendJson(res, 200, history);
      }
    }
  } catch (error) {
    if (!(error instanceof ZodError)) throw error;
    sendJson(res, 400, { error: "Check the payment details and try again.", code: "CUSTOMER_PAYMENT_VALIDATION_ERROR", issues: error.issues });
  }
  return true;
}
