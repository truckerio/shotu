import assert from "node:assert/strict";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { buildSync } from "esbuild";
import { chromium } from "playwright";

const { outputFiles } = buildSync({
  stdin: { contents: `import React from 'react';import{createRoot}from'react-dom/client';import{CustomerPortalPage}from'./CustomerPortalPage.jsx';createRoot(document.getElementById('root')).render(<CustomerPortalPage grant="qa-test"/>);`, resolveDir: fileURLToPath(new URL(".", import.meta.url)), loader: "jsx" },
  bundle: true, write: false, outfile: "/virtual/portal.js", platform: "browser", format: "esm", jsx: "automatic", logLevel: "silent",
});
let server, browser, base;
before(async () => {
  server = createServer((req, res) => {
    const file = outputFiles.find(x => req.url.split("?")[0] === "/" + x.path.split("/").at(-1));
    res.setHeader("content-type", file ? (req.url.endsWith(".css") ? "text/css" : "text/javascript") : "text/html");
    res.end(file?.contents || '<link rel="stylesheet" href="/portal.css"><div id="root"></div><script type="module" src="/portal.js"></script>');
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch();
});
after(async () => { await browser?.close(); await new Promise(resolve => server.close(resolve)); });
async function portal({ type = "estimate", approvalRequired = false, status = "issued", response = "pending", clock = false, onRead } = {}) {
  const page = await browser.newPage();
  if (clock) await page.clock.install();
  await page.route("**/api/customer-portal/document", route => {
    const current = onRead?.() || response;
    return route.fulfill({ json: {
      approvalRequired, canRespond: true, currentResponse: { status: current },
      grant: { allowedActions: ["customer_chat"] },
      document: { type, status, number: "QA-001", shop: { name: "QA Shop" }, total: "100", lines: [] },
    } });
  });
  await page.route("**/api/customer-portal/chat", async route => {
    if (route.request().method() === "POST") {
      const data = route.request().postDataJSON();
      await route.fulfill({ json: { message: { id: "1", senderType: "customer", senderName: data.customerName, body: data.body, createdAt: "2026-12-06T12:00:00Z" } } });
    } else await route.fulfill({ json: { messages: [] } });
  });
  await page.goto(base);
  await page.getByRole("heading", { name: "Message the shop" }).waitFor();
  return page;
}

for (const approvalRequired of [true, false]) test(`invoice copy and chat work without approval controls (approvalRequired=${approvalRequired})`, async () => {
  const page = await portal({ type: "invoice", approvalRequired, response: "not_applicable" });
  try {
    assert.match(await page.locator(".customer-portal-state").textContent(), /This invoice is for your records/);
    assert.doesNotMatch(await page.locator("main").textContent(), /estimate/i);
    assert.equal(await page.getByRole("button", { name: /approve estimate|request changes|decline/i }).count(), 0);
    await page.getByLabel("Your name").fill("QA Customer");
    await page.getByLabel("Message", { exact: true }).fill("Invoice question");
    await page.getByRole("button", { name: "Send message" }).click();
    await page.getByText("Invoice question", { exact: true }).waitFor();
  } finally { await page.close(); }
});

test("estimate approval states and discussion remain intact", async () => {
  for (const scenario of [
    { approvalRequired: false, expected: /This estimate is for your review/, button: false },
    { approvalRequired: true, expected: /Respond to this estimate/, button: true },
    { approvalRequired: true, response: "accepted", expected: /Your response is accepted/, button: false },
    { approvalRequired: true, status: "void", expected: /This estimate is void/, button: false },
  ]) {
    const page = await portal(scenario);
    try {
      assert.match(await page.locator("main").textContent(), scenario.expected);
      assert.match(await page.locator(".customer-portal-discussion").textContent(), /do not approve or change the estimate/);
      assert.equal(await page.getByRole("button", { name: "Approve estimate" }).count(), scenario.button ? 1 : 0);
      if (scenario.button) {
        await page.getByRole("button", { name: "Approve estimate" }).click();
        assert.equal(await page.getByRole("button", { name: "Confirm response" }).isVisible(), true);
      }
    } finally { await page.close(); }
  }
});


test("only an actionable estimate polls and confirmation fetches fresh eligibility", async () => {
  let informationalReads = 0;
  const informational = await portal({ clock: true, onRead: () => { informationalReads++; } });
  try {
    await informational.clock.runFor(3500);
    assert.equal(informationalReads, 1);
  } finally {
    await informational.close();
  }

  let reads = 0;
  let latest = "pending";
  let submissions = 0;
  const page = await portal({ approvalRequired: true, clock: true, onRead: () => { reads++; return latest; } });
  try {
    const request = page.waitForResponse((response) => response.url().endsWith("/api/customer-portal/document"));
    await page.clock.runFor(3100);
    await request;
    assert.equal(reads, 2, "The actionable estimate refreshes on its scheduled poll");
    const approval = page.locator(".customer-portal-response");
    await approval.getByRole("button", { name: "Approve estimate", exact: true }).click();
    await approval.getByLabel("Your name", { exact: true }).fill("QA Customer");
    await page.route("**/api/customer-portal/responses", (route) => { submissions++; return route.fulfill({ json: {} }); });
    latest = "accepted";
    await approval.getByRole("button", { name: "Confirm response", exact: true }).click();
    await page.getByRole("alert").filter({ hasText: "This Estimate is no longer available for a response." }).waitFor();
    assert.equal(reads, 3);
    assert.equal(submissions, 0);
  } finally {
    await page.close();
  }
});
