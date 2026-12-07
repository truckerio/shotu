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

async function reportPortal({ failFirst = false } = {}) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  let reports = 0;
  await page.route('**/api/customer-repair/portal', route => route.fulfill({ json: {
    workorder: { unit: { label: 'QA Truck' }, status: 'In progress' }, documents: {}, truckReport: { enabled: true },
  } }));
  await page.route('**/api/customer-repair/portal/truck-report?*', route => {
    reports += 1;
    if (failFirst && reports === 1) return route.fulfill({ status: 503, json: { error: 'Report temporarily unavailable' } });
    return route.fulfill({ json: { asset: { label: 'QA Truck', type: 'Truck' }, currentRepair: { status: 'Complete' }, coverage: { notice: 'Recorded shop work only.', hasMore: false }, history: [{ serviceId: 'service-1', completedAt: '2026-11-30T12:00:00Z', description: 'Filter service', invoice: { revisionId: 'invoice-1' } }] } });
  });
  await page.route('**/api/customer-repair/portal/truck-report/documents/invoice-1', route => route.fulfill({ json: { document: { document: { type: 'invoice', number: 'INV-QA', revision: 1, state: 'issued' }, totals: { currency: 'USD', subtotal: '100.00', tax: '0.00', total: '100.00' }, lines: [] }, canRespond: false } }));
  await page.goto(base); await page.getByRole('button', { name: 'View truck report', exact: true }).click();
  return { page, reports: () => reports };
}

test('truck report opens an invoice as one focused document and returns to history', async () => {
  const { page } = await reportPortal();
  try {
    await page.getByRole('button', { name: 'View invoice', exact: true }).click();
    await page.getByRole('region', { name: 'Invoice', exact: true }).waitFor();
    assert.equal(await page.getByRole('heading', { name: 'Completed service', exact: true }).count(), 0, 'Invoice replaces the report instead of appearing below the fold');
    assert.equal(await page.getByRole('button', { name: 'Approve estimate', exact: true }).count(), 0);
    await page.getByRole('button', { name: 'Back to report', exact: true }).click();
    await page.getByRole('heading', { name: 'Completed service', exact: true }).waitFor();
  } finally { await page.close(); }
});

test('existing Refresh recovers a failed truck report without leaving the report screen', async () => {
  const { page, reports } = await reportPortal({ failFirst: true });
  try {
    await page.getByRole('alert').filter({ hasText: 'Report temporarily unavailable' }).waitFor();
    await page.getByRole('button', { name: 'Refresh', exact: true }).click();
    await page.getByRole('heading', { name: 'Completed service', exact: true }).waitFor();
    assert.equal(reports(), 2);
    assert.equal(new URL(page.url()).searchParams.get('repairView'), 'truck-report');
  } finally { await page.close(); }
});

test('report refresh recovers independently when the repair status refresh fails', async () => {
  const { page, reports } = await reportPortal({ failFirst: true });
  try {
    await page.getByRole('alert').filter({ hasText: 'Report temporarily unavailable' }).waitFor();
    await page.route('**/api/customer-repair/portal', route => route.fulfill({ status: 409, json: { error: 'Repair status changed. Try again.' } }));
    await page.getByRole('button', { name: 'Refresh', exact: true }).click();
    await page.getByRole('heading', { name: 'Completed service', exact: true }).waitFor({ timeout: 2500 });
    assert.equal(reports(), 2, 'The report refresh is independent of the parent status refresh');
  } finally { await page.close(); }
});


test("repair invoice hides the last payment balance after authorization refresh fails", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  let available = true;
  await page.route("**/api/customer-repair/portal", (route) => available ? route.fulfill({ json: {
    workorder: { unit: { label: "QA Truck" }, statusLabel: "Complete" },
    documents: { invoice: {
      revisionId: "invoice-1", invoiceStatus: "issued",
      document: { type: "invoice", number: "INV-QA-1", status: "issued", currency: "USD", total: "100.00", lines: [] },
      paymentSummary: { status: "part_paid", currency: "USD", invoiceTotal: "100.00", received: "40.00", balanceDue: "60.00", creditOwed: null, historyConfirmed: true },
    } },
  } }) : route.fulfill({ status: 404, json: { error: "This customer repair link is unavailable." } }));
  try {
    await page.goto(base);
    await page.getByRole("button", { name: "View invoice", exact: true }).click();
    await page.getByText("Balance due", { exact: true }).waitFor();
    available = false;
    await page.getByRole("button", { name: "Refresh", exact: true }).click();
    await page.getByRole("alert").filter({ hasText: "This customer repair link is unavailable." }).waitFor();
    assert.equal(await page.getByText("Balance due", { exact: true }).count(), 0);
    assert.equal(await page.getByText("Net received", { exact: true }).count(), 0);
    available = true;
    await page.getByRole("button", { name: "Refresh", exact: true }).click();
    await page.getByText("Balance due", { exact: true }).waitFor();
  } finally {
    await page.close();
  }
});
