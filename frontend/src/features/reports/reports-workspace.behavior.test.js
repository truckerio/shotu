import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import { chromium } from "playwright";

const { outputFiles } = buildSync({ stdin: { contents: `
  import React,{useState,useEffect} from 'react';import {createRoot} from 'react-dom/client';
  import {ReportsWorkspace} from './ReportsWorkspace.jsx';
  const shops=[{id:'first',name:'First shop',companyId:'company'},{id:'second',name:'Second shop',companyId:'company'}];
  function App(){
    const delayed=location.search.includes('delayed=1');
    const [locations,setLocations]=useState(delayed||location.search.includes('async=1')?[]:shops);
    const [shopStatus,setShopStatus]=useState(delayed?'loading':'ready');
    window.resolveShops=(status='ready')=>{setLocations(status==='ready'?shops:[]);setShopStatus(status)};
    useEffect(()=>{if(!delayed&&!locations.length)setTimeout(()=>setLocations(shops),25)},[]);
    return <ReportsWorkspace locations={locations} shopStatus={shopStatus} retryShops={()=>window.resolveShops()}/>};
  createRoot(document.getElementById('root')).render(<App/>);`,
  resolveDir: fileURLToPath(new URL(".", import.meta.url)), loader: "jsx" }, bundle: true, write: false,
  outfile: "/virtual/reports.js", platform: "browser", format: "esm", jsx: "automatic", logLevel: "silent",
  define: { "process.env.NODE_ENV": '"test"' } });

let server, browser, base;
const requests = [];
function result(definition) {
  const shop = definition.locationIds[0];
  const output = { version: 1, title: `Receipts for ${shop}`, kind: definition.kind, definition,
    effectiveScope: { company: { name: "QA company" }, locations: [{ id: shop, name: `${shop} shop` }], period: definition.period, timezone: "UTC" },
    sourceFreshness: { asOf: "2026-11-30T03:30:00.000Z", asOfDisplay: "2026-11-29 19:30:00 GMT-08:00" }, coverage: { rowCount: 1, reviewRows: 0, supplierCount: 1, notices: [] },
    summaries: [{ id: "usd", label: "Received purchase value", currency: "USD", value: "150.00", status: "known" }],
    rows: [{ deliveryLineId: "line", receivedAt: "2026-11-30T02:00:00.000Z", receivedDisplay: "2026-11-29 18:00:00 GMT-08:00", orderNumber: "PO-QA", reference: "QA receipt",
      supplier: { id: "supplier", name: "QA supplier" }, part: { partNumber: `PART-${shop}`, description: "QA part" },
      usableQuantity: "1.000", heldQuantity: "0", rejectedQuantity: "0", shortageQuantity: "0", uomCode: "ea", currency: "USD", unitCost: "150.0000", receivedPurchaseValue: "150.00",
      evidence: [{ type: "delivery", id: "delivery", label: "QA receipt evidence", href: "/?view=inventory&inventorySection=inbound&deliveryId=delivery" }] }],
    charts: [], pagination: { page: definition.page, pageCount: 1, total: 1, pageSize: 100 },
    export: { contentHash: "a".repeat(64), rowCount: 1 }, options: { suppliers: [] } };
  if (definition.kind === "received_purchase_trend") {
    output.title = "Receipt trend";
    output.rows = [{ key: "2026-11", label: "November 2026", currency: "USD", value: "150.00", evidenceIds: ["line"] }];
    output.charts = [{ id: "received-purchase-trend:USD", title: "Received value", kind: "line", currency: "USD",
      points: [{ key: "2026-11-01", label: "November 2026", grain: "month", value: "150.00" }] }];
  }
  return output;
}
before(async () => {
  server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname.startsWith("/api/office/reports/")) {
      let raw = ""; for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw || "{}"); requests.push({ path: url.pathname, body });
      res.setHeader("content-type", "application/json");
      if (url.pathname.endsWith("/export")) { res.statusCode = 409; res.end(JSON.stringify({ error: "The report changed. Refresh it before downloading." })); return; }
      if (url.pathname.endsWith("/ask")) {
        if (body.question === "fail") { res.statusCode = 503; res.end(JSON.stringify({ error: "Ask is unavailable." })); return; }
        const definition = body.question === "trend" ? { ...body.definition, kind: "received_purchase_trend" } : { ...body.definition, period: { from: "2026-10-01", to: "2026-10-31", dateBasis: "received_at" } };
        res.end(JSON.stringify({ state: "complete", definition, interpretation: { summary: "Received purchases for October." }, result: result(definition) })); return;
      }
      if (body.locationIds[0] === "first" && req.headers["x-delay-test"]) await new Promise((resolve) => setTimeout(resolve, 150));
      if (req.headers["x-day-delay"] && body.period.from === "2026-11-15" && body.period.to === "2026-11-15") await new Promise(resolve => setTimeout(resolve, 250));
      if (req.headers["x-day-error"] && body.period.from === body.period.to) { res.statusCode = 503; res.end(JSON.stringify({ error: "Day receipts unavailable." })); return; }
      const data = result(body);
      if (req.headers["x-supplier-chart"]) {
        data.options.suppliers = [{id:"supplier-a",name:"Supplier A"},{id:"supplier-b",name:"Supplier B"}];
        data.charts.push({id:"received-purchase-suppliers:USD",title:"Purchases by supplier",kind:"bar",currency:"USD",points:[{key:"supplier-a",label:"Supplier A",value:"75.00"},{key:"supplier-b",label:"Supplier B",value:"150.00"}]});
        if (body.filters.supplierId) data.rows[0].supplier.name = body.filters.supplierId === "supplier-a" ? "Supplier A" : "Supplier B";
      }
      if (req.headers["x-expensive-drill"] && data.kind === "expensive_received_purchases") data.charts.push({ id:"received-purchase-trend:USD", title:"Received value", kind:"line", currency:"USD", points:[] });
      if (req.headers["x-expensive-drill"] && data.kind !== "expensive_received_purchases") data.rows.push({ ...data.rows[0],deliveryLineId:"cheap",unitCost:"25.00",receivedPurchaseValue:"25.00" });
      if ((req.headers["x-multi-period"] || req.headers["x-expensive-drill"]) && ["received_purchase_trend","expensive_received_purchases"].includes(data.kind)) {
        data.charts.find(chart => chart.id.startsWith("received-purchase-trend:")).points = [
          { key: "2026-11-01", label: "November 1", grain: "day", value: "0.00" },
          { key: "2026-11-15", label: "November 15", grain: "day", value: "75.00" },
          { key: "2026-11-29", label: "November 29", grain: "day", value: "150.00" },
        ];
      }
      if (req.headers["x-review-quantities"]) {
        data.rows[0].heldQuantity = "2.000"; data.rows[0].rejectedQuantity = "1.000";
        data.coverage.reviewRows = 1;
      }
      if (req.headers["x-empty-report"]) {
        data.rows = []; data.charts = []; data.summaries = [];
        data.coverage = { rowCount: 0, reviewRows: 0, supplierCount: 0, notices: [] };
      }
      if (req.headers["x-unknown-only"]) {
        data.summaries = [];
        data.coverage.unknownCostRows = 1; data.coverage.reviewRows = 1;
        data.rows[0].unitCost = null; data.rows[0].receivedPurchaseValue = null;
      }
      res.end(JSON.stringify(data)); return;
    }
    if (url.pathname === "/api/office/inventory/catalog") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ items: [{ id: "selected-catalog-part", partNumber: "QA-CATALOG", description: "QA catalog selection", uomCode: "ea" }] })); return;
    }
    const asset = outputFiles.find((file) => url.pathname === `/${file.path.split("/").at(-1)}`);
    res.setHeader("content-type", asset ? (url.pathname.endsWith(".css") ? "text/css" : "text/javascript") : "text/html");
    res.end(asset?.contents || '<html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/reports.css"></head><body><div id="root"></div><script type="module" src="/reports.js"></script></body></html>');
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve)); base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ headless: true });
});
after(async () => { await browser?.close(); await new Promise((resolve) => server?.close(resolve)); });

async function newPage(options) { const page = await browser.newPage(options); page.setDefaultTimeout(5000); return page; }

test("a real unwrapped report response settles without repeatedly refetching itself", async () => {
  const page = await newPage();
  const start = requests.length;
  try {
    await page.goto(`${base}/?reportLocation=second&reportFrom=2026-11-01&reportTo=2026-11-29`);
    await page.getByRole("heading", { name: "Receipts for second", exact: true }).waitFor();
    await page.getByText("About this report", { exact: true }).click();
    await page.getByText(/Shows purchase-order receipts at recorded prices/).waitFor();
    await page.waitForTimeout(200);
    assert.equal(requests.slice(start).filter((request) => request.path.endsWith("/run")).length, 1, "adopting the returned definition must not create a request loop");
  } finally { await page.close(); }
});

test("receipts with entirely unknown prices still show the review count without a false zero total", async () => {
  const page = await newPage({ extraHTTPHeaders: { "x-unknown-only": "1" } });
  try {
    await page.goto(`${base}/?reportLocation=second`);
    await page.getByRole("heading", { name: "Receipts for second", exact: true }).waitFor();
    const review = page.locator(".reports-summary-grid article").filter({ hasText: "Needs review" });
    assert.equal(await review.locator("strong").innerText(), "1");
    assert.equal(await page.locator(".reports-summary-grid").getByText("USD 0.00", { exact: true }).count(), 0);
  } finally { await page.close(); }
});

test("asynchronously loaded shops restore scoped reports and unavailable links can recover", async () => {
  const page = await newPage({ viewport: { width: 390, height: 844 } });
  try {
    await page.goto(`${base}/?async=1&reportLocation=second`);
    await page.getByRole("heading", { name: "Receipts for second", exact: true }).waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await page.goto(`${base}/?reportLocation=removed`);
    await page.getByRole("alert").filter({ hasText: "This shop is unavailable" }).waitFor();
    await page.getByRole("button", { name: "Filters", exact: true }).click();
    await page.getByRole("dialog", { name: "Filters", exact: true }).locator(".dropdown-select button").first().click();
    await page.getByRole("option", { name: "Second shop", exact: true }).click();
    await page.getByRole("button", { name: "Done", exact: true }).click();
    await page.getByRole("heading", { name: "Receipts for second", exact: true }).waitFor();
    assert.equal(await page.getByRole("alert").count(), 0);
    assert.equal(new URL(page.url()).searchParams.get("reportLocation"), "second");
  } finally { await page.close(); }
});

test("late responses cannot replace the current shop or its export scope", async () => {
  const page = await newPage({ extraHTTPHeaders: { "x-delay-test": "1" } });
  try {
    const pending = page.waitForRequest((request) => request.url().endsWith("/api/office/reports/run"));
    await page.goto(`${base}/?reportLocation=first`); await pending;
    await page.getByRole("button", { name: "Filters", exact: true }).click();
    await page.getByRole("dialog", { name: "Filters", exact: true }).locator(".dropdown-select button").first().click();
    await page.getByRole("option", { name: "Second shop", exact: true }).click();
    await page.getByRole("button", { name: "Done", exact: true }).click();
    await page.getByRole("heading", { name: "Receipts for second", exact: true }).waitFor();
    await page.waitForTimeout(200);
    assert.equal(await page.getByRole("heading", { name: "Receipts for first", exact: true }).count(), 0);
    await page.getByRole("button", { name: "Export", exact: false }).click();
    await page.getByRole("menuitem", { name: "Export CSV", exact: true }).click();
    await page.getByRole("alert").filter({ hasText: "Refresh it before downloading" }).waitFor();
    assert.equal(requests.at(-1).body.definition.locationIds[0], "second");
  } finally { await page.close(); }
});

test("trend displays actual period values, supports daily bars and can return to contributing receipts", async () => {
  const page = await newPage();
  try {
    await page.goto(`${base}/?reportLocation=second&reportView=trend&reportFrom=2026-11-01&reportTo=2026-11-29`);
    await page.getByRole("heading", { name: "Receipt trend", exact: true }).waitFor();
    await page.getByText("One period recorded", { exact: true }).waitFor();
    const table = page.locator(".reports-table");
    await table.getByText("November 2026", { exact: true }).waitFor();
    assert.ok(await table.getByText("USD 150.00", { exact: true }).count());
    await page.getByRole("button", { name: "November 2026", exact: true }).click();
    await page.getByRole("heading", { name: "Receipts for second", exact: true }).waitFor();
    assert.equal(requests.at(-1).body.kind, "received_purchase_lines");
    assert.equal(requests.at(-1).body.filters.currency, "USD");
    assert.deepEqual(requests.at(-1).body.period, { from: "2026-11-01", to: "2026-11-29", dateBasis: "received_at" });
    assert.ok(await page.getByRole("link", { name: /QA receipt/ }).count());
  } finally { await page.close(); }
});


test("receipt dates use the selected report timezone rather than the following UTC date", async () => {
  const page = await newPage();
  try {
    await page.goto(`${base}/?reportLocation=second`);
    await page.getByRole("heading", { name: "Receipts for second", exact: true }).waitFor();
    await page.getByText("2026-11-29 18:00:00 GMT-08:00", { exact: true }).waitFor();
    assert.ok(await page.getByText(/Updated 2026-11-29 19:30:00 GMT-08:00/).count());
    assert.equal(await page.getByText("2026-11-30T02:00:00.000Z", { exact: true }).count(), 0);
  } finally { await page.close(); }
});

test("a retained currency is visible and clearable after leaving expensive items", async () => {
  const page = await newPage();
  try {
    await page.goto(`${base}/?reportLocation=second&reportView=expensive&reportCurrency=USD&reportMinUnitPrice=500`);
    await page.getByRole("heading", { name: "Receipts for second", exact: true }).waitFor();
    await page.locator(".reports-view .dropdown-select button").click();
    await page.getByRole("option", { name: "Purchases", exact: true }).click();
    await page.getByRole("heading", { name: "Receipts for second", exact: true }).waitFor();
    await page.getByRole("button", { name: "Currency USD, clear filter", exact: true }).click();
    await page.waitForTimeout(100);
    assert.equal(requests.at(-1).body.filters.currency, undefined);
    assert.equal(requests.at(-1).body.filters.minUnitPrice, undefined);
  } finally { await page.close(); }
});


test("phone filters stay compact enough to reach the report without a long stacked form", async () => {
  const page = await newPage({ viewport: { width: 390, height: 844 } });
  try {
    await page.goto(`${base}/?reportLocation=second&reportCurrency=USD`);
    await page.getByRole("heading", { name: "Receipts for second", exact: true }).waitFor();
    const bounds = await page.locator(".reports-controls").boundingBox();
    assert.ok(bounds.height <= 300, `phone filters take ${bounds.height}px`);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  } finally { await page.close(); }
});

test("report toolbar defers detailed filters and returns keyboard focus after editing", async () => {
  const page = await newPage();
  try {
    await page.goto(`${base}/?reportLocation=second&reportCurrency=USD`);
    await page.getByRole("heading", { name: "Receipts for second", exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: /Open calendar for Report from/ }).isVisible(), false);
    await page.getByRole("button", { name: "Filters", exact: true }).click();
    await page.getByRole("dialog", { name: "Filters", exact: true }).waitFor();
    assert.ok(await page.getByRole("button", { name: /Open calendar for Report from/ }).isVisible());
    await page.keyboard.press("Escape");
    assert.equal(await page.getByRole("dialog", { name: "Filters", exact: true }).count(), 0);
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Filters");
    assert.ok(await page.locator(".reports-active-filters").getByText("USD", { exact: false }).count());
  } finally { await page.close(); }
});

test("a single recorded period uses a compact honest summary instead of a mostly empty plot", async () => {
  const page = await newPage();
  try {
    await page.goto(`${base}/?reportLocation=second&reportView=trend&reportFrom=2026-11-01&reportTo=2026-11-29`);
    await page.getByRole("heading", { name: "Receipt trend", exact: true }).waitFor();
    assert.equal(await page.locator(".reports-daily-bars").count(), 1);
    await page.getByText("One period recorded", { exact: true }).waitFor();
    const chart = await page.locator(".reports-chart").boundingBox();
    assert.ok(chart.height < 240);
    await page.getByRole("button", { name: "November 2026", exact: true }).click();
    await page.getByRole("heading", { name: "Receipts for second", exact: true }).waitFor();
  } finally { await page.close(); }
});


test("multi-period charts have readable axes, inset markers and keyboard-accessible exact values", async () => {
  const page = await newPage({ extraHTTPHeaders: { "x-multi-period": "1" }, viewport: { width: 768, height: 1024 } });
  try {
    await page.goto(`${base}/?reportLocation=second&reportView=trend&reportFrom=2026-11-01&reportTo=2026-11-29`);
    const chart = page.getByRole("img", { name: "Received value bar chart", exact: true });
    await chart.waitFor();
    assert.notEqual(await chart.getAttribute("preserveAspectRatio"), "none");
    assert.equal(await chart.locator("text").count(), 5);
    const markers = await chart.locator(".reports-day-bar").evaluateAll(nodes => nodes.map(node => ({ x: Number(node.getAttribute("x")), y: Number(node.getAttribute("y")) })));
    assert.equal(markers.length, 3);
    for (const width of [768, 390]) {
      await page.setViewportSize({ width, height: 1024 });
      const labelPixels = await chart.locator("text").first().evaluate(el => parseFloat(getComputedStyle(el).fontSize) * el.getScreenCTM().a);
      assert.ok(labelPixels >= 11.5, `Chart labels render at ${labelPixels}px at ${width}px`);
    }
    assert.ok(markers.every(({ x, y }) => x >= 64 && x <= 616 && y >= 20 && y <= 150));
    await page.getByText("View exact values", { exact: true }).click();
    const point = page.getByRole("button", { name: "November 15", exact: true });
    await point.focus(); await page.keyboard.press("Enter");
    await page.getByRole("button", { name: "Show full period", exact: true }).waitFor();
    await page.getByRole("link", { name: "QA receipt", exact: true }).waitFor();
    assert.equal(requests.at(-1).body.period.from, "2026-11-15");
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  } finally { await page.close(); }
});

test("empty reports retain scope and source notes without drawing placeholder charts", async () => {
  const page = await newPage({ extraHTTPHeaders: { "x-empty-report": "1" } });
  try {
    await page.goto(`${base}/?reportLocation=second`);
    await page.getByText("No recorded receipts match this view.", { exact: true }).waitFor();
    assert.equal(await page.locator(".reports-chart").count(), 0);
    assert.ok(await page.locator(".reports-active-filters").getByText("Second shop", { exact: true }).count());
    await page.getByText("About this report", { exact: true }).click();
    await page.getByText(/Shows purchase-order receipts at recorded prices/).waitFor();
  } finally { await page.close(); }
});

test("Reports and Ask tabs support arrow keys and one active keyboard stop", async () => {
  const page = await newPage();
  try {
    await page.goto(`${base}/?reportLocation=second`);
    await page.getByRole("heading", { name: "Receipts for second", exact: true }).waitFor();
    await page.getByRole("tab", { name: "Reports", exact: true }).focus();
    await page.keyboard.press("ArrowRight");
    assert.equal(await page.getByRole("tab", { name: "Ask", exact: true }).getAttribute("aria-selected"), "true");
    assert.ok(await page.getByRole("tab", { name: "Ask", exact: true }).evaluate(el => el === document.activeElement));
    assert.equal(await page.getByRole("tab", { name: "Reports", exact: true }).getAttribute("tabindex"), "-1");
    await page.keyboard.press("Home");
    assert.equal(await page.getByRole("tab", { name: "Reports", exact: true }).getAttribute("aria-selected"), "true");
  } finally { await page.close(); }
});


test("the compact quantity column keeps held and rejected evidence visible", async () => {
  const page = await newPage({ extraHTTPHeaders: { "x-review-quantities": "1" } });
  try {
    await page.goto(`${base}/?reportLocation=second`);
    await page.locator(".reports-table").getByText("Held 2.000", { exact: true }).waitFor();
    await page.locator(".reports-table").getByText("Rejected 1.000", { exact: true }).waitFor();
    assert.equal(await page.locator(".reports-table").getByText("Missing cost No", { exact: false }).count(), 0);
  } finally { await page.close(); }
});

test("every advertised tab panel relationship resolves to an existing panel", async () => {
  const page = await newPage();
  try {
    await page.goto(`${base}/?reportLocation=second`);
    await page.getByRole("heading", { name: "Receipts for second", exact: true }).waitFor();
    for (const name of ["Reports", "Ask"]) {
      await page.getByRole("tab", { name, exact: true }).click();
      const tabs = page.getByRole("tablist", { name: "Reports", exact: true }).getByRole("tab");
      for (const tab of await tabs.all()) {
        const target = await tab.getAttribute("aria-controls");
        if (target) assert.equal(await page.locator(`[id="${target}"]`).count(), 1, `${name}: tab must reference a mounted panel`);
      }
      const active = page.getByRole("tab", { name, exact: true });
      const panel = page.getByRole("tabpanel", { name, exact: true });
      assert.equal(await panel.getAttribute("id"), await active.getAttribute("aria-controls"));
    }
  } finally { await page.close(); }
});


test("stock uses its shop and scoped date filters while ignoring retained purchase filters", async () => {
  const page = await newPage();
  try {
    await page.route("**/api/office/inventory/reports?*", route => route.fulfill({ contentType: "application/json", body: JSON.stringify({ items: [], page: 1, pageCount: 1, total: 0 }) }));
    await page.goto(`${base}/?reportLocation=first&reportView=stock&reportCurrency=USD&reportSupplier=retained`);
    const filters = page.getByRole("button", { name: "Filters", exact: true });
    assert.equal((await filters.getAttribute("class")).includes("is-active"), false, "Hidden purchase filters do not mark Stock as filtered");
    await filters.click();
    const dialog = page.getByRole("dialog", { name: "Filters", exact: true });
    assert.equal(await dialog.locator(".dropdown-select button").count(), 1);
    assert.equal(await dialog.locator('input[type="date"]').count(), 2);
    await dialog.locator(".dropdown-select button").click();
    await page.getByRole("option", { name: "Second shop", exact: true }).click();
    await page.getByRole("button", { name: "Done", exact: true }).click();
    assert.equal(new URL(page.url()).searchParams.get("reportLocation"), "second");
    await page.reload();
    await page.locator('[aria-label="Report scope"]').getByText("Second shop", { exact: true }).waitFor();
  } finally { await page.close(); }
});

test("highest parts cost retains its alternate view and exposes a cost-only currency", async () => {
  const page = await newPage();
  try {
    await page.route("**/api/office/inventory/reports?*", route => route.fulfill({ contentType: "application/json", body: JSON.stringify({ items: [], page: 1, pageCount: 1, total: 0 }) }));
    await page.goto(`${base}/?reportLocation=first&reportView=stock-cost`);
    await page.getByRole("button", { name: "Filters", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Filters", exact: true });
    assert.equal(await dialog.getByText("Cost currency", { exact: false }).count(), 1);
    await page.getByRole("button", { name: "Done", exact: true }).click();
    assert.equal(new URL(page.url()).searchParams.get("reportView"), "stock-cost");
  } finally { await page.close(); }
});

test("one-sided Stock dates persist through reload instead of snapping to the default period", async () => {
  const page = await newPage();
  try {
    await page.clock.setFixedTime(new Date("2026-11-30T12:00:00"));
    await page.route("**/api/office/inventory/reports?*", route => route.fulfill({ contentType: "application/json", body: JSON.stringify({ items: [], page: 1, pageCount: 1, total: 0 }) }));
    await page.goto(`${base}/?reportLocation=first&reportView=stock`);
    await page.getByRole("button", { name: "Filters", exact: true }).click();
    await page.getByRole("button", { name: /Open calendar for Report to/ }).click();
    await page.getByRole("gridcell", { name: /November 29, 2026/ }).click();
    await page.getByRole("button", { name: "Done", exact: true }).click();
    assert.equal(new URL(page.url()).searchParams.get("reportTo"), "2026-11-29");
    await page.reload();
    await page.getByRole("button", { name: "Filters", exact: true }).click();
    assert.match(await page.getByRole("dialog", { name: "Filters", exact: true }).innerText(), /To\n11\n\/\n29\n\/\n2026/);
  } finally { await page.close(); }
});

test("Reports tab restores manual controls after opening Ask", async () => {
  const page = await newPage();
  try {
    await page.goto(`${base}/?reportLocation=first`);
    await page.getByRole("heading", { name: "Receipts for first", exact: true }).waitFor();
    await page.getByRole("tab", { name: "Ask", exact: true }).click();
    await page.getByLabel("Your question").waitFor();
    await page.getByRole("tab", { name: "Reports", exact: true }).click();
    await page.getByRole("button", { name: "Report view" }).click();
    await page.getByRole("option", { name: "Stock", exact: true }).click();
    assert.equal(await page.getByRole("tab", { name: "Reports", exact: true }).getAttribute("aria-selected"), "true");
  } finally { await page.close(); }
});

test("choosing a real catalog result applies its normalized id and persists price-history scope", async () => {
  const page = await newPage();
  try {
    await page.goto(`${base}/?reportLocation=second`);
    await page.getByRole("heading", { name: "Receipts for second", exact: true }).waitFor();
    await page.getByRole("button", { name: "Filters", exact: true }).click();
    await page.getByRole("combobox", { name: "Part (optional)", exact: true }).fill("QA-CATALOG");
    const selectedResponse = page.waitForResponse(response => response.url().endsWith("/api/office/reports/run") && JSON.parse(response.request().postData() || "{}").filters?.catalogPartId === "selected-catalog-part");
    await page.getByRole("option", { name: /QA-CATALOG/ }).click();
    await selectedResponse;
    await page.getByRole("button", { name: "Done", exact: true }).click();
    await page.getByRole("button", { name: "Clear part filter: QA-CATALOG", exact: true }).waitFor();
    assert.equal(requests.at(-1).body.filters.catalogPartId, "selected-catalog-part");
    assert.equal(new URL(page.url()).searchParams.get("reportPart"), "selected-catalog-part");
    await page.locator(".reports-view .dropdown-select button").click();
    const historyResponse = page.waitForResponse(response => response.url().endsWith("/api/office/reports/run") && JSON.parse(response.request().postData() || "{}").kind === "part_price_history");
    await page.getByRole("option", { name: "Price history", exact: true }).click();
    await historyResponse;
    await page.getByRole("heading", { name: "Receipts for second", exact: true }).waitFor();
    assert.equal(requests.at(-1).body.kind, "part_price_history");
    assert.equal(requests.at(-1).body.filters.catalogPartId, "selected-catalog-part");
    await page.reload();
    await page.getByRole("heading", { name: "Receipts for second", exact: true }).waitFor();
    assert.equal(requests.at(-1).body.filters.catalogPartId, "selected-catalog-part");
  } finally { await page.close(); }
});


test("selecting a daily value filters only receipts and clearing restores the period", async () => {
  const page = await newPage({ extraHTTPHeaders: { "x-multi-period": "1" } });
  const start = requests.length;
  try {
    await page.goto(`${base}/?reportLocation=second&reportView=trend&reportFrom=2026-11-01&reportTo=2026-11-29`);
    await page.getByText("View exact values", {exact:true}).click();
    await page.getByRole("button", {name:"November 15",exact:true}).click();
    await page.getByRole("button", {name:"Show full period",exact:true}).waitFor();
    assert.equal(new URL(page.url()).searchParams.get("reportFrom"), "2026-11-01");
    assert.equal(new URL(page.url()).searchParams.get("reportTo"), "2026-11-29");
    assert.equal(requests.at(-1).body.kind, "received_purchase_lines");
    assert.equal(requests.at(-1).body.period.from, "2026-11-15");
    assert.equal(requests.at(-1).body.period.to, "2026-11-15");
    assert.equal(requests.at(-1).body.filters.currency, "USD");
    await page.getByRole("heading", {name:"Receipt trend",exact:true}).waitFor();
    await page.getByRole("link", {name:"QA receipt",exact:true}).waitFor();
    assert.equal(requests.slice(start).filter(r=>r.body.kind==="received_purchase_trend").length,1);
    await page.getByRole("button",{name:"Show full period",exact:true}).click();
    await page.getByRole("heading",{name:"By period",exact:true}).waitFor();
  } finally { await page.close(); }
});


test("day errors keep the period chart, hide unrelated rows and prevent a misleading export", async () => {
  const page = await newPage({extraHTTPHeaders:{"x-multi-period":"1","x-day-error":"1"}});
  try {
    await page.goto(`${base}/?reportLocation=second&reportView=trend&reportFrom=2026-11-01&reportTo=2026-11-29`);
    await page.getByText("View exact values",{exact:true}).click();
    await page.getByRole("button",{name:"November 15",exact:true}).click();
    await page.getByRole("alert").filter({hasText:"Day receipts unavailable."}).waitFor();
    assert.equal(await page.locator(".reports-table tbody tr").count(),0);
    assert.equal(await page.getByRole("button",{name:/Export/}).isEnabled(),false);
    await page.getByRole("heading",{name:"Receipt trend",exact:true}).waitFor();
    await page.getByRole("button",{name:"Show full period",exact:true}).click();
    await page.getByRole("heading",{name:"By period",exact:true}).waitFor();
  } finally {await page.close();}
});

test("late daily rows cannot replace a newer day and export uses the selected day's scope", async () => {
  const page = await newPage({extraHTTPHeaders:{"x-multi-period":"1","x-day-delay":"1"}});
  try {
    await page.goto(`${base}/?reportLocation=second&reportView=trend&reportFrom=2026-11-01&reportTo=2026-11-29`);
    await page.getByText("View exact values",{exact:true}).click();
    await page.getByRole("button",{name:"November 15",exact:true}).click();
    await page.getByRole("button",{name:"November 29",exact:true}).click();
    await page.getByRole("link",{name:"QA receipt",exact:true}).waitFor();
    await page.waitForTimeout(300);
    await page.getByRole("button",{name:/Export/}).click();
    await page.getByRole("menuitem",{name:"Export CSV",exact:true}).click();
    await page.getByRole("alert").waitFor();
    assert.deepEqual(requests.at(-1).body.definition.period,{from:"2026-11-29",to:"2026-11-29",dateBasis:"received_at"});
    assert.equal(requests.at(-1).body.definition.filters.currency,"USD");
    assert.equal(new URL(page.url()).searchParams.get("reportFrom"),"2026-11-01");
  } finally {await page.close();}
});


for(const width of [1440,390]) test(`Supplier doughnut and legend filter receipt scope at ${width}px`, async()=>{
  const page=await newPage({viewport:{width,height:900},hasTouch:width===390,extraHTTPHeaders:{"x-supplier-chart":"1"}});
  try{
    await page.goto(`${base}/?reportLocation=second&reportFrom=2026-11-01&reportTo=2026-11-29`);
    const ring=page.locator('.reports-supplier-doughnut');await ring.waitFor();
    await ring.getByRole('button',{name:'Supplier A',exact:true}).click();
    await page.getByRole('button',{name:'View receipts'}).click();
    await page.getByRole('button',{name:'Clear supplier filter: Supplier A',exact:true}).waitFor();
    assert.equal(requests.at(-1).body.filters.supplierId,'supplier-a');
    assert.equal(requests.at(-1).body.period.from,'2026-11-01');
    await page.locator('.reports-table').getByText('Supplier A',{exact:true}).waitFor();
    await page.getByRole('button',{name:'Clear supplier filter: Supplier A',exact:true}).click();
    await page.getByRole('heading',{name:'Receipts for second',exact:true}).waitFor();
    assert.equal(requests.at(-1).body.filters.supplierId,undefined);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  }finally{await page.close();}
});


test("expensive chart filters and day exports retain the minimum unit price", async()=>{
  const page=await newPage({extraHTTPHeaders:{"x-expensive-drill":"1","x-supplier-chart":"1"}});
  try{
    await page.goto(`${base}/?reportLocation=second&reportView=expensive&reportMin=100&reportCurrency=USD&reportFrom=2026-11-01&reportTo=2026-11-29`);
    await page.getByText("View exact values",{exact:true}).click();
    await page.getByRole("button",{name:"November 15",exact:true}).click();
    await page.getByRole("link",{name:"QA receipt",exact:true}).waitFor();
    assert.equal(await page.locator(".reports-table tbody tr").count(),1,"Do not include the below-cutoff receipt");
    assert.equal(requests.at(-1).body.kind,"expensive_received_purchases");
    assert.equal(requests.at(-1).body.filters.minUnitPrice,"100");
    await page.getByRole("button",{name:/Export/}).click();await page.getByRole("menuitem",{name:"Export CSV",exact:true}).click();await page.getByRole("alert").waitFor();
    assert.equal(requests.at(-1).body.definition.kind,"expensive_received_purchases");
    assert.equal(requests.at(-1).body.definition.filters.minUnitPrice,"100");
  }finally{await page.close();}
});


test("expensive supplier selection keeps receipts above the selected minimum", async()=>{
  const page=await newPage({extraHTTPHeaders:{"x-expensive-drill":"1","x-supplier-chart":"1"}});
  try{
    await page.goto(`${base}/?reportLocation=second&reportView=expensive&reportMin=100&reportCurrency=USD&reportFrom=2026-11-01&reportTo=2026-11-29`);
    await page.locator(".reports-supplier-legend").getByRole("button",{name:"Supplier A",exact:true}).click();
    await page.getByRole('button',{name:'View receipts'}).click();
    await page.getByRole("button",{name:"Clear supplier filter: Supplier A",exact:true}).waitFor();
    await page.getByRole("link",{name:"QA receipt",exact:true}).waitFor();
    assert.equal(new URL(page.url()).searchParams.get("reportView"),"expensive");
    assert.equal(requests.at(-1).body.kind,"expensive_received_purchases");
    assert.equal(requests.at(-1).body.filters.minUnitPrice,"100");
    assert.equal(requests.at(-1).body.filters.supplierId,"supplier-a");
    assert.equal(await page.locator(".reports-table tbody tr").count(),1);
  }finally{await page.close();}
});

for (const [question, picker] of [
  ['Show purchases', false],
  ['Show received unit cost by part in USD for December 2026', false],
  ['Show a purchase report', true],
]) test(`Ask inherits selected Reports scope and filters for ${question}`, async () => {
  const page = await newPage();
  let created;
  try {
    await page.route('**/api/ask/**', async route => {
      const request = route.request(), path = new URL(request.url()).pathname;
      if (path === '/api/ask/conversations' && request.method() === 'POST') { created = request.postDataJSON(); return route.fulfill({ json: { conversation: { id: 'conv', ...created } } }); }
      if (path === '/api/ask/conversations' && request.method() === 'GET') return route.fulfill({ json: { conversations: [] } });
      if (path.endsWith('/messages') && request.method() === 'POST') {
        return route.fulfill({ json: { run: { id: 'run', conversationId: 'conv', status: 'complete' } } });
      }
      return route.fulfill({ json: { conversation: { id: 'conv', ...created }, messages: [], runs: [] } });
    });
    await page.goto(`${base}/?reportLocation=second&reportFrom=2026-10-01&reportTo=2026-10-31&reportPart=part-1&reportSupplier=supplier-1&reportCurrency=USD`);
    await page.getByRole('tab', { name: 'Ask', exact: true }).click();
    await page.getByLabel('Your question').fill(question);
    const submitted = page.waitForRequest(req => req.method() === 'POST' && req.url().endsWith('/messages'));
    await page.getByRole('button', { name: 'Ask', exact: true }).click();
    if (picker) await page.getByRole('button', {name:'Use my question'}).click();
    await page.waitForFunction(() => document.querySelector('.ask-composer button')?.disabled === true);
    assert.equal((await submitted).postDataJSON().text, question);
    assert.deepEqual(created.locationIds, ['second']);
    assert.deepEqual(created.period, { from: '2026-10-01', to: '2026-10-31' });
    assert.deepEqual(created.initialFilters, { partId: 'part-1', supplierId: 'supplier-1' });
    assert.equal(created.currency, 'USD');
  } finally { await page.close(); }
});

test("mobile Ask waits for the routed shop before accepting a draft and resets on real scope changes", async () => {
  const page = await newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  try {
    const requests = [];
    await page.route("**/api/ask/**", route => {
      requests.push(route.request().url());
      return route.fulfill({ json: { conversations: [] } });
    });
    await page.goto(`${base}/?delayed=1&reportLocation=second&reportTab=ask`);
    await page.getByRole("tab", { name: "Ask" }).waitFor();
    const input = page.getByLabel("Your question");
    assert.equal(await input.count(), 0);
    await page.getByText("Loading shops…").waitFor();
    assert.equal(await page.getByText(/All authorized locations|shop is unavailable/).count(), 0);
    assert.deepEqual(requests, []);
    await page.evaluate(() => window.resolveShops());
    await input.fill("Show low stock at or below 4");
    await page.locator(".ask-context").getByText("Second shop").waitFor();
    assert.equal(await input.inputValue(), "Show low stock at or below 4");
    assert.ok(await page.locator(".ask-composer button").isEnabled());
    await page.evaluate(() => {
      history.pushState({}, "", "?reportLocation=first&reportTab=ask");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await page.locator(".ask-context").getByText("First shop").waitFor();
    await page.waitForFunction(() => document.querySelector(".ask-composer textarea")?.value === "");
  } finally { await page.close(); }
});

test("Ask offers recovery for a failed shop load and never falls back to all shops", async () => {
  const page = await newPage();
  try {
    await page.goto(`${base}/?delayed=1&reportLocation=second&reportTab=ask`);
    await page.getByRole("tab", { name: "Ask" }).waitFor();
    await page.evaluate(() => window.resolveShops("error"));
    await page.getByRole("button", { name: "Retry loading shops" }).waitFor();
    assert.equal(await page.getByLabel("Your question").count(), 0);
    await page.getByRole("button", { name: "Retry loading shops" }).click();
    await page.locator(".ask-context").getByText("Second shop").waitFor();
    await page.goto(`${base}/?reportLocation=removed&reportTab=ask`);
    await page.getByText(/This shop is unavailable/).waitFor();
    assert.equal(await page.getByLabel("Your question").count(), 0);
  } finally { await page.close(); }
});

test("opening Ask during startup keeps the deep-linked shop until it is validated", async () => {
  const page = await newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  try {
    await page.goto(`${base}/?delayed=1&reportLocation=second`);
    await page.getByRole("tab", { name: "Ask" }).tap();
    assert.equal(new URL(page.url()).searchParams.get("reportLocation"), "second");
    await page.evaluate(() => window.resolveShops());
    await page.locator(".ask-context").getByText("Second shop").waitFor();
  } finally { await page.close(); }
});
