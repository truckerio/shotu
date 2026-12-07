import { mkdir, mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { customerDocumentPrintCss } from "../../../shared/customer-document-template.js";
import { AuthError, resourceNotFound } from "../auth/errors.js";

const escape = (value) => String(value ?? "").replace(/[&<>"']/g, (character) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
}[character]));
const kindName = { receipt: "Payment received", refund: "Refund", reversal: "Correction", opening_confirmed: "History reconciled" };
const money = (currency, amount) => escape(`${currency} ${amount}`);

export function customerPaymentExportHtml(history, { receiptId } = {}) {
  const { summary, entries, invoiceNumber, defaultPayer } = history;
  const receipt = receiptId && entries.find((entry) => entry.id === receiptId && entry.kind === "receipt");
  if (receiptId && !receipt) throw resourceNotFound("Receipt");

  const title = receipt ? "Recorded payment receipt" : "Payment statement";
  const exportEntries = receipt
    ? [receipt, ...entries.filter((entry) => entry.receiptId === receipt.id).reverse()]
    : [...entries].reverse();
  const labels = { unpaid: "Unpaid", part_paid: "Part paid", paid: "Paid", credit_owed: "Credit owed", not_recorded: "Payment history unconfirmed", voided: "Invoice voided" };
  const totals = receipt ? "" : `<section aria-label="Payment totals">
    <p>${escape(labels[summary.status])}</p>
    <p>Invoice total <strong>${money(summary.currency, summary.invoiceTotal)}</strong></p>
    ${summary.received === null ? "" : `<p>${summary.historyConfirmed ? "Net received" : "Recorded since tracking"} <strong>${money(summary.currency, summary.received)}</strong></p>`}
    ${summary.balanceDue === null ? "" : `<p>Balance due <strong>${money(summary.currency, summary.balanceDue)}</strong></p>`}
    ${summary.creditOwed === null ? "" : `<p>Credit owed <strong>${money(summary.currency, summary.creditOwed)}</strong></p>`}
  </section>`;
  const rows = exportEntries.map((entry) => `
    <tr><td>${escape(kindName[entry.kind])}<br>${escape(entry.date || entry.recordedAt?.slice(0, 10))}
      ${entry.kind === "receipt" ? `<br>Receipt ${escape(entry.id)}` : ""}
      <br>Invoice revision ${escape(entry.revisionNumber)}</td>
    <td>${escape(entry.payer)}${entry.method ? `<br>${escape(entry.method.replaceAll("_", " "))}` : ""}</td>
    <td>${entry.kind === "opening_confirmed" ? "" : money(summary.currency, entry.amount)}</td></tr>`).join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title>
    <style>${customerDocumentPrintCss}</style></head><body><main class="document">
    <header><div><h1>${title}</h1><p>Invoice ${escape(invoiceNumber)}</p></div>
    <p>${escape(defaultPayer)}</p></header>${totals}
    ${rows ? `<table><thead><tr><th scope="col">Entry</th><th scope="col">Payer and method</th><th scope="col">Amount</th></tr></thead><tbody>${rows}</tbody></table>` : "<p>No payment entries.</p>"}
    </main></body></html>`;
}

export async function renderCustomerPaymentPdf(history, options, { renderHtmlToPdf, tempDir = tmpdir() } = {}) {
  if (typeof renderHtmlToPdf !== "function") {
    throw new AuthError(503, "CUSTOMER_PAYMENT_PDF_UNAVAILABLE", "PDF generation is unavailable. Try again later.");
  }
  const html = customerPaymentExportHtml(history, options);
  await mkdir(tempDir, { recursive: true });
  const directory = await mkdtemp(join(tempDir, "customer-payment-"));
  try {
    const htmlPath = join(directory, "payment.html");
    const pdfPath = join(directory, "payment.pdf");
    await writeFile(htmlPath, html, { mode: 0o600 });
    await renderHtmlToPdf(htmlPath, pdfPath);
    const bytes = await readFile(pdfPath);
    if (bytes.subarray(0, 5).toString("ascii") !== "%PDF-") {
      throw new AuthError(503, "CUSTOMER_PAYMENT_PDF_INVALID", "PDF generation failed. Try again.");
    }
    const invoice = history.invoiceNumber.replace(/[^a-z0-9_-]+/gi, "-");
    const suffix = options.receiptId ? `receipt-${options.receiptId}` : "payment-statement";
    return { bytes, fileName: `${invoice}-${suffix}.pdf` };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
