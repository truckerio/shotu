import { invoiceDraftSchema } from "./invoice-extraction.schemas.js";
import { reconciliationWarnings } from "./invoice-extraction.learning.js";

// PDFium preserves row order but collapses column spacing. Only use a complete,
// unambiguous single-page table with explicit labels and reconciling amounts.
export function nativeTableDraft(native) {
  if (native?.pageCount !== 1) return null;
  const rows = native.text.split(/[\r\n]+/).map(row => row.trim().replace(/\s+/g, " ")).filter(Boolean);
  if (rows.some(row => row.length > 1200 || /credit memo/i.test(row))) return null;
  function unique(pattern) {
    const matches = rows.filter(row => pattern.test(row));
    return matches.length === 1 ? matches[0].match(pattern) : null;
  }
  const invoice = unique(/^invoice (?:number|no\.?|#):? (\S+)$/i);
  const header = unique(/^part (?:number|no\.?) description (?:qty|quantity) (?:unit )?price amount$/i);
  const subtotal = unique(/^sub ?total:? \$?(\d+\.\d{2})$/i);
  const total = unique(/^(?:invoice )?total:? (?:([A-Z]{3}) )?\$?(\d+\.\d{2})$/i);
  if (!invoice || !header || !subtotal || !total) return null;
  const body = rows.slice(rows.indexOf(header[0]) + 1, rows.indexOf(subtotal[0]));
  if (!body.length || rows.indexOf(total[0]) <= rows.indexOf(subtotal[0])) return null;
  const currency = unique(/^currency:? ([A-Z]{3})$/i)?.[1]?.toUpperCase();
  if (currency && total[1] && currency !== total[1].toUpperCase()) return null;
  const field = value => ({
    value, confidence: value === "" || value === null ? 0 : 75,
    evidence: value === "" || value === null ? "Not read" : "Native PDF text",
  });
  const lines = [];
  for (const row of body) {
    const cells = row.match(/^(\S+) (.+) (\d+(?:\.\d+)?) \$?(\d+\.\d{2,4}) \$?(\d+\.\d{2})$/);
    if (!cells) return null;
    const [, part, description, quantity, price, amount] = cells;
    if (+quantity <= 0 || Math.abs(quantity * price - amount) > 0.01) return null;
    lines.push({
      id: `line-${lines.length + 1}`, partNumber: field(part), description: field(description),
      quantity: field(+quantity), unitOfMeasure: field(""), unitPrice: field(+price), lineTotal: field(+amount),
    });
  }
  const tax = unique(/^(?:sales )?tax:? \$?(\d+\.\d{2})$/i);
  const shipping = unique(/^shipping:? \$?(\d+\.\d{2})$/i);
  if (!tax || !shipping) return null;
  const result = invoiceDraftSchema.safeParse({
    documentType: field("invoice"), vendorName: field(rows[0].match(/^(.+) invoice$/i)?.[1] || ""),
    vendorAccount: field(""), invoiceNumber: field(invoice[1]),
    invoiceDate: field(unique(/^invoice date:? (\S+)$/i)?.[1] || ""),
    purchaseOrderNumber: field(unique(/^(?:purchase order|po)(?: number| #)?:? (\S+)$/i)?.[1] || ""),
    currency: field(currency || total[1]?.toUpperCase() || ""), subtotal: field(+subtotal[1]),
    tax: field(+tax[1]), shipping: field(+shipping[1]),
    total: field(+total[2]), lines, warnings: ["Remote extraction was unavailable. Review the values read from PDF text."],
  });
  return result.success && !reconciliationWarnings(result.data).length ? result.data : null;
}
