import assert from "node:assert/strict";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { buildSync } from "esbuild";
import { chromium } from "playwright";
import { buildServicePresetPatch } from "../../../../../shared/service-preset-application.js";

const companyId = "11111111-1111-4111-8111-111111111111";
const locationId = "22222222-2222-4222-8222-222222222222";
const hourlyRows = [
  { id: "33333333-3333-4333-8333-333333333333", partNumber: "PTR001", description: "Hourly diagnosis", uomCode: "hr", trackingMode: "no_stock" },
  { id: "44444444-4444-4444-8444-444444444444", partNumber: "PTR005", description: "Hourly repair", uomCode: "hr", trackingMode: "no_stock" },
];
const physical = { id: "55555555-5555-4555-8555-555555555555", partNumber: "BRAKE1", description: "Brake part", uomCode: "ea", trackingMode: "quantity" };

const { outputFiles } = buildSync({
  stdin: {
    contents: `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { ServicePresetsPage } from './ServicePresetsPage.jsx';
      createRoot(document.getElementById('root')).render(<ServicePresetsPage locations={[{ id: '${locationId}', name: 'QA shop', companyId: '${companyId}', companyName: 'QA company' }]} />);
    `,
    resolveDir: fileURLToPath(new URL(".", import.meta.url)), loader: "jsx",
  },
  bundle: true, write: false, outfile: "/virtual/service-presets.js", platform: "browser", format: "esm", jsx: "automatic", logLevel: "silent",
  define: { "process.env.NODE_ENV": '"test"' },
});

let server;
let browser;
let base;
let savedDefinition;

before(async () => {
  server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname === "/api/admin/service-presets" && req.method === "GET") {
      res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ items: [] })); return;
    }
    if (url.pathname === "/api/parts-helper/catalog" && req.method === "GET") {
      const query = url.searchParams.get("q");
      const item = [...hourlyRows, physical].find((row) => row.partNumber === query);
      res.setHeader("content-type", "application/json");
      // Hourly no-stock services are deliberately visible only through the
      // workorder-assignment catalog purpose used by the shared row picker.
      res.end(JSON.stringify({ items: item && (item.trackingMode !== "no_stock" || url.searchParams.get("purpose") === "workorder_assignment") ? [item] : [] })); return;
    }
    if (url.pathname === "/api/admin/service-presets" && req.method === "POST") {
      let body = ""; for await (const chunk of req) body += chunk;
      savedDefinition = JSON.parse(body).definition;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ version: { id: "66666666-6666-4666-8666-666666666666", templateId: "77777777-7777-4777-8777-777777777777", versionNumber: 1, state: "draft", optimisticVersion: 1, definition: savedDefinition } })); return;
    }
    const asset = outputFiles.find((file) => url.pathname === `/${file.path.split("/").at(-1)}`);
    res.setHeader("content-type", asset ? "text/javascript" : "text/html");
    res.end(asset?.contents || '<div id="root"></div><script type="module" src="/service-presets.js"></script>');
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ headless: true });
});

after(async () => { await browser?.close(); await new Promise((resolve) => server?.close(resolve)); });

test("admin authors hourly service and physical rows through the shared planned-parts picker", { timeout: 15_000 }, async () => {
  const page = await browser.newPage();
  try {
    page.setDefaultTimeout(4_000);
    await page.goto(base);
    await page.getByRole("button", { name: "New preset", exact: true }).click();
    await page.getByLabel("Preset name").fill("QA mixed service");
    for (const [index, row] of [...hourlyRows, physical].entries()) {
      await page.getByRole("button", { name: "Add part", exact: true }).click();
      const input = page.getByRole("combobox", { name: `Part ${index + 1}`, exact: true });
      await input.fill(row.partNumber);
      await page.getByRole("option", { name: new RegExp(row.partNumber) }).click();
      await page.getByRole("spinbutton", { name: `Part ${index + 1} quantity`, exact: true }).fill(index === 0 ? "1.5" : "2");
    }
    await page.getByRole("button", { name: "Save draft", exact: true }).click();
    await page.getByText("Draft saved.", { exact: true }).waitFor();

    assert.deepEqual(savedDefinition.parts.map(({ catalogPartId, quantity, uomCode }) => ({ catalogPartId, quantity, uomCode })), [
      { catalogPartId: hourlyRows[0].id, quantity: 1.5, uomCode: "hr" },
      { catalogPartId: hourlyRows[1].id, quantity: 2, uomCode: "hr" },
      { catalogPartId: physical.id, quantity: 2, uomCode: "ea" },
    ]);

    const patch = buildServicePresetPatch({ parts: [{ partNo: "MANUAL", qty: "3", uomCode: "ea", priceSelection: "selling_price", customUnitPrice: "40" }] }, {
      versionId: "66666666-6666-4666-8666-666666666666", label: savedDefinition.label, instructions: "", labor: null,
      parts: savedDefinition.parts.map((line, index) => ({
        ...line, partNo: [...hourlyRows, physical][index].partNumber,
        qty: line.quantity,
        trackingMode: [...hourlyRows, physical][index].trackingMode, presetLineId: line.id,
      })),
    }, { applicationId: "88888888-8888-4888-8888-888888888888" });
    assert.deepEqual(patch.parts.map((part) => [part.partNo, part.qty, part.uomCode, part.trackingMode]), [
      ["MANUAL", "3", "ea", undefined], ["PTR001", "1.5", "hr", "no_stock"], ["PTR005", "2", "hr", "no_stock"], ["BRAKE1", "2", "ea", "quantity"],
    ]);
    assert.equal(patch.parts[0].priceSelection, "selling_price");
    assert.equal(patch.parts[0].customUnitPrice, "40");
    assert.equal(patch.parts[1].servicePresetSource.presetLineId, savedDefinition.parts[0].id);
  } catch (error) {
    console.error((await page.locator("body").innerText()).slice(0, 3000));
    throw error;
  } finally { await page.close(); }
});
