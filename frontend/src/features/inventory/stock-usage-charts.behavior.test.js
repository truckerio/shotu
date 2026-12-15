import assert from "node:assert/strict";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { buildSync } from "esbuild";
import { chromium } from "playwright";

const { outputFiles } = buildSync({
  stdin: { contents: `import React,{useState} from 'react';import {createRoot} from 'react-dom/client';import {StockUsageCharts} from './StockUsageCharts.jsx';const params=new URLSearchParams(location.search),cost=params.has('cost');function App(){const [shop,setShop]=useState(params.has('error')?'error':params.has('empty')?'empty':'shop');return <><button onClick={()=>setShop('second')}>Switch shop</button><StockUsageCharts locationId={shop} period={{from:'2026-11-01',to:'2026-11-30'}} timezone="America/Los_Angeles" currency="USD" view={cost?'cost':'usage'}/></>};createRoot(document.getElementById('app')).render(<App/>);`, resolveDir: fileURLToPath(new URL(".", import.meta.url)), loader: "jsx" },
  bundle: true, write: false, outfile: "/virtual/app.js", platform: "browser", format: "esm", jsx: "automatic", logLevel: "silent", define: { "process.env.NODE_ENV": '"test"' },
});

const summary = { period: { from: "2026-11-01", to: "2026-11-30", timezone: "America/Los_Angeles", currency: "USD", bucket: "week" }, mostUsedParts: [{ catalogPartId: "part-1", partNumber: "MOST-USED", manufacturer: "Maker", description: "Filter", workorderCount: 27 }, {catalogPartId:"part-2",partNumber:"OTHER-PART",workorderCount:3}], usageOverTime: [{ periodStart: "2026-10-26", workorderCount: 3 }], highestPartsCost: [{ catalogPartId: "part-1", partNumber: "MOST-USED", manufacturer: "Maker", description: "Filter", knownCostTotal: "1000.5000000", workorderCount: 27 }, {catalogPartId:"precise",partNumber:"SMALL-COST",knownCostTotal:"0.0001000",workorderCount:1}], coverage: { unknownCostUsageCount: 2, otherCurrencyUsageCount: 3, partialCostUsageCount: 1, legacyRemovalWithoutInstallEvidenceCount:1 } };
const evidence = (page) => ({ items: [{ workorderId: `wo-${page}`, workorderSerial: `WO-${page}`, usedAt: "2026-11-02T01:30:00.000Z", source: "serialized_pending_removed_consumed", quantity: "1", uomCode: "ea", partNumber: "MOST-USED", manufacturer: "Maker", description: "Filter", recordedCost: page === 1 ? "1000.50" : null, currency: "USD", hasUnknownCost: page === 2, otherCurrencies: page === 2 ? ["CAD"] : [] }], page, pageSize: 25, total: 27, pageCount: 2 });
let server, browser, base, requests;
before(async () => {
  requests = [];
  server = createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname.startsWith("/api/")) {
      requests.push(url);
      res.setHeader("content-type", "application/json");
      if (url.searchParams.get("locationId") === "error") { res.statusCode = 503; res.end(JSON.stringify({ error: "Usage unavailable" })); return; }
      const body = url.searchParams.get("locationId") === "empty" ? { ...summary, mostUsedParts: [], usageOverTime: [], highestPartsCost: [] } : summary;
      res.end(JSON.stringify(url.searchParams.get("includeEvidence") ? { ...body, evidence: evidence(Number(url.searchParams.get("page") || 1)) } : body)); return;
    }
    const asset = outputFiles.find((file) => url.pathname === `/${file.path.split("/").at(-1)}`);
    res.setHeader("content-type", asset ? "text/javascript" : "text/html");
    res.end(asset?.contents || '<div id="app"></div><script type="module" src="/app.js"></script>');
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve)); base = `http://127.0.0.1:${server.address().port}`; browser = await chromium.launch({ headless: true });
});
after(async () => { await browser?.close(); await new Promise((resolve) => server?.close(resolve)); });

test("usage charts show job labels and bounded evidence can page and close", async () => {
  const page = await browser.newPage(); page.setDefaultTimeout(4000);
  try {
    await page.goto(base); await page.getByRole("heading", { name: "Most used parts" }).waitFor();
    assert.equal(await page.getByRole("heading", { name: "Usage over time" }).count(), 1);
    assert.match(await page.locator(".reports-chart").first().innerText(), /27 jobs/);
    await page.locator(".reports-chart").first().getByRole("button", { name: /MOST-USED/ }).click();
    assert.equal(await page.getByRole("grid", { name: "Recorded usage workorders" }).count(),0);
    await page.getByRole("button", { name: "View workorders" }).click();
    await page.getByRole("grid", { name: "Recorded usage workorders" }).waitFor();
    assert.equal(requests.at(-1).searchParams.get("catalogPartId"), "part-1");
    await page.getByRole("button", { name: "Next" }).click(); await page.getByRole("link", { name: "WO-2" }).waitFor();
    await page.getByRole("button", { name: "Close details" }).click(); assert.equal(await page.getByRole("grid", { name: "Recorded usage workorders" }).count(), 0);
  } finally { await page.close(); }
});

for (const [name, check] of [
  ["part labels omit long descriptions", async page => assert.equal(await page.locator(".reports-chart").first().getByRole("button", { name: /MOST-USED/ }).locator("span").first().innerText(), "MOST-USED · Maker")],
  ["cost labels keep all nonzero precision", async page => {
    const chart = page.locator(".reports-chart").first();
    assert.equal(await chart.getByText("USD 1,000.50", { exact: true }).count(), 1);
    assert.equal(await chart.getByText("USD 0.0001", { exact: true }).count(), 1);
  }],
  ["missing installation history is visible", async page => assert.match(await page.locator(".stock-usage-charts").innerText(), /1 removal record.*not counted.*installation history is missing/)],
  ["evidence identifies its selected timezone", async page => {
    await page.locator(".reports-chart").first().getByRole("button", { name: /MOST-USED/ }).click();
    await page.getByRole("button", { name: "View workorders" }).click();
    await page.getByRole("grid", { name: "Recorded usage workorders", exact: true }).waitFor();
    assert.match(await page.locator(".stock-usage-evidence").innerText(), /America\/Los_Angeles/);
  }],
]) test(`stock chart presentation: ${name}`, async () => {
  const page = await browser.newPage(); page.setDefaultTimeout(4000);
  try {
    await page.goto(`${base}/?cost`);
    await page.getByRole("heading", { name: "Highest parts cost", exact: true }).waitFor();
    await check(page);
  } finally { await page.close(); }
});

test("cost view exposes selected-currency evidence and partial coverage", async () => {
  const page = await browser.newPage(); page.setDefaultTimeout(4000);
  try {
    await page.goto(`${base}/?cost`); await page.getByRole("heading", { name: "Highest parts cost" }).waitFor();
    assert.match(await page.locator(".stock-usage-coverage").filter({ hasText: /^Known USD/ }).innerText(), /2 unknown · 3 other-currency · 1 partial/);
    await page.locator(".reports-chart").first().getByRole("button", { name: /MOST-USED/ }).click();
    await page.getByRole("button", { name: "View workorders" }).click();
    await page.getByRole("grid", { name: "Recorded usage workorders" }).waitFor();
    assert.match(await page.locator('[role="grid"]').innerText(), /Recorded cost[\s\S]*USD 1,000\.50/);
    assert.match(await page.locator('[role="grid"]').innerText(), /Nov 1, 2026/, "UTC timestamp renders on the preceding Los Angeles date");
    assert.match(await page.locator('[role="grid"]').innerText(), /Fitted before removal/);
    await page.getByRole("button", { name: "Next", exact: true }).click();
    await page.getByRole("link", { name: "WO-2", exact: true }).waitFor();
    assert.match(await page.locator('[role="grid"]').innerText(), /Unknown[\s\S]*Other currencies: CAD/);
  } finally { await page.close(); }
});

test("weekly points clamp evidence to the selected part of the first week", async () => {
  const page = await browser.newPage(); page.setDefaultTimeout(4000);
  try {
    await page.goto(base);
    await page.getByRole("heading", { name: "Usage over time", exact: true }).waitFor();
    await page.getByRole("button", { name: "2026-10-26", exact: true }).click();
    await page.getByRole("link", { name: "WO-1", exact: true }).waitFor();
    assert.equal(requests.at(-1).searchParams.get("evidenceFrom"), "2026-11-01");
    assert.equal(requests.at(-1).searchParams.get("evidenceTo"), "2026-11-01");
  } finally { await page.close(); }
});

test("late evidence cannot replace a newer part selection or a different shop", async () => {
  const page = await browser.newPage(); page.setDefaultTimeout(4000);
  let release, started, finished;
  try {
    const waitStarted = new Promise(resolve => { started = resolve; });
    const gate = new Promise(resolve => { release = resolve; });
    const waitFinished = new Promise(resolve => { finished = resolve; });
    await page.route("**/api/office/inventory/reports?*", async route => {
      const url = new URL(route.request().url());
      const body = { ...summary };
      if (url.searchParams.has("includeEvidence")) {
        const id = url.searchParams.get("catalogPartId");
        body.evidence = { ...evidence(1), items: [{ ...evidence(1).items[0], workorderSerial: id === "part-1" ? "OLD-JOB" : "CURRENT-JOB" }] };
        if (id === "part-1") { started(); await gate; }
      }
      if (url.searchParams.get("locationId") === "second") body.mostUsedParts = [{ catalogPartId: "second-part", partNumber: "SECOND-SHOP", workorderCount: 1 }];
      await route.fulfill({ contentType: "application/json", body: JSON.stringify(body) }).catch(() => {});
      if (url.searchParams.get("catalogPartId") === "part-1") finished();
    });
    await page.goto(base);
    await page.locator(".reports-chart").first().getByRole("button", { name: /MOST-USED/ }).click();
    await page.getByRole("button", { name: "View workorders" }).click();
    await waitStarted;
    await page.locator(".reports-chart").first().getByRole("button", { name: /OTHER-PART/ }).click();
    await page.getByRole("button", { name: "View workorders" }).click();
    await page.getByRole("link", { name: "CURRENT-JOB", exact: true }).waitFor();
    release(); await waitFinished;
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
    assert.equal(await page.getByRole("link", { name: "OLD-JOB", exact: true }).count(), 0);
    await page.getByRole("button", { name: "Switch shop", exact: true }).click();
    await page.getByRole("button", { name: /SECOND-SHOP/ }).waitFor();
    assert.equal(await page.getByRole("grid", { name: "Recorded usage workorders", exact: true }).count(), 0);
  } finally { release?.(); await page.close(); }
});

test("empty and unavailable analytics have an honest visible state", async () => {
  const page = await browser.newPage(); page.setDefaultTimeout(4000);
  try {
    await page.goto(`${base}/?empty`); await page.getByRole("heading", { name: "Most used parts" }).waitFor();
    assert.equal(await page.getByText("No recorded values for this period.", { exact: true }).count(), 2);
    await page.goto(`${base}/?error`); await page.getByRole("alert").waitFor();
    assert.match(await page.getByRole("alert").innerText(), /Usage unavailable/);
  } finally { await page.close(); }
});
