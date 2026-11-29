import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { unlink, writeFile } from "node:fs/promises";
import { chromium } from "playwright";

const name = `inventory-secondary-detail-panels-${randomUUID()}.html`;
const file = new URL(`../../frontend/${name}`, import.meta.url);
const baseUrl = process.env.INVENTORY_UI_BROWSER_BASE_URL || "http://127.0.0.1:5174";
const locationId = randomUUID();
const task = {
  id: "task-1", sourceType: "damage_inspection", sourceId: "damage-1", sourceVersion: 1, assignmentVersion: 1,
  sourceLabel: "Inspect QA part", statusLabel: "Needs inspection", nextAction: "Inspect stock", ageSeconds: 65,
  location: { id: locationId, name: "QA shop" }, shop: { name: "QA shop" }, owner: { role: "office" },
  actions: {}, evidence: {}, createdAt: "2026-11-29T12:00:00.000Z", deepLink: "/inventory",
};

await writeFile(file, `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1" /></head><body><div id="root"></div><script type="module">
  import React from "react";
  import { createRoot } from "react-dom/client";
  import "/src/typography.css";
  import "/src/styles.css";
  import { InventoryTaskQueue } from "/src/features/inventory/InventoryTaskQueue.jsx";
  createRoot(document.getElementById("root")).render(React.createElement(InventoryTaskQueue, { locations: [{ id: "${locationId}", name: "QA shop" }] }));
</script></body></html>`);

let browser;
try {
  browser = await chromium.launch({ headless: true });
  for (const width of [1440, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    try {
      await context.route("**/api/office/inventory/task-queue?*", (route) => route.fulfill({ json: { items: [task], total: 1, page: 1, pageCount: 1 } }));
      const page = await context.newPage();
      page.setDefaultTimeout(5000);
      await page.goto(`${baseUrl}/${name}`);
      const opener = page.getByRole("button", { name: /Inspect QA part/ }).first();
      await opener.click();
      const overlay = page.locator(".secondary-detail-overlay.is-bottom");
      await overlay.waitFor();
      const modal = overlay.locator(".secondary-detail-modal");
      await page.waitForTimeout(250);
      const box = await modal.boundingBox();
      assert.ok(box, "the task detail must render a bottom panel");
      assert.ok(Math.abs((box.y + box.height) - 900) <= 1, `task detail must meet the viewport bottom at ${width}px`);
      if (width > 960) assert.ok(box.x > 0 && box.width < width, "desktop task detail must be centered rather than a right pane");
      else assert.equal(box.x, 0, "phone task detail must use the full bottom width");
      await page.getByRole("button", { name: "Close details", exact: true }).click();
      await page.getByRole("dialog").waitFor({ state: "hidden" });
      assert.equal(await opener.evaluate((element) => document.activeElement === element), true, "closing the task detail must restore focus to its opener");
      await opener.click();
      await overlay.waitFor();
      await page.keyboard.press("Escape");
      await page.getByRole("dialog").waitFor({ state: "hidden" });
      assert.equal(await opener.evaluate((element) => document.activeElement === element), true, "Escape must close the task detail and restore focus to its opener");
      console.log(`inventory task bottom detail passed at ${width}px`);
    } finally { await context.close(); }
  }
} finally {
  await browser?.close();
  await unlink(file).catch(() => {});
}
