import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { unlink, writeFile } from "node:fs/promises";
import { chromium } from "playwright";

const name = `inventory-custody-case-draft-${randomUUID()}.html`;
const file = new URL(`../../frontend/${name}`, import.meta.url);
const baseUrl = process.env.INVENTORY_UI_BROWSER_BASE_URL || "http://127.0.0.1:5174";
const companyId = randomUUID();
const locationId = randomUUID();
const actorId = randomUUID();
const cases = [
  { id: randomUUID(), unitId: randomUUID(), serialNumber: "CASE-ONE", partNumber: "QA-ONE", workflowStatus: "awaiting_handoff" },
  { id: randomUUID(), unitId: randomUUID(), serialNumber: "CASE-TWO", partNumber: "QA-TWO", workflowStatus: "awaiting_handoff" },
  { id: randomUUID(), takeoffItemId: randomUUID(), serialNumber: "CASE-RETURNED", partNumber: "QA-RETURN", workflowStatus: "released", custodyHolderLabel: "QA shop", releasePositionPath: "QA returned bin" },
];

await writeFile(file, `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1" /></head><body><div id="root"></div><script type="module">
  import React, { useState } from "react";
  import { createRoot } from "react-dom/client";
  import "/src/typography.css";
  import "/src/styles.css";
  import { InventoryCustodyWorkspace } from "/src/features/inventory/InventoryCustodyWorkspace.jsx";
  function App() {
    const [caseId, setCaseId] = useState(new URLSearchParams(location.search).get("reuseCaseId") || "");
    const onCaseChange = (caseItem) => { const url = new URL(location.href); url.searchParams.set("reuseCaseId", caseItem.id); history.replaceState({}, "", url); setCaseId(caseItem.id); };
    return React.createElement(InventoryCustodyWorkspace, { initialTab: "returns", actorId: "${actorId}", initialLocationId: "${locationId}", ...(new URLSearchParams(location.search).has("standalone") ? {} : { initialCaseId: caseId, onCaseChange }), locations: [{ id: "${locationId}", companyId: "${companyId}", name: "QA shop" }] });
  }
  createRoot(document.getElementById("root")).render(React.createElement(App));
</script></body></html>`);

let browser;
try {
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1024, height: 900 } });
  try {
    await context.route("**/api/inventory-reuse/queue?*", (route) => route.fulfill({ json: { items: cases, counts: {}, capabilities: { receive: true }, hasMore: false, total: cases.length } }));
    await context.route("**/api/inventory-reuse/units/*", (route) => {
      const unitId = route.request().url().split("/units/")[1].split("?")[0];
      const item = cases.find((entry) => (entry.unitId || entry.takeoffItemId) === unitId);
      return route.fulfill({ json: { case: item, unit: { id: item.unitId || item.takeoffItemId, serialNumber: item.serialNumber, status: item.takeoffItemId ? "released" : "removed", custodyHolderType: item.takeoffItemId ? "inventory_location" : "handoff", conditionCode: "unknown" }, capabilities: { receive: true }, timeline: [{ eventType: "removed" }, { eventType: "reuse_received" }, { eventType: "reuse_routed" }, { eventType: "reuse_released" }, { type: "future_stock_event" }] } });
    });
    await context.route("**/api/inventory-reuse/cases/*", (route) => {
      const caseId = route.request().url().split("/cases/")[1].split("?")[0];
      return route.fulfill({ json: { case: cases.find((entry) => entry.id === caseId) } });
    });
    await context.route("**/api/inventory-reuse/stock?*", (route) => route.fulfill({ json: { items: [], capabilities: {}, hasMore: false, total: 0 } }));
    const page = await context.newPage();
    await page.goto(`${baseUrl}/${name}?standalone=1`);
    await page.getByRole("row", { name: /CASE-ONE/ }).click();
    const panel = page.locator(".secondary-detail-overlay.is-bottom .secondary-detail-modal");
    await panel.waitFor();
    await page.waitForTimeout(250);
    const panelBox = await panel.boundingBox();
    assert.ok(panelBox, "the custody case detail must render a bottom panel");
    assert.ok(Math.abs((panelBox.y + panelBox.height) - 900) <= 1, "the custody case detail must meet the desktop viewport bottom");
    assert.ok(panelBox.x > 0 && panelBox.width < 1024, "the custody case detail must be centered instead of using a right pane");
    await page.getByLabel("Evidence", { exact: true }).fill("standalone first-case evidence");
    await page.getByRole("button", { name: "Close", exact: true }).click();
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    await page.getByRole("row", { name: /CASE-TWO/ }).click();
    assert.equal(await page.getByLabel("Evidence", { exact: true }).inputValue(), "", "standalone case switching must also clear previous evidence");
    await page.goto(`${baseUrl}/${name}?reuseCaseId=${cases[0].id}`);
    await page.getByLabel("Evidence", { exact: true }).waitFor();
    await page.getByLabel("Evidence", { exact: true }).fill("evidence for first case");
    await page.getByRole("button", { name: "Close", exact: true }).click();
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    await page.getByRole("row", { name: /CASE-TWO/ }).click();
    assert.equal(await page.getByLabel("Evidence", { exact: true }).inputValue(), "", "opening another case must not carry its predecessor's evidence");
    assert.equal(new URL(page.url()).searchParams.get("reuseCaseId"), cases[1].id, "opening a different case must replace the deep link");
    await page.getByRole("button", { name: "Close", exact: true }).click();
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    await page.evaluate(({ actorId, companyId, locationId, caseId }) => {
      sessionStorage.setItem(`inventory-custody-recovery:${actorId}:${companyId}:${locationId}:${caseId}`, JSON.stringify({ path: `/api/inventory-reuse/${caseId}/route`, body: { idempotencyKey: "saved-request" } }));
    }, { actorId, companyId, locationId, caseId: cases[1].id });
    await page.reload();
    assert.equal(new URL(page.url()).searchParams.get("reuseCaseId"), cases[1].id, "reload must retain the newly opened case");
    await page.getByText("A saved request needs its outcome checked.", { exact: false }).waitFor();
    assert.equal(await page.getByLabel("Evidence", { exact: true }).count(), 0, "a recoverable request must remain the only available action for its original case");
    await page.goto(`${baseUrl}/${name}?reuseCaseId=${cases[2].id}`);
    await page.getByRole("heading", { name: "CASE-RETURNED", exact: true }).waitFor();
    const status = page.getByRole("heading", { name: "Current status", exact: true }).locator("xpath=ancestor::section[1]");
    await status.getByText("Return status", { exact: true }).waitFor();
    await status.getByText("Returned to stock", { exact: true }).waitFor();
    await status.getByText("QA returned bin", { exact: true }).waitFor();
    assert.equal(await status.getByText("Not available", { exact: true }).count(), 0, "a completed aggregate return must show its outcome, not exact-unit availability");
    const history = page.locator(".inventory-custody-timeline strong");
    assert.deepEqual(await history.allTextContents(), ["Part removed", "Part received", "Next step selected", "Returned to stock", "Future stock event"], "history must use plain language, including unknown event fallbacks");
  } finally {
    await context.close();
  }
} finally {
  await browser?.close();
  await unlink(file).catch(() => {});
}
