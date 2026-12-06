import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { reportCsv, reportHtml, renderReportPdf } from "./report-export.service.js";

function fixture() {
  return { title: "Received purchases", effectiveScope: { company: { name: "QA company" },
    locations: [{ name: "QA shop" }], period: { from: "2026-11-01", to: "2026-11-29" }, timezone: "America/Los_Angeles" },
  sourceFreshness: { asOf: "2026-11-29T20:00:00Z" }, coverage: { rowCount: 1, notices: ["Delivery and tax excluded."] },
  summaries: [{ label: "Received purchase value", currency: "USD", value: "150.01", status: "partial" }],
  rows: [{ receivedAt: "2026-11-29T10:00:00Z", orderNumber: "PO-QA", supplier: { name: '  =HYPERLINK("unsafe")' },
    receivingLocation: { name: "QA shop" }, part: { partNumber: "FILTER-1", description: '<script>alert("x")</script>\nFilter, new', manufacturer: "QA brand" },
    usableQuantity: "2.000", heldQuantity: "1.000", rejectedQuantity: "0.000", shortageQuantity: "0.000", uomCode: "ea", currency: "USD", unitCost: "75.0050", receivedPurchaseValue: "150.01", costSource: "purchase_order", evidence: [] }] };
}

test("complete CSV keeps source decimals, honest coverage, scoped metadata and safe spreadsheet text", () => {
  const report = fixture();
  report.rows.push({ ...report.rows[0], currency: null, unitCost: null, receivedPurchaseValue: null,
    supplier: { name: "\t+SUM(1,2)" }, part: { partNumber: "UNKNOWN-PRICE" } });
  report.coverage.rowCount = 2;
  const csv = reportCsv(report);
  assert.ok(csv.startsWith("\uFEFF"));
  assert.ok(csv.includes('"\'  =HYPERLINK(""unsafe"")"'));
  assert.ok(csv.includes('"\'\t+SUM(1,2)"'));
  assert.ok(csv.includes('"75.0050","150.01"'));
  assert.ok(csv.includes('"Unknown","Unknown","Unknown"'));
  assert.ok(csv.includes("America/Los_Angeles"));
  assert.ok(csv.includes("Delivery and tax excluded."));
  assert.ok(csv.includes("Purchase-order receipts only"));
  assert.ok(csv.includes("UNKNOWN-PRICE"));
});

test("PDF HTML escapes source text and keeps full rows and exact prices", () => {
  const report = fixture();
  report.rows = Array.from({ length: 101 }, (_, index) => ({ ...report.rows[0], part: { ...report.rows[0].part, partNumber: `ROW-${index}` } }));
  report.coverage.rowCount = 101;
  const html = reportHtml(report);
  assert.ok(html.includes("ROW-100"), "export cannot stop at the UI page size");
  assert.ok(html.includes("USD 75.0050"));
  assert.ok(html.includes("All 101 matching records"));
  assert.ok(html.includes("&lt;script&gt;"));
  assert.ok(!html.includes('<script>alert("x")</script>'));
  assert.ok(html.includes("thead{display:table-header-group}"));
});

test("trend exports show grouped period values rather than unknown purchase-line fields", () => {
  const report = fixture();
  report.kind = "received_purchase_trend";
  report.rows = [{ key: "2026-11", label: "November 2026", currency: "USD", value: "150.01", evidenceIds: ["line-1", "line-2"] }];
  report.coverage.rowCount = 2;
  const csv = reportCsv(report);
  const html = reportHtml(report);
  assert.ok(csv.includes('"Period","Currency","Received purchase value"'));
  assert.ok(csv.includes('"November 2026","USD","150.01"'));
  assert.ok(html.includes("November 2026"));
  assert.ok(html.includes("USD 150.01"));
  assert.ok(!html.includes("All 2 matching records"), "two receipt lines produce one displayed period, not two rows");
});

test("PDF generation uses a private temporary document and removes files on success and failure", async () => {
  const directory = await mkdtemp(join(tmpdir(), "report-export-test-"));
  try {
    const bytes = await renderReportPdf(fixture(), { tempDir: directory, renderHtmlToPdf: async (htmlPath, pdfPath) => {
      assert.equal((await stat(htmlPath)).mode & 0o777, 0o600);
      assert.match(await readFile(htmlPath, "utf8"), /QA company/);
      await writeFile(pdfPath, "%PDF-1.7\n%%EOF");
    } });
    assert.match(bytes.toString(), /^%PDF-/);
    assert.deepEqual(await readdir(directory), []);
    await assert.rejects(renderReportPdf(fixture(), { tempDir: directory, renderHtmlToPdf: async () => { throw new Error("private provider details"); } }),
      (error) => error.statusCode === 503 && !error.message.includes("private provider"));
    assert.deepEqual(await readdir(directory), []);
    await assert.rejects(renderReportPdf(fixture(), { tempDir: directory, renderHtmlToPdf: async (_, pdfPath) => writeFile(pdfPath, "not a PDF") }),
      (error) => error.code === "REPORT_PDF_UNAVAILABLE");
    assert.deepEqual(await readdir(directory), []);
  } finally { await rm(directory, { recursive: true, force: true }); }
});


test("receipt exports display the report timezone and retain a labeled UTC CSV audit timestamp", () => {
  const report = fixture();
  report.sourceFreshness.asOf = "2026-11-30T03:30:00.000Z";
  report.sourceFreshness.asOfDisplay = "2026-11-29 19:30:00 GMT-08:00";
  report.rows[0].receivedAt = "2026-11-30T02:00:00.000Z";
  report.rows[0].receivedDisplay = "2026-11-29 18:00:00 GMT-08:00";
  const csv = reportCsv(report);
  const html = reportHtml(report);
  assert.ok(csv.includes('"Received (report timezone)","Received at (UTC)"'));
  assert.ok(csv.includes('"2026-11-29 18:00:00 GMT-08:00","2026-11-30T02:00:00.000Z"'));
  assert.ok(html.includes("2026-11-29 18:00:00 GMT-08:00"));
  assert.ok(html.includes("2026-11-29 19:30:00 GMT-08:00"));
  assert.ok(!html.includes("2026-11-30T02:00:00.000Z"));
});

// Exercise the same headless Chrome printing path as server.js, not an HTML mock.
test("rendered receipt reports keep the closing note with a record and retain every row", async (t) => {
  const { execFileSync } = await import("node:child_process");
  const { existsSync } = await import("node:fs");
  const { pathToFileURL } = await import("node:url");
  const chrome = process.env.CHROME_PATH || (process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "google-chrome");
  try { execFileSync(chrome, ["--version"], { stdio: "ignore" }); execFileSync("pdftotext", ["-v"], { stdio: "ignore" }); }
  catch { t.skip("Chrome and Poppler pdftotext are required for rendered PDF coverage"); return; }
  const dir = await mkdtemp(join(tmpdir(), "report-pagination-"));
  try {
    const base = fixture();
    base.effectiveScope.company.name = "DEMO — Shop workflow";
    base.effectiveScope.locations = [{ name: "DEMO — Chino shop" }];
    base.sourceFreshness.asOfDisplay = "2026-12-06 12:58:09 -08:00";
    base.coverage.notices = [];
    base.summaries = [{ label: "Received purchase value", currency: "USD", value: "2174.00", status: "known" }];
    for (const count of [9, 30]) {
      const report = structuredClone(base);
      report.coverage.rowCount = count;
      report.rows = Array.from({ length: count }, (_, i) => ({ ...base.rows[0],
        receivedDisplay: "2026-12-06 12:46:50 -08:00", orderNumber: "PO-2777DD6A",
        supplier: { name: "DEMO Fleet Parts Supply" }, receivingLocation: { name: "DEMO — Chino shop" },
        part: { partNumber: `ROW-${String(i).padStart(3, "0")}`, description: count === 30 && i === 5 ? `${"long description ".repeat(150)}END-LONG-CONTENT` : i % 3 === 0 ? "DEMO ONLY — Commercial tire" : "DEMO ONLY — Fuel filter", manufacturer: "" },
      }));
      const bytes = await renderReportPdf(report, { tempDir: dir, renderHtmlToPdf: async (html, pdf) => {
        execFileSync(chrome, ["--headless=new", "--no-sandbox", "--disable-gpu", "--disable-extensions", "--disable-background-networking", "--disable-component-update", "--disable-dev-shm-usage", "--disable-sync", "--noerrdialogs", "--no-first-run", "--no-default-browser-check", "--run-all-compositor-stages-before-draw", "--print-to-pdf-no-header", "--no-pdf-header-footer", `--user-data-dir=${join(dir, `profile-${count}`)}`, `--print-to-pdf=${pdf}`, pathToFileURL(html).href], { stdio: "ignore", timeout: 30000 });
        assert.ok(existsSync(pdf));
      } });
      const pdf = join(dir, `${count}.pdf`);
      await writeFile(pdf, bytes);
      const pages = execFileSync("pdftotext", ["-layout", pdf, "-"], { encoding: "utf8" }).split("\f").filter((page) => page.trim());
      for (let i = 0; i < count; i++) assert.equal((pages.join("\n").match(new RegExp(`ROW-${String(i).padStart(3, "0")}\\b`, "g")) || []).length, 1, `row ${i} appears exactly once`);
      if (count === 30) {
        assert.match(pages.join("\n"), /END-LONG-CONTENT/);
        assert.ok(pages.filter((page) => page.includes("PO / supplier")).length >= 2, "table headers repeat on later pages");
      }
      assert.match(pages.at(-1), new RegExp(`ROW-${String(count - 1).padStart(3, "0")}\\b`), "last page must contain the final record");
      assert.match(pages.at(-1), new RegExp(`All ${count} matching records`));
      if (count === 9) assert.equal(pages.length, 1, "nine-row report should fit on one page");
      if (count === 30) assert.ok(pages.length > 1, "larger report must exercise multi-page printing");
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});
