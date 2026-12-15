import assert from "node:assert/strict";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { buildSync } from "esbuild";
import { chromium } from "playwright";

const { outputFiles } = buildSync({
  stdin: { contents: `import React from 'react';import {createRoot} from 'react-dom/client';
    import '../../components/forms/legacy-form-controls.css';
    import '../../components/workorders/legacy-mobile-parts-controls.css';
    import {InventoryReports} from './InventoryReports.jsx';
    const locations=[{id:'first',name:'First shop'},{id:'second',name:'Second shop'}];
    createRoot(document.getElementById('standalone')).render(<InventoryReports locations={locations}/>);
    createRoot(document.getElementById('embedded')).render(<InventoryReports embedded locations={locations} locationId="second"/>);
    createRoot(document.getElementById('scoped')).render(<InventoryReports embedded locations={locations} locationId="second" period={{from:'2026-11-01',to:'2026-11-30'}} timezone="America/Los_Angeles"/>);`,
  resolveDir: fileURLToPath(new URL(".", import.meta.url)), loader: "jsx" },
  bundle: true, write: false, outfile: "/virtual/app.js", platform: "browser", format: "esm",
  jsx: "automatic", logLevel: "silent", define: { "process.env.NODE_ENV": '"test"' },
});

let server, browser, base;
const report = {
  locationName: "Second shop",
  openPurchaseOrders: { items: [{ order_id: "po-1", number: "PO-1", supplier_name: "QA supplier", status: "approved" }] },
  receiptBatches: { items: [{ delivery_id: "receipt-1", reference: "REC-1", supplier_name: "QA supplier", known_cost_lines: 1, unknown_cost_lines: 0, known_cost_total: "12.00", currency: "USD" }] },
  tasks: { items: [{ task_id: "task-1", part_number: "TASK-1", kind: "count", status: "open", reason: "Check count" }], summary: [{ count: 1, open_exception_count: 1 }] },
  noPo: { items: [], trend: [] }, commitments: [], transfers: [], bills: [],
  custody: { summary: { awaiting_handoff: 0 }, items: [] }, costCoverage: { receipt_lines: 1, unknown_cost_lines: 0 },
};
const stock = { items: [{ id: "stock-1", part_number: "PART-100", description: "Distinct stock description", uom_code: "ea", physical_on_hand: 4, held_quantity: 0, quantity_reserved: 1, available: 3, used_last_30_days: 2 }], page: 1, pageCount: 1 };
const reconciliation = { items: [{ id: "recon-1", part_number: "PART-100", description: "Distinct stock description", uom_code: "ea", quantity_delta: 0, reserved_delta: 0 }], page: 1, pageCount: 1 };

before(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname.startsWith("/api/")) {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(url.searchParams.get("section") === "stock" ? stock : url.searchParams.get("section") === "reconciliation" ? reconciliation : report));
      return;
    }
    const asset = outputFiles.find((file) => url.pathname === `/${file.path.split("/").at(-1)}`);
    res.setHeader("content-type", asset ? (url.pathname.endsWith(".css") ? "text/css" : "text/javascript") : "text/html");
    res.end(asset?.contents || '<html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app.css"></head><body><div id="standalone"></div><hr><div id="embedded"></div><hr><div id="scoped"></div><script type="module" src="/app.js"></script></body></html>');
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ headless: true });
});
after(async () => { await browser?.close(); await new Promise((resolve) => server?.close(resolve)); });

test("embedded stock report does not add a second shop selector", async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(4000);
  try {
    await page.goto(`${base}/?reportLocation=first`);
    await page.locator("#embedded").getByRole("heading", { name: "Stock and usage", exact: true }).waitFor();
    assert.equal(await page.locator("#embedded .inventory-workflow-toolbar > label").count(), 0, "the embedded report must not duplicate the Reports shop selector");
    assert.equal(await page.locator("#standalone .inventory-workflow-toolbar > label").count(), 1, "standalone reports retain their shop selector");
  } finally { await page.close(); }
});

test("stock report keeps support work closed until requested", async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(4000);
  try {
    await page.goto(`${base}/?reportLocation=first`);
    const embedded = page.locator("#embedded");
    await embedded.getByRole("heading", { name: "Stock and usage", exact: true }).waitFor();
    for (const name of ["Reconciliation", "Latest receipts and costs", "Open tasks and exceptions", "No-PO compliance", "Open purchasing commitments", "Transfers", "Removed parts / custody", "Supplier money outstanding", "About this stock report"]) {
      const details = embedded.locator("details").filter({ has: page.getByText(name, { exact: false }) }).first();
      assert.equal(await details.getAttribute("open"), null, `${name} should be closed initially`);
    }
    assert.equal(await embedded.locator('[aria-label="Reconciliation status"]').count(), 0, "closed reconciliation must not mount its virtual collection");
    await embedded.locator("details").first().locator("summary").click();
    await embedded.getByRole("grid", { name: "Reconciliation status", exact: true }).waitFor();
  } finally { await page.close(); }
});

test("stock part numbers and descriptions have distinct visible rows", async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(4000);
  try {
    await page.goto(`${base}/?reportLocation=first`);
    const embedded = page.locator("#embedded");
    await embedded.getByRole("heading", { name: "Stock and usage", exact: true }).waitFor();
    const stockCell = embedded.locator('[aria-label="Stock and usage"] strong').filter({ hasText: "PART-100" }).locator("..");
    assert.equal(await stockCell.locator("strong").innerText(), "PART-100");
    assert.equal(await stockCell.locator("small").innerText(), "Distinct stock description");
    const geometry = await stockCell.evaluate((cell) => { const number = cell.querySelector("strong").getBoundingClientRect(); const description = cell.querySelector("small").getBoundingClientRect(); return { numberBottom: number.bottom, descriptionTop: description.top }; });
    assert.ok(geometry.descriptionTop >= geometry.numberBottom, "the description must sit below the part number rather than run into it");
  } finally { await page.close(); }
});

test("phone stock actions share one compact row", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await page.goto(`${base}/?reportLocation=first`);
    const embedded = page.locator("#embedded");
    const refresh = await embedded.getByRole("button", { name: "Refresh", exact: true }).boundingBox();
    const download = await embedded.getByRole("button", { name: "Export loaded report window", exact: true }).boundingBox();
    assert.ok(Math.abs(refresh.y - download.y) < 2, "Refresh and export remain beside each other on phones");
    assert.ok(refresh.height >= 44 && download.height >= 44, "Both actions retain accessible touch targets");
  } finally { await page.close(); }
});

test("About preserves the definition of tracked stock", async () => {
  const page = await browser.newPage();
  try {
    await page.goto(`${base}/?reportLocation=first`);
    const about = page.locator("#embedded details").filter({ has: page.getByText("About this stock report", { exact: true }) });
    await about.locator("summary").click();
    assert.match(await about.innerText(), /Tracked stock includes goods held for inspection or with a repair provider\. In-transit stock is shown separately\./);
  } finally { await page.close(); }
});

test("commitment disclosure retains its simple label even for one order", async () => {
  const page = await browser.newPage();
  try {
    await page.goto(`${base}/?reportLocation=first`);
    const label = page.locator("#embedded summary").filter({ hasText: "Open purchasing commitments" });
    assert.equal((await label.innerText()).trim(), "Open purchasing commitments");
  } finally { await page.close(); }
});

test("scoped Stock uses the same period label in table headers and phone cells", async () => {
  const page = await browser.newPage();
  try {
    await page.goto(`${base}/?reportLocation=first`);
    const scoped = page.locator("#scoped");
    await scoped.getByRole("grid", { name: "Stock and usage", exact: true }).waitFor();
    assert.equal(await scoped.getByRole("columnheader", { name: "Stock issues (period)", exact: true }).count(), 1);
    assert.equal(await scoped.getByText("Stock issues (period)", { exact: true }).count() >= 1, true);
    assert.equal(await page.locator("#standalone").getByRole("columnheader", { name: "Used (30 days)", exact: true }).count(), 1);
  } finally { await page.close(); }
});

test("closed stock sections expose task and receipt cost facts", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await page.goto(base);
    const report = page.locator('#embedded');
    await report.getByText('Open tasks and exceptions', { exact: false }).waitFor();
    const overview=report.locator('.stock-report-overview');
    assert.match(await overview.innerText(), /Open tasks\s+1[\s\S]*Exceptions\s+1/);
    assert.match(await report.locator('summary').filter({ hasText: 'Open tasks and exceptions' }).innerText(), /1 open.*1 exceptions/);
    assert.match(await report.locator('summary').filter({ hasText: 'Latest receipts and costs' }).innerText(), /0 unknown.*1 receipt lines/);
  } finally { await page.close(); }
});
