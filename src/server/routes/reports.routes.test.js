import assert from "node:assert/strict";
import test from "node:test";
import ExcelJS from "exceljs";
import { AuthError } from "../auth/errors.js";
import { InventoryError } from "../modules/inventory/inventory.errors.js";
import { handleReportsApi } from "./reports.routes.js";

const hash = "a".repeat(64);
const definition = { version: 1, companyId: "company", locationIds: ["shop"] };
const context = { actor: { id: "office" } };
function harness(path, input, method = "POST") {
  const result = { headers: {}, status: null, body: null };
  const res = { setHeader(name, value) { result.headers[name] = value; },
    writeHead(status, headers) { result.status = status; Object.assign(result.headers, headers); },
    end(bytes) { result.body = bytes; } };
  return { req: { method }, res, url: new URL(`http://localhost/api/office/reports/${path}`),
    helpers: { requestContext: context, readBody: async () => input,
      sendJson(_res, status, body) { result.status = status; result.body = body; } }, result };
}
function report() {
  return { title: "Received purchases", export: { contentHash: hash },
    effectiveScope: { company: { name: "QA" }, locations: [{ name: "QA shop" }],
      period: { from: "2026-11-01", to: "2026-11-29" }, timezone: "UTC" },
    sourceFreshness: { asOf: "2026-11-29T20:00:00Z" }, coverage: { rowCount: 150, notices: [] }, summaries: [],
    rows: Array.from({ length: 150 }, (_, index) => ({ part: { partNumber: `ROW-${index}` },
      supplier: {}, receivingLocation: {}, receivedPurchaseValue: null })) };
}
async function route(h, dependencies) { return handleReportsApi(h.req, h.res, h.url, h.helpers, dependencies); }

test("run and Ask keep authenticated context and the shared report boundary", async () => {
  const r = report();
  const run = harness("run", definition);
  assert.equal(await route(run, { runReport: async (input, actor) => {
    assert.equal(input, definition); assert.equal(actor, context); return r;
  } }), true);
  assert.equal(run.result.body, r);
  assert.equal(run.result.headers["cache-control"], "private, no-store");
  const ask = harness("ask", { question: "Show received purchases", definition });
  await route(ask, { askReport: async (input, actor) => {
    assert.equal(actor, context); assert.equal(input.definition, definition); return { state: "complete", result: r };
  } });
  assert.equal(ask.result.body.result, r);
});

test("CSV export reauthorizes, requests the full dataset and includes rows beyond the displayed page", async () => {
  const h = harness("export", { definition, expectedContentHash: hash, format: "csv" });
  await route(h, { runReport: async (input, actor, options) => {
    assert.equal(input, definition); assert.equal(actor, context); assert.equal(options.fullExport, true); return report();
  } });
  assert.equal(h.result.status, 200);
  assert.match(h.result.headers["content-type"], /^text\/csv/);
  assert.equal(h.result.headers["x-content-type-options"], "nosniff");
  assert.equal(h.result.headers["cache-control"], "private, no-store");
  assert.ok(h.result.body.toString("utf8").includes("ROW-149"));
});

test("PDF export renders only the current authorized result after hash validation", async () => {
  const h = harness("export", { definition, expectedContentHash: hash, format: "pdf" });
  const r = report();
  await route(h, { runReport: async () => r, renderPdf: async (input) => {
    assert.equal(input, r); return Buffer.from("%PDF-1.7\n%%EOF");
  } });
  assert.equal(h.result.status, 200);
  assert.equal(h.result.headers["content-type"], "application/pdf");
  assert.match(h.result.body.toString(), /^%PDF-/);
});

test("Excel exports the full filtered result as a two-sheet workbook", async () => {
  const r = report();
  r.rows[0] = { part: { partNumber: "00123", description: "=1+1" }, unitCost: "18.2500",
    receivedDisplay: "2026-11-15 23:59:59 -08:00", receivedAt: "2026-11-16T07:59:59.000Z" };
  const h = harness("export", { definition, expectedContentHash: hash, format: "xlsx" });
  await route(h, { runReport: async (input, actor, options) => {
    assert.equal(input, definition); assert.equal(actor, context); assert.equal(options.fullExport, true);
    return r;
  } });
  assert.equal(h.result.status, 200);
  assert.equal(h.result.headers["content-type"], "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  assert.match(h.result.headers["content-disposition"], /\.xlsx"$/);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(h.result.body);
  assert.deepEqual(workbook.worksheets.map(sheet => sheet.name), ["Summary", "Details"]);
  const details = workbook.getWorksheet("Details");
  assert.equal(details.getCell("A2").value, r.rows[0].receivedDisplay);
  assert.equal(details.getCell("F2").value, "00123");
  assert.equal(details.getCell("G2").value, "=1+1");
  assert.equal(details.getCell("O2").value, 18.25);
  assert.equal(details.getCell("F151").value, "ROW-149");
});

test("stale or revoked exports fail before any bytes or PDF rendering", async () => {
  for (const [format, revoked] of [["pdf", false], ["pdf", true], ["xlsx", false], ["xlsx", true]]) {
    const h = harness("export", { definition, expectedContentHash: "b".repeat(64), format });
    let rendered = false;
    await assert.rejects(route(h, { runReport: async () => {
      if (revoked) throw new AuthError(403, "PERMISSION_DENIED", "Permission denied.");
      return report();
    }, renderPdf: async () => { rendered = true; } }), (error) => error.statusCode === (revoked ? 403 : 409));
    assert.equal(rendered, false);
    assert.equal(h.result.body, null);
  }
});

test("invalid export shape is rejected before reading financial data", async () => {
  const h = harness("export", { definition, expectedContentHash: hash, format: "html", unsafe: true });
  let called = false;
  await route(h, { runReport: async () => { called = true; } });
  assert.equal(h.result.status, 400); assert.equal(called, false);
  assert.equal(h.result.body.code, "REPORT_REQUEST_INVALID");
});

test("provider unavailability remains a retryable 503 at the HTTP route boundary", async () => {
  const h = harness("ask", { definition, question: "Show purchases" });
  await route(h, { askReport: async () => { throw new InventoryError("Ask is not configured.", { statusCode: 503, code: "REPORT_ASK_NOT_CONFIGURED", retryable: true }); } });
  assert.equal(h.result.status, 503);
  assert.equal(h.result.body.code, "REPORT_ASK_NOT_CONFIGURED");
  assert.equal(h.result.body.retryable, true);
});

test("unrelated and unsupported methods do not consume request bodies", async () => {
  for (const [path, method] of [["unknown", "POST"], ["run", "GET"]]) {
    const h = harness(path, {}, method);
    h.helpers.readBody = async () => { throw new Error("must not read"); };
    assert.equal(await route(h), false);
  }
});

test("attention reports reject invalid thresholds, payment terms, timezones and unsupported filters before access", async () => {
  const scope = { companyId: "11111111-1111-4111-8111-111111111111", locationId: "22222222-2222-4222-8222-222222222222", timezone: "America/Los_Angeles" };
  for (const input of [
    {metric:"low_stock",threshold:-1}, {metric:"low_stock",threshold:0.0001},
    {metric:"low_stock",threshold:"5"}, {metric:"low_stock",netDays:30},
    {metric:"overdue_invoices",netDays:1.5}, {metric:"overdue_invoices",netDays:3651},
    {metric:"overdue_invoices",timezone:"unknown"}, {metric:"overdue_invoices",customer:"all"},
  ]) {
    const h = harness("attention", {...scope,...input});
    assert.equal(await handleReportsApi(h.req,h.res,h.url,h.helpers),true);
    assert.equal(h.result.status,400);
  }
});
