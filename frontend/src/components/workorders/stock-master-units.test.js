import assert from "node:assert/strict";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { buildSync } from "esbuild";
import { chromium } from "playwright";

// Exercise the real React controls and catalog selection in Chromium. The HTTP
// fixture supplies catalog/stock data; database invariants have integration tests.
const { outputFiles } = buildSync({
  stdin: { contents: `
    import React, {useState} from 'react';
    import {createRoot} from 'react-dom/client';
    import {CreatePartsModule} from '../../features/workorder-modules/parts/CreatePartsModule.jsx';
    import {MechanicPartRequestForm} from './MechanicPartRequestForm.jsx';
    import {OfficePartComposer} from './part-requests/OfficePartComposer.jsx';
    import {OfficeRequestCard} from './part-requests/OfficeRequestCard.jsx';
    import {MeasuredPartUsageDialog} from './part-requests/MeasuredPartUsageDialog.jsx';
    import {CreateInventoryPartDialog} from '../../features/inventory/CreateInventoryPartDialog.jsx';
    import {PartIdentityEditor} from '../../features/inventory/PartIdentityEditor.jsx';
    const surface = new URLSearchParams(location.search).get('surface');
    const savedUnit = new URLSearchParams(location.search).get('uom') || 'gal';
    const detail = {workorder:{id:'wo-1',locationId:'shop-1',formData:{}}};
    const request = {id:'request-1',partNumber:'OIL-GAL',description:'10W30',quantity:2.5,uomCode:'gal',
      catalogPartId:'oil-gal',approvalStatus:'submitted',inventory:[],allocations:[],repairOrder:'Refill',
      fitmentStatus:'unknown',fitmentNotes:'',manufacturer:'',category:''};
    function Harness() {
      const [parts,setParts] = useState([{partNo:'',qty:'',uomCode:'pc',repairOrder:''}]);
      const changed = () => {};
      return surface === 'master-create' ? <CreateInventoryPartDialog locationId='shop-1' canEditTaxCategoryForLocation={() => true} onClose={changed} onCreated={changed}/> :
        surface === 'master-edit' ? <PartIdentityEditor part={{catalogPartId:'oil-gal',partNumber:'OIL-GAL',description:'10W30',
          uomCode:'gal',trackingMode:'measured_bulk',version:1,editableFields:['uomCode','trackingMode','description','partNumber','taxCategoryCode']}} onSaved={changed}/> :
        surface === 'mechanic' ? <MechanicPartRequestForm workorderId='wo-1' onChanged={changed}/> :
        surface === 'office' ? <OfficePartComposer detail={detail} onChanged={changed}/> :
        surface === 'review' ? <OfficeRequestCard request={request} detail={detail} onChanged={changed}/> :
        surface === 'saved' ? <MeasuredPartUsageDialog open workorderId='wo-1' locationId='shop-1' allowStockIntake={false} suggestionsEnabled={false}
          catalogPart={{id:'saved-part',partNumber:'SAVED-PART',uomCode:savedUnit,trackingMode:savedUnit==='pc'?'quantity':'measured_bulk'}} onReserved={changed} onClose={changed}/> :
        <><CreatePartsModule access activeSection='parts' locationId='shop-1' parts={parts} errors={{}}
          onChange={(index,patch)=>setParts(rows=>rows.map((row,i)=>i===index?{...row,...patch}:row))}
          onAdd={()=>setParts(rows=>[...rows,{partNo:'',qty:'',uomCode:'pc',repairOrder:''}])}
          onRemove={index=>setParts(rows=>rows.filter((_,i)=>i!==index))}
          onLaborHoursChange={changed} onLaborRepairOrderChange={changed}/>
          <output data-testid='parts'>{JSON.stringify(parts)}</output></>;
    }
    createRoot(document.getElementById('root')).render(<Harness/>);
  `, resolveDir: fileURLToPath(new URL(".", import.meta.url)), loader: "jsx" },
  bundle: true, write: false, outfile: "/virtual/units.js", platform: "browser",
  format: "esm", jsx: "automatic", logLevel: "silent",
  define: { "process.env.NODE_ENV": '"test"' },
});
const catalog = [
  { id: "oil-gal", partNumber: "OIL-GAL", description: "10W30", uomCode: "gal", trackingMode: "measured_bulk" },
  { id: "oil-liter", partNumber: "OIL-LITER", description: "10W30 liters", uomCode: "l", trackingMode: "measured_bulk" },
  { id: "filter", partNumber: "FILTER", description: "Oil filter", uomCode: "pc", trackingMode: "quantity" },
].map((part) => ({ ...part, inventory: { available: 20, itemId: `${part.id}-stock`, locationId: "shop-1", uomCode: part.uomCode } }));
let server, browser, baseUrl;
let suggestionResponse;
const submissions = [];

before(async () => {
  server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname.startsWith("/api/")) {
      let body = "";
      for await (const chunk of req) body += chunk;
      if (req.method === "POST" || req.method === "PATCH") submissions.push({ path: url.pathname, body: JSON.parse(body || "{}") });
      res.setHeader("content-type", "application/json");
      const query = (url.searchParams.get("q") || "").toUpperCase();
      res.end(JSON.stringify(url.pathname === "/api/parts-helper/identify" ? suggestionResponse :
        JSON.parse(body || "{}").operation === "aggregateUsagePositions" ? { result: { positions: [{ id: "bin-1", path: "Shelf / Bin", available: 20, isActive: true, canStore: true, isPickable: true }] } } :
        url.pathname === "/api/parts-helper/catalog" ? { items: catalog.filter((part) => part.partNumber.includes(query)) } :
        url.pathname.endsWith("/positions") ? { positions: [] } :
        url.pathname.endsWith("/units") ? { part: catalog[0], location: { locationName: "Shop", localQuantityOnHand: 20, localQuantityReserved: 0 } } : {}));
      return;
    }
    const asset = outputFiles.find((file) => url.pathname === `/${file.path.split("/").at(-1)}`);
    res.setHeader("content-type", asset ? (url.pathname.endsWith(".css") ? "text/css" : "text/javascript") : "text/html");
    res.end(asset?.contents || '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/units.css"></head><body><div id="root"></div><script type="module" src="/units.js"></script></body></html>');
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ headless: true });
});
after(async () => {
  await browser?.close();
  await new Promise((resolve) => server?.close(resolve));
});

async function open(surface, width = 1280, uomCode = "gal") {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  page.setDefaultTimeout(5000);
  await page.goto(`${baseUrl}/?surface=${surface}&uom=${uomCode}`);
  if (surface === "office") await page.getByRole("button", { name: /Plan.*part/i }).click();
  if (surface === "create" && width < 701) await page.locator(".create-parts-add-button").click();
  return page;
}

for (const [uomCode, quantity] of [["gal", "2.5"], ["l", "4.25"], ["pc", "2"]]) {
  test(`Saved Workorder reserves stock with inherited ${uomCode} unit`, async () => {
    const page = await open("saved", 390, uomCode);
    try {
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("spinbutton").fill(quantity);
      assert.equal(await dialog.locator(".quantity-unit-trigger").count(), 0);
      await dialog.getByRole("radio").check();
      const response = page.waitForResponse((res) => res.request().method() === "POST" && res.request().postDataJSON()?.operation === "aggregateUsageReserve");
      await dialog.getByRole("button", { name: /Reserve/i }).click();
      await response;
      assert.equal(submissions.at(-1).body.uomCode, uomCode);
      assert.equal(submissions.at(-1).body.quantity, Number(quantity));
      assert.equal(submissions.at(-1).body.catalogPartId, "saved-part");
    } finally { await page.close(); }
  });
}

async function select(page, partNumber) {
  const field = page.getByRole("combobox").first();
  await field.fill(partNumber);
  const option = page.getByRole("option").filter({ hasText: partNumber });
  await option.waitFor();
  await option.click();
}

async function fixedUnit(page, symbol) {
  const control = page.locator(".quantity-unit-input").filter({ has: page.locator(".quantity-unit-picker", { hasText: symbol }) }).first();
  await control.waitFor();
  assert.equal(await control.locator("input[type=number]").isVisible(), true, "Quantity input must stay visible");
  assert.equal(await control.locator(".quantity-unit-trigger").isVisible(), true, "Inherited unit box must stay visible");
  assert.equal(await page.locator(".quantity-unit-input button.quantity-unit-trigger:not([disabled])").count(), 0, "Workorder must not offer unit selection");
  assert.equal(await control.locator(".quantity-unit-trigger").innerText(), symbol);
  return control.locator("input[type=number]");
}

for (const width of [1280, 390]) {
  test(`Create Workorder inherits master units and clears incompatible quantity at ${width}px`, async () => {
    const page = await open("create", width);
    try {
      assert.equal(await (await fixedUnit(page, "pc")).inputValue(), "", "Blank rows keep quantity and default unit visible");
      if (width > 700) {
        const labor = page.locator(".quantity-unit-input").filter({ has: page.locator("#create-workorder-labor-hours") });
        assert.equal(await labor.locator("input").isVisible(), true, "Labor quantity stays visible");
        assert.equal(await labor.locator(".quantity-unit-trigger").isVisible(), true, "Labor unit stays visible");
        assert.equal(await labor.locator(".quantity-unit-trigger").innerText(), "hr");
      }
      for (const [part, symbol, quantity] of [["OIL-GAL", "gal", "2.5"], ["OIL-LITER", "L", "4.25"], ["FILTER", "pc", "2"]]) {
        await select(page, part);
        const input = await fixedUnit(page, symbol);
        assert.equal(await input.inputValue(), "", "Switching unit requires a fresh quantity");
        await input.fill(quantity);
        await input.blur();
        const row = JSON.parse(await page.getByTestId("parts").innerText())[0];
        assert.equal(row.uomCode, symbol === "L" ? "l" : symbol);
        assert.equal(row.qty, quantity);
        assert.equal(row.sourcePositionId, null);
        assert.equal(row.priceSelection, "");
        assert.equal(await input.getAttribute("step"), symbol === "pc" ? "1" : "0.001");
      }
    } finally { await page.close(); }
  });
}

for (const surface of ["mechanic", "office"]) {
  for (const [part, symbol, quantity] of [["OIL-GAL", "gal", "0.5"], ["OIL-LITER", "L", "4.25"], ["FILTER", "pc", "2"]]) {
  test(`${surface} part request submits inherited ${symbol} unit`, async () => {
    const page = await open(surface);
    try {
      await select(page, part);
      const input = await fixedUnit(page, symbol);
      if (symbol !== "pc") assert.equal(await input.inputValue(), "");
      await input.fill(quantity);
      const response = page.waitForResponse((res) => res.request().method() === "POST" && /(?:\/parts|\/part-plans)$/.test(new URL(res.url()).pathname));
      await page.getByRole("button", { name: surface === "mechanic" ? /Send request/i : /Save part plan/i }).click();
      await response;
      assert.equal(submissions.at(-1).body.uomCode, symbol === "L" ? "l" : symbol);
      assert.equal(submissions.at(-1).body.quantity, surface === "mechanic" ? Number(quantity) : quantity);
      assert.equal(submissions.at(-1).body.catalogPartId, catalog.find((row) => row.partNumber === part).id);
      if (surface === "office") assert.equal(submissions.at(-1).body.allocations[0].uomCode, submissions.at(-1).body.uomCode);
    } finally { await page.close(); }
  });
  }
}

test("Office review keeps saved unit fixed across reload and inherits replacement master unit", async () => {
  const page = await open("review");
  try {
    assert.equal(await (await fixedUnit(page, "gal")).inputValue(), "2.5");
    await page.reload();
    assert.equal(await (await fixedUnit(page, "gal")).inputValue(), "2.5");
    await select(page, "FILTER");
    assert.equal(await (await fixedUnit(page, "pc")).inputValue(), "");
    assert.equal(await page.locator(".quantity-unit-input button:not([disabled])").count(), 0);
  } finally { await page.close(); }
});

for (const surface of ["master-create", "master-edit"]) {
  test(`${surface} remains the editable unit owner`, async () => {
    const page = await open(surface);
    try {
      await page.getByRole("button", { name: /^Unit:/ }).click();
      await page.getByRole("button", { name: /^Liter L$/ }).click();
      assert.equal(await page.getByRole("button", { name: "Unit: L", exact: true }).isEnabled(), true);
      if (surface === "master-create") {
        await page.getByRole("textbox", { name: "Part number", exact: true }).fill("NEW-OIL");
        await page.getByRole("textbox", { name: "Part name", exact: true }).fill("10W30");
        await page.getByRole("button", { name: "Choose tracking", exact: true }).click();
        await page.getByRole("option", { name: /Measured or bulk/ }).click();
        await page.getByText("Optional details", { exact: true }).click();
      }
      await page.locator('.dropdown-select').filter({ hasText: 'Review before billing' }).getByRole('button').click();
      await page.getByRole("option", { name: "Shop supply", exact: true }).click();
      const response = page.waitForResponse((res) => ["POST", "PATCH"].includes(res.request().method()) && new URL(res.url()).pathname.startsWith("/api/office/inventory/parts"));
      await page.getByRole("button", { name: surface === "master-create" ? "Create part" : "Save", exact: true }).click();
      await response;
      assert.equal(submissions.at(-1).body.uomCode, "l");
      assert.equal(submissions.at(-1).body.taxCategoryCode, "shop_supply");
    } finally { await page.close(); }
  });
}

for (const surface of ["create", "mechanic", "office", "review"]) {
  test(`${surface} does not carry a previous master's gallons into an unmatched request`, async () => {
    const page = await open(surface);
    try {
      await select(page, "OIL-GAL");
      await (await fixedUnit(page, "gal")).fill("2.5");
      await page.getByRole("combobox").first().fill("UNKNOWN-PART");
      assert.equal(await (await fixedUnit(page, "pc")).inputValue(), "");
    } finally { await page.close(); }
  });
}

for (const surface of ["office", "review"]) {
  for (const resolutionSource of ["ai", "company_catalog"]) {
    test(`${surface} clears incompatible quantities after ${resolutionSource} suggestion`, async () => {
      suggestionResponse = { resolutionSource, part: { normalizedPartNumber: "SUGGESTED-OIL", description: "Suggested oil", manufacturer: "", category: "", uomCode: "l", suggestedQuantity: 1, fitmentStatus: "unknown", evidenceSummary: "Fixture" } };
      const page = await open(surface);
      try {
        await select(page, "OIL-GAL");
        await (await fixedUnit(page, "gal")).fill("2");
        if (surface === "review") await page.getByRole("button", { name: /Add supply source/i }).click();
        await page.getByRole("button", { name: surface === "office" ? /^Find$/ : /Find suggestion/i }).click();
        const symbol = resolutionSource === "company_catalog" ? "L" : "pc";
        assert.equal(await (await fixedUnit(page, symbol)).inputValue(), "", "A suggestion must not reinterpret the old quantity");
        if (surface === "review") {
          const quantities = await page.locator(".quantity-unit-input input[type=number]").evaluateAll((inputs) => inputs.map((input) => input.value));
          assert.deepEqual(quantities, ["", ""], "Suggested replacement must start one fresh supply allocation");
        }
      } finally { await page.close(); }
    });
  }
}
