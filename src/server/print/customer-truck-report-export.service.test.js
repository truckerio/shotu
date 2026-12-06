import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  customerTruckReportHtml,
  customerTruckReportTimeZone,
  renderCustomerTruckReportPdf,
} from "./customer-truck-report-export.service.js";

const report = () => ({
  asset: { label: "Truck <204>", type: "Truck", vinLast6: "123456", plate: "QA-204" },
  currentRepair: { status: "In progress", updatedAt: "2026-11-30T10:00:00.000Z" },
  coverage: {
    asOf: "2026-11-30T12:00:00.000Z",
    scope: "completed_native_workorders",
    notice: "Completed services recorded by this shop only.",
    hasMore: false,
    nextCursor: null,
  },
  history: [{
    serviceId: "service-1",
    completedAt: "2026-11-29T10:00:00.000Z",
    recordedMileage: { value: "123456", unit: "mi", recordedAt: "2026-11-29T09:00:00.000Z" },
    description: "Fuel filters <replaced>",
    parts: [{ description: "Fuel filter", quantity: "2", unit: "ea" }],
    labor: [{ description: "Filter service", quantity: "1.5", unit: "hr" }],
    invoice: { number: "INV-204", issuedAt: "2026-11-29T11:00:00.000Z" },
  }],
});

test("truck report PDF HTML escapes public fields and contains no private sentinel fields", () => {
  const value = report();
  value.internalNotes = "PRIVATE-INTERNAL-NOTES";
  value.history[0].supplierCost = "PRIVATE-SUPPLIER-COST";
  value.history[0].chat = "PRIVATE-CHAT";
  const html = customerTruckReportHtml(value);
  assert.match(html, /Truck &lt;204&gt;/);
  assert.match(html, /Fuel filters &lt;replaced&gt;/);
  assert.match(html, /INV-204/);
  assert.doesNotMatch(html, /PRIVATE-/);
});

test("truck report PDF uses a private temporary file and removes it", async () => {
  const root = await mkdtemp(join(tmpdir(), "truck-report-test-"));
  try {
    const result = await renderCustomerTruckReportPdf(report(), {
      tempDir: root,
      renderHtmlToPdf: async (htmlPath, pdfPath) => {
        assert.match(await readFile(htmlPath, "utf8"), /Completed services recorded/);
        await writeFile(pdfPath, "%PDF-1.7\ntruck report");
      },
    });
    assert.match(result.bytes.toString(), /^%PDF-/);
    assert.equal(result.fileName, "Truck-204-service-report.pdf");
    assert.deepEqual(await readdir(root), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('report PDF uses the requested display timezone across midnight', () => {
  const value = report();
  value.coverage.asOf = '2026-12-01T01:00:00.000Z';
  value.coverage.timeZone = 'America/Los_Angeles';
  value.history[0].completedAt = '2026-12-01T00:30:00.000Z';
  const html = customerTruckReportHtml(value);
  assert.match(html, /Generated Nov 30, 2026/);
  assert.doesNotMatch(html, /Dec 1, 2026/);
});


test('report timezone accepts IANA zones and rejects unsupported or oversized values', () => {
  assert.equal(customerTruckReportTimeZone('America/Los_Angeles'), 'America/Los_Angeles');
  assert.equal(customerTruckReportTimeZone(), 'UTC');
  for (const value of ['Moon/Shop', 'x'.repeat(101), {}]) {
    assert.throws(() => customerTruckReportTimeZone(value), error => error.statusCode === 400);
  }
});
