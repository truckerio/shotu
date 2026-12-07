import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import { chromium } from "playwright";

const { outputFiles } = buildSync({
  stdin: {
    contents: `
      import { useState } from "react";
      import { createRoot } from "react-dom/client";
      import { UsedPartsEditor } from "./UsedPartsEditor.jsx";
      const params = new URLSearchParams(location.search);
      const active = params.has("active");
      const quoted = !params.has("ordinary");
      const formData = {
        laborProduct: { productId: "labor-product", name: "Shop labor", uomCode: "hr" },
        laborHours: "2",
      };
      const parts = [
        { partNo: "PTR001", qty: "1.5", uomCode: "hr", trackingMode: "no_stock",
          catalogPartId: "hourly", noStockLineId: "actual-a", quoteLineId: "diagnosis" },
        { partNo: "PTR001", qty: "3", uomCode: "hr", trackingMode: "no_stock",
          catalogPartId: "hourly", noStockLineId: "actual-b", quoteLineId: "installation" },
        { partNo: "STALE-SERVICE", qty: "1", uomCode: "hr", trackingMode: "no_stock",
          catalogPartId: "hourly", noStockLineId: "actual-stale", quoteLineId: "missing" },
        { partNo: "NEW-SERVICE", qty: "1", uomCode: "hr", trackingMode: "no_stock",
          catalogPartId: "new-hourly", noStockLineId: "actual-new" },
      ];
      const quotedPrices = { revisionId: "revision", currency: "USD", lines: [
        { lineId: "diagnosis", type: "labor", catalogPartId: "hourly", quantity: "1.5", unit: "hr", unitPrice: "100" },
        { lineId: "installation", type: "labor", catalogPartId: "hourly", quantity: "2", unit: "hr", unitPrice: "125" },
        { lineId: "labor", type: "labor", laborProductId: "labor-product", quantity: "2", unit: "hr", unitPrice: "0" },
        { lineId: "hose", type: "part", catalogPartId: "hose", quantity: "2", unit: "ea", unitPrice: "40" },
        { lineId: "serial-first", type: "part", catalogPartId: "serialized", quantity: "1", unit: "pc", unitPrice: "88" },
        { lineId: "serial-second", type: "part", catalogPartId: "serialized", quantity: "2", unit: "pc", unitPrice: "99" },
      ] };
      const aggregatePartUsages = [{
        id: "hose-usage", partNumber: "HOSE", catalogPartId: "hose", effectiveQuantity: "2", uomCode: "ea",
        trackingMode: "quantity", status: active ? "reserved" : "consumed", repairOrder: "Replace hose",
        costAllocations: [{ costLayerId: "batch", quantity: 2, unitCost: "5", currency: "USD" }],
      }];
      const installedParts = ["001", "002"].map((serialNumber) => ({
        usageId: "serial-" + serialNumber, catalogPartId: "serialized", uomCode: "pc", qty: "1",
        partNo: "SERIAL-PART", serialNumber, status: "installed",
      }));
      const detail = {
        workorder: { id: "wo-quote", locationId: "shop", formData: { ...formData, parts } },
        modules: {
          parts: { data: {
            aggregatePartUsages,
            ...(quoted ? { quotedPrices: params.has("missing") ? { status: "unavailable" } : quotedPrices } : {}),
          } },
          diagnosisRepair: { data: quoted ? {} : {
            laborPrice: { id: "labor-snapshot", productId: "labor-product", hours: "2",
              currency: "USD", unitPrice: "85", selection: "selling_price" },
            currentLaborRates: { selling_price: { id: "labor-rate", status: "known", amount: "85", currency: "USD" } },
          } },
        },
      };
      function Harness() {
        const [hours, setHours] = useState(formData.laborHours);
        return <UsedPartsEditor detail={detail} parts={parts.map(({ quoteLineId, ...part }) => part)} role={params.get("role") || "office"}
          presentation={params.has("panel") ? "panel" : "one-page"} disabled={!active} installedParts={installedParts}
          laborHours={hours} laborProduct={formData.laborProduct} onLaborHoursChange={setHours} />;
      }
      createRoot(document.getElementById("root")).render(<Harness />);
    `,
    resolveDir: fileURLToPath(new URL(".", import.meta.url)),
    loader: "jsx",
  },
  bundle: true, write: false, outfile: "/virtual/quoted.js", platform: "browser",
  format: "esm", jsx: "automatic", logLevel: "silent",
  define: { "process.env.NODE_ENV": '"test"' },
});

let browser;
let server;
let baseUrl;

before(async () => {
  server = createServer((req, res) => {
    const pathname = new URL(req.url, "http://localhost").pathname;
    if (pathname.startsWith("/api/")) {
      res.setHeader("content-type", "application/json");
      res.end("{}");
      return;
    }
    const asset = outputFiles.find((file) => pathname === `/${file.path.split("/").at(-1)}`);
    res.setHeader("content-type", asset ? (pathname.endsWith(".css") ? "text/css" : "text/javascript") : "text/html");
    res.end(asset?.contents || '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/quoted.css"></head><body><div id="root"></div><script type="module" src="/quoted.js"></script></body></html>');
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ headless: true });
});

after(async () => {
  await browser?.close();
  await new Promise((resolve) => server?.close(resolve));
});

for (const [width, query] of [[1280, "panel"], [390, "active"]]) {
  test(`existing quoted rows show Estimate rates after reload at ${width}px`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    page.setDefaultTimeout(4000);
    const pricingRequests = [];
    page.on("request", (request) => {
      if (/PricingPreview|PriceSelection/.test(request.postData() || "")) pricingRequests.push(request.postDataJSON());
    });
    try {
      await page.goto(`${baseUrl}/?${query}`);
      for (let visit = 0; visit < 2; visit += 1) {
        const services = page.locator(".used-part-recorded-row").filter({ hasText: "PTR001" });
        const labor = page.locator(".used-part-labor-row");
        const hose = page.locator(".used-part-aggregate-row").filter({ hasText: "HOSE" });
        for (const [row, amount] of [[services.nth(0), "$100.00 / hr"], [services.nth(1), "$125.00 / hr"], [labor, "$0.00 / hr"], [hose, "$40.00 / ea"]]) {
          await row.getByText(amount, { exact: true }).waitFor();
          assert.equal(await row.locator(".workorder-unit-price-input, .detail-inline-price-control").count(), 0);
        }
        const fcfs = hose.locator("summary").filter({ hasText: "FCFS cost" });
        await fcfs.click();
        await hose.getByText("2 × $5.00", { exact: true }).waitFor();
        await page.locator(".used-part-recorded-row").filter({ hasText: "STALE-SERVICE" }).getByText("Estimate price unavailable").waitFor();
        const serialGroup = page.locator(".used-part-serialized-group").first();
        await serialGroup.getByText("Estimate rates for this item", { exact: true }).waitFor();
        await serialGroup.getByText("Quoted quantities are grouped by item.", { exact: true }).waitFor();
        await serialGroup.getByText("$88.00 / pc", { exact: true }).waitFor();
        await serialGroup.getByText("$99.00 / pc", { exact: true }).waitFor();
        await serialGroup.getByRole("button", { name: "Serial details (2)", exact: true }).click();
        assert.equal(await serialGroup.getByText("$88.00 / pc", { exact: true }).count(), 3);
        assert.equal(await serialGroup.getByText("$99.00 / pc", { exact: true }).count(), 3);
        if (query === "active") {
          await labor.getByRole("spinbutton").fill("3");
          await labor.getByText("$0.00 / hr", { exact: true }).waitFor();
        }
        if (!visit) await page.reload();
      }
      if (query === "active") {
        await page.locator(".used-part-recorded-row").filter({ hasText: "NEW-SERVICE" }).getByLabel("Part unit price").waitFor();
        assert.ok(pricingRequests.length > 0, "Unquoted added rows still request internal price options");
      }
      assert.ok(pricingRequests.every((request) => request.operation === "partPricingPreview" && request.noStockLineId === "actual-new"));
    } finally {
      await page.close();
    }
  });
}

test("ordinary Workorders retain internal price controls and denied roles see no Estimate rates", async () => {
  const page = await browser.newPage();
  try {
    await page.goto(`${baseUrl}/?ordinary&active`);
    await page.locator(".used-part-recorded-row").filter({ hasText: "PTR001" }).first().getByLabel("Part unit price").waitFor();
    await page.goto(`${baseUrl}/?role=mechanic`);
    await page.locator(".used-part-recorded-row").filter({ hasText: "PTR001" }).first().waitFor();
    assert.equal(await page.getByText(/Estimate (?:price|rates)/).count(), 0);
    assert.equal(await page.getByLabel("Part unit price").count(), 0);
  } finally {
    await page.close();
  }
});

test("ordinary labor price overrides respect one-page Workorder editability", async () => {
  const page = await browser.newPage();
  page.setDefaultTimeout(4000);
  try {
    await page.goto(`${baseUrl}/?ordinary`);
    const price = page.getByLabel("Labor unit price", { exact: true });
    const source = page.getByRole("button", { name: /Labor price source/ });
    await price.waitFor();
    assert.equal(await price.inputValue(), "85.00");
    assert.equal(await price.isEditable(), false);
    assert.equal(await source.isDisabled(), true);

    await page.goto(`${baseUrl}/?ordinary&active`);
    await price.waitFor();
    assert.equal(await price.isEditable(), true);
    assert.equal(await source.isEnabled(), true);
    await price.fill("95");
    const saved = page.waitForResponse((response) => response.request().method() === "POST"
      && response.request().postDataJSON()?.operation === "laborPriceSelection");
    await price.press("Enter");
    const response = await saved;
    assert.equal(response.ok(), true);
    const command = response.request().postDataJSON();
    assert.equal(command.customUnitPrice, "95");
    assert.equal(command.expectedRateVersionId, "labor-rate");
  } finally {
    await page.close();
  }
});

test("a quoted Workorder with missing rate evidence has no editable price on its affected rows", async () => {
  const page = await browser.newPage();
  try {
    await page.goto(`${baseUrl}/?missing&active`);
    const row = page.locator(".used-part-recorded-row").filter({ hasText: "PTR001" }).first();
    await row.getByText("Estimate price unavailable").waitFor({ timeout: 4000 });
    assert.equal(await row.getByLabel("Part unit price").count(), 0);
  } finally {
    await page.close();
  }
});

for (const width of [390, 1280]) {
  test(`completed unified rows display saved values without entry controls at ${width}px`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    try {
      await page.goto(baseUrl);
      const labor = page.locator('.used-part-labor-row');
      const serial = page.locator('.used-part-serialized-row').first();
      await serial.waitFor();
      assert.equal(await labor.locator('input, textarea, select, button').count(), 0);
      assert.equal(await serial.locator('input, textarea, select').count(), 0);
      assert.equal(await page.getByRole('button', { name: 'Remove labor selection' }).count(), 0);
      assert.equal(await page.getByRole('button', { name: 'Add part', exact: true }).count(), 0);
      assert.match(await labor.innerText(), /Shop labor/);
      assert.match(await labor.innerText(), /2 hr/);
      await labor.getByText('Unit price', { exact: true }).waitFor({timeout: 1000});
      await labor.getByText('Original quoted rate', { exact: true }).waitFor();
      await page.locator('.used-part-aggregate-row').getByText('Unit price', {exact:true}).waitFor();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.reload();
      assert.equal(await page.locator('.used-part-labor-row input, .used-part-labor-row textarea').count(), 0);
    } finally { await page.close(); }
  });
}
