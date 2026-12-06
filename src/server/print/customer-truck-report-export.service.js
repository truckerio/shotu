import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AuthError } from "../auth/errors.js";

const value = (input, fallback = "Unknown") => input === null || input === undefined || input === "" ? fallback : String(input);
const escape = (input) => value(input).replace(/[&<>"']/g, (character) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
}[character]));
export function customerTruckReportTimeZone(value = "UTC") {
  try {
    if (typeof value !== "string" || value.length > 100) throw new Error("Invalid timezone");
    return new Intl.DateTimeFormat("en-US", { timeZone: value }).resolvedOptions().timeZone;
  } catch { throw new AuthError(400, "CUSTOMER_TRUCK_REPORT_TIMEZONE_INVALID", "The report timezone is invalid."); }
}

export function customerTruckReportHtml(report) {
  const timeZone = customerTruckReportTimeZone(report.coverage?.timeZone);
  const date = (input) => input ? new Date(input).toLocaleDateString("en-US", { timeZone, year: "numeric", month: "short", day: "numeric" }) : "Unknown date";
  const identity = [report.asset?.vinLast6 ? `VIN ending ${report.asset.vinLast6}` : null, report.asset?.plate].filter(Boolean).join(" · ");
  const rows = (report.history || []).map((entry) => {
    const mileage = entry.recordedMileage ? `${value(entry.recordedMileage.value)} ${value(entry.recordedMileage.unit, "mi")}` : "No mileage recorded";
    const items = [...(entry.parts || []), ...(entry.labor || [])];
    return `<section><h2>${escape(date(entry.completedAt))}</h2><p>${escape(entry.description)}</p><p class="meta">${escape(mileage)}</p>${items.length ? `<ul>${items.map((item) => `<li>${escape(item.description)} — ${escape(item.quantity)} ${escape(item.unit)}</li>`).join("")}</ul>` : ""}${entry.invoice ? `<p class="meta">Invoice ${escape(entry.invoice.number)} · issued ${escape(date(entry.invoice.issuedAt))}</p>` : ""}</section>`;
  }).join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escape(report.asset?.label)} service report</title><style>
    @page{size:letter;margin:16mm}*{box-sizing:border-box}body{font:11px/1.5 Arial,sans-serif;color:#172b4d;margin:0}h1{font-size:24px;margin:0 0 3px}h2{font-size:14px;margin:0 0 4px}header{border-bottom:2px solid #172b4d;padding-bottom:12px;margin-bottom:14px}.meta,footer{color:#52606d}section{break-inside:avoid;border-bottom:1px solid #d7dde5;padding:10px 0}section p{margin:3px 0}ul{margin:5px 0 0;padding-left:18px}footer{margin-top:14px}
    </style></head><body><header><h1>${escape(report.asset?.label)}</h1><div>${escape(report.asset?.type)}${identity ? ` · ${escape(identity)}` : ""}</div><div class="meta">Generated ${escape(date(report.coverage?.asOf))}</div></header><h2>Current repair</h2><p>${escape(report.currentRepair?.status)}</p><h2>Completed service history</h2>${rows || "<p>No completed services are available in this report scope.</p>"}<footer>${escape(report.coverage?.notice)}</footer></body></html>`;
}

export async function renderCustomerTruckReportPdf(report, { renderHtmlToPdf, tempDir = tmpdir() } = {}) {
  if (typeof renderHtmlToPdf !== "function") throw new AuthError(503, "CUSTOMER_TRUCK_REPORT_PDF_UNAVAILABLE", "Report PDF generation is unavailable. Try again later.");
  await mkdir(tempDir, { recursive: true });
  const directory = await mkdtemp(join(tempDir, "customer-truck-report-"));
  try {
    const htmlPath = join(directory, "report.html");
    const pdfPath = join(directory, "report.pdf");
    await writeFile(htmlPath, customerTruckReportHtml(report), { mode: 0o600 });
    await renderHtmlToPdf(htmlPath, pdfPath);
    const bytes = await readFile(pdfPath);
    if (bytes.subarray(0, 5).toString("ascii") !== "%PDF-") throw new Error("Invalid PDF");
    const label = String(report.asset?.label || "unit").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "") || "unit";
    return { bytes, fileName: `${label}-service-report.pdf` };
  } catch (error) {
    if (error instanceof AuthError) throw error;
    throw new AuthError(503, "CUSTOMER_TRUCK_REPORT_PDF_UNAVAILABLE", "Report PDF generation failed. Try again later.");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
