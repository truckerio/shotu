import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { AuthError } from "../auth/errors.js";
import { workbookNumber, writeReportWorkbook } from "./report-workbook.js";

const known = (value) => value === null || value === undefined ? "Unknown" : String(value);
const escape = (value) => known(value).replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[character]));
const money = (value, currency) => value === null || value === undefined ? "Unknown" : `${currency || "Unknown currency"} ${value}`;
const costSource = (value) => ({ purchase_order: "Purchase order", invoice_line: "Invoice line", supplier_bill: "Supplier bill", manual: "Manual", unknown: "Unknown" }[value] || "Unknown");
const columns = ["Received (report timezone)", "Received at (UTC)", "Purchase order", "Supplier", "Receiving shop", "Part number", "Description", "Manufacturer", "Usable quantity", "Unit", "Held quantity", "Rejected quantity", "Not received quantity", "Currency", "Recorded unit cost", "Received purchase value", "Cost source", "Purchase order link", "Receipt link"];

function rowValues(row) {
  return [row.receivedDisplay, row.receivedAt, row.orderNumber, row.supplier?.name, row.receivingLocation?.name,
    row.part?.partNumber, row.part?.description, row.part?.manufacturer, row.usableQuantity,
    row.uomCode, row.heldQuantity, row.rejectedQuantity, row.shortageQuantity, row.currency,
    row.unitCost, row.receivedPurchaseValue, costSource(row.costSource),
    row.evidence?.find((item) => item.type === "purchase_order")?.href || "",
    row.evidence?.find((item) => item.type === "delivery")?.href || ""];
}

// Quoting alone does not prevent spreadsheet formulas in supplier/part text.
function csvCell(value) {
  const text = known(value);
  const safe = /^[\s\x00-\x1f]*[=+@-]/.test(text) || /^[\t\r\n]/.test(text) ? `'${text}` : text;
  return `"${safe.replaceAll('"', '""')}"`;
}

function metadata(result) {
  const scope = result.effectiveScope;
  return [["Report", result.title], ["Company", scope.company.name],
    ["Shops", scope.locations.map((location) => location.name).join("; ")],
    ["Period", `${scope.period.from} to ${scope.period.to}`],
    ["Date basis", `Received date (${scope.timezone})`],
    ["Generated at", result.sourceFreshness.asOfDisplay],
    ["Records", result.coverage.rowCount],
    ["Basis", "Purchase-order receipts only, at recorded prices for usable quantity. Direct receipts, card spending, delivery, tax and payments are not included."],
    ...(result.coverage.notices || []).map((notice) => ["Coverage", notice]),
    ...result.summaries.map((summary) => [summary.label, `${summary.currency ? `${summary.currency} ` : ""}${known(summary.value)} (${summary.status})`])];
}

function reportTable(result) {
  const trend = result.kind === "received_purchase_trend";
  const headings = trend ? ["Period", "Currency", "Received purchase value", "Contributing receipt lines"] : columns;
  const rows = trend ? result.rows.map((row) => [row.label, row.currency, row.value, row.evidenceIds?.length || 0]) : result.rows.map(rowValues);
  return { headings, rows, numericColumns: trend ? [2, 3] : [8, 10, 11, 12, 14, 15] };
}

export function reportCsv(result) {
  const { headings, rows } = reportTable(result);
  return "\uFEFF" + [...metadata(result), [], headings, ...rows]
    .map((row) => row.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

export function reportXlsx(result) {
  const { headings, rows, numericColumns } = reportTable(result);
  const filters = result.definition?.filters || {};
  const summary = [...metadata(result),
    ...(filters.currency ? [["Currency filter", filters.currency]] : []),
    ...(filters.catalogPartId ? [["Part filter", result.rows.find(row => row.part)?.part.partNumber || filters.catalogPartId]] : []),
    ...(filters.supplierId ? [["Supplier filter", result.options?.suppliers?.find(supplier => supplier.id === filters.supplierId)?.name || filters.supplierId]] : []),
    ...(filters.minUnitPrice != null ? [["Minimum unit cost", workbookNumber(filters.minUnitPrice)]] : []),
  ];
  return writeReportWorkbook(summary, [{ headings, rows: rows.map(row => row.map((value, index) => numericColumns.includes(index) ? workbookNumber(value) : value)) }]);
}

export function reportHtml(result) {
  const e = escape;
  const trend = result.kind === "received_purchase_trend";
  const headings = trend ? ["Period", "Received purchase value", "Contributing receipt lines"] : ["Received", "PO / supplier", "Shop", "Part", "Usable / unit", "Held / rejected / missing", "Recorded unit cost", "Received value"];
  const rows = result.rows.map((row) => trend
    ? `<tr><td>${e(row.label)}</td><td>${e(money(row.value, row.currency))}</td><td>${e(row.evidenceIds?.length || 0)}</td></tr>`
    : `<tr><td>${e(row.receivedDisplay)}</td><td>${e(row.orderNumber)}<small>${e(row.supplier?.name)}</small></td>
      <td>${e(row.receivingLocation?.name)}</td><td>${e(row.part?.partNumber)}<small>${e(row.part?.description)}</small><small>${e(row.part?.manufacturer)}</small></td>
      <td>${e(row.usableQuantity)} ${e(row.uomCode)}</td><td>${e(row.heldQuantity)} / ${e(row.rejectedQuantity)} / ${e(row.shortageQuantity)}</td>
      <td>${e(money(row.unitCost, row.currency))}</td><td>${e(money(row.receivedPurchaseValue, row.currency))}</td></tr>`);
  const note = trend ? `${e(result.rows.length)} periods from ${e(result.coverage.rowCount)} receipt lines.` : `All ${e(result.coverage.rowCount)} matching records.`;
  const lastRow = rows.pop() || `<tr><td colspan="${headings.length}">No matching received purchases.</td></tr>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${e(result.title)}</title><style>
    @page{size:A4 landscape;margin:12mm}*{box-sizing:border-box}body{font:10px/1.45 Arial,sans-serif;color:#172b4d;margin:0}
    h1{font-size:22px;margin:0 0 12px}dl{display:grid;grid-template-columns:90px 1fr;gap:3px 12px;margin:0 0 18px}dt{font-weight:bold}dd{margin:0;white-space:pre-wrap}
    table{border-collapse:collapse;width:100%;table-layout:fixed}th,td{text-align:left;vertical-align:top;padding:6px 5px;border-bottom:1px solid #d7dde5;overflow-wrap:anywhere;white-space:pre-wrap}
    th{font-size:9px;color:#52606d}thead{display:table-header-group}tr{break-inside:avoid}td small{display:block}tbody.closing{break-inside:avoid}.report-note{padding:14px 0 0;color:#52606d;border:0}
    </style></head><body><h1>${e(result.title)}</h1><dl>${metadata(result).map(([label, value]) => `<dt>${e(label)}</dt><dd>${e(value)}</dd>`).join("")}</dl>
    <table aria-label="Report records"><thead><tr>${headings.map((label) => `<th>${e(label)}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody><tbody class="closing">${lastRow}<tr><td class="report-note" colspan="${headings.length}">${note} Historical receipt evidence; not proof of payment or current supplier offers.</td></tr></tbody></table></body></html>`;
}

export async function renderReportPdf(result, { renderHtmlToPdf, tempDir = tmpdir() } = {}) {
  if (typeof renderHtmlToPdf !== "function") throw new AuthError(503, "REPORT_PDF_UNAVAILABLE", "Report PDF generation is unavailable. Try again later.");
  await mkdir(tempDir, { recursive: true });
  const directory = await mkdtemp(join(tempDir, "report-"));
  try {
    const htmlPath = join(directory, "report.html");
    const pdfPath = join(directory, "report.pdf");
    await writeFile(htmlPath, reportHtml(result), { mode: 0o600 });
    await renderHtmlToPdf(htmlPath, pdfPath);
    const bytes = await readFile(pdfPath);
    if (bytes.subarray(0, 5).toString("ascii") !== "%PDF-") throw new Error("Invalid report PDF");
    return bytes;
  } catch {
    throw new AuthError(503, "REPORT_PDF_UNAVAILABLE", "Report PDF generation failed. Try again later.");
  } finally { await rm(directory, { recursive: true, force: true }); }
}
