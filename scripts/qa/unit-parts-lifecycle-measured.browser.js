import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { unlink, writeFile } from "node:fs/promises";
import { chromium } from "playwright";

const name = `unit-parts-lifecycle-measured-${randomUUID()}.html`;
const file = new URL(`../../frontend/${name}`, import.meta.url);
const baseUrl = process.env.INVENTORY_UI_BROWSER_BASE_URL || "http://127.0.0.1:5174";
const companyId = randomUUID();
const locationId = randomUUID();
const actorId = randomUUID();
const assetId = randomUUID();
const partId = randomUUID();

await writeFile(file, `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1" /></head><body><div id="root"></div><script type="module">
  import React from "react";
  import { createRoot } from "react-dom/client";
  import "/src/typography.css";
  import "/src/styles.css";
  import { UnitPartsLifecycle } from "/src/features/units/UnitPartsLifecycle.jsx";
  createRoot(document.getElementById("root")).render(React.createElement(UnitPartsLifecycle, { unit: { id: "${assetId}", companyId: "${companyId}", locationId: "${locationId}" }, actorId: "${actorId}" }));
</script></body></html>`);

let browser;
try {
  browser = await chromium.launch({ headless: true });
  for (const viewport of [{ width: 1024, height: 900 }, { width: 390, height: 844 }]) {
    const context = await browser.newContext({ viewport });
    let submitted = null;
    const errors = [];
    try {
      await context.route("**/api/inventory-reuse/asset/*", (route) => route.fulfill({ json: { installedParts: [], capabilities: { remove: true } } }));
      await context.route("**/api/office/inventory/catalog?*", (route) => route.fulfill({ json: { catalogAvailable: true, items: [{ id: partId, partNumber: "QA-BULK-FLUID", description: "Measured return fluid", trackingMode: "measured_bulk", uomCode: "gal", decimalScale: 3 }] } }));
      await context.route("**/api/inventory-reuse/legacy-track", async (route) => {
        submitted = JSON.parse(route.request().postData() || "{}");
        await route.fulfill({ json: { case: { id: randomUUID() } } });
      });
      const page = await context.newPage();
      page.on("pageerror", (error) => errors.push(error.message));
      await page.goto(`${baseUrl}/${name}`);
      await page.getByText("No approved installed parts on this unit.", { exact: true }).waitFor();
      await page.getByText("Part not listed?", { exact: true }).click();
      await page.getByRole("button", { name: "Track removed part", exact: true }).click();
      const form = page.getByRole("region", { name: "Track untracked removed part" });
      const search = form.getByRole("combobox", { name: "Search and select the removed catalog part" });
      await search.fill("QA-BULK");
      await page.getByRole("option", { name: /QA-BULK-FLUID/ }).click();
      const quantity = form.getByLabel("Actual quantity", { exact: true });
      await quantity.waitFor();
      assert.equal(await quantity.getAttribute("step"), "0.001");
      await form.getByText("Actual quantity (gal)", { exact: true }).waitFor();
      const submit = form.getByRole("button", { name: "Create tracking and handoff", exact: true });
      await form.getByLabel("Reason", { exact: true }).fill("Removed measured fluid from unit");
      assert.equal(await submit.isDisabled(), true, "measured removal requires an explicit positive quantity");
      await quantity.fill("1.125");
      assert.equal(await submit.isEnabled(), true);
      await submit.click();
      await form.getByRole("button", { name: "Track removed part", exact: true }).waitFor();
      assert.equal(submitted?.catalogPartId, partId);
      assert.equal(submitted?.quantity, 1.125);
      assert.equal("serialNumber" in submitted, false);
      assert.equal(submitted?.assetId, assetId);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  }
} finally {
  await browser?.close();
  await unlink(file).catch(() => {});
}
