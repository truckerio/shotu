import assert from "node:assert/strict";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { buildSync } from "esbuild";
import { chromium } from "playwright";

const { outputFiles } = buildSync({
  stdin: {
    contents: `import React from 'react';import{createRoot}from'react-dom/client';
      import{CustomerRepairPortalPage}from'./CustomerRepairPortalPage.jsx';
      createRoot(document.getElementById('root')).render(<CustomerRepairPortalPage grant="qa-test"/>);`,
    resolveDir: fileURLToPath(new URL(".", import.meta.url)), loader: "jsx",
  },
  bundle: true, write: false, outfile: "/virtual/approval.js",
  platform: "browser", format: "esm", jsx: "automatic", logLevel: "silent",
});
let server, browser, base;
before(async () => {
  server = createServer((req, res) => {
    const file = outputFiles.find(x => req.url.split("?")[0] === "/" + x.path.split("/").at(-1));
    res.setHeader("content-type", file ? (req.url.endsWith(".css") ? "text/css" : "text/javascript") : "text/html");
    res.end(file?.contents || '<link rel="stylesheet" href="/approval.css"><div id="root"></div><script type="module" src="/approval.js"></script>');
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
});
async function portal(estimate) {
  const page = await browser.newPage({ viewport: { width: 390, height: 1000 } });
  await page.route("**/api/customer-repair/portal", route => route.fulfill({ json: {
    workorder: { unit: { label: "QA Truck" }, statusLabel: "In progress" },
    documents: { estimate: {
      revisionId: "estimate-1", canRespond: false,
      document: { type: "estimate", number: "EST-QA-1", revision: 1, status: "issued", total: "100", lines: [] },
      ...estimate,
    } },
  } }));
  await page.goto(base);
  await page.getByRole("button", { name: "View estimate", exact: true }).waitFor();
  return page;
}

for (const approvalRequired of [false, undefined]) {
  test(`optional approval uses clear wording in summary and document (approvalRequired=${approvalRequired})`, async () => {
    const page = await portal({ approvalRequired, response: { status: "not_applicable" } });
    try {
      const summary = page.locator(".repair-document-summary");
      assert.match(await summary.textContent(), /No approval required/);
      assert.doesNotMatch(await summary.textContent(), /not applicable/);
      await page.getByRole("button", { name: "View estimate", exact: true }).click();
      const response = page.getByRole("region", { name: "Estimate response", exact: true });
      assert.equal((await response.getByRole("status").textContent()).trim(), "No approval required");
      assert.equal(await response.getByRole("button").count(), 0);
    } finally { await page.close(); }
  });
}

test("accepted estimate remains approved in summary and document", async () => {
  const page = await portal({ approvalRequired: true, response: { status: "accepted" } });
  try {
    assert.match(await page.locator(".repair-document-summary").textContent(), /Approved/);
    await page.getByRole("button", { name: "View estimate", exact: true }).click();
    const response = page.getByRole("region", { name: "Estimate response", exact: true });
    assert.equal((await response.getByRole("status").textContent()).trim(), "Estimate approved");
    assert.equal(await response.getByRole("button").count(), 0);
  } finally { await page.close(); }
});

test("required pending estimate still offers customer approval", async () => {
  const page = await portal({ approvalRequired: true, canRespond: true, response: { status: "pending" } });
  try {
    assert.match(await page.locator(".repair-document-summary").textContent(), /Awaiting your approval/);
    await page.getByRole("button", { name: "View estimate", exact: true }).click();
    const response = page.getByRole("region", { name: "Estimate response", exact: true });
    assert.equal((await response.getByRole("status").textContent()).trim(), "Awaiting your approval");
    await response.getByRole("button", { name: "Approve estimate", exact: true }).click();
    assert.equal(await response.getByLabel("Your name", { exact: true }).isVisible(), true);
    assert.equal(await response.getByRole("button", { name: "Confirm response", exact: true }).isVisible(), true);
  } finally { await page.close(); }
});
