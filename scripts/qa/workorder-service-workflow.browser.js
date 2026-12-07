import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
import { seedDemoFoundation } from "../demo/foundation.js";
import { seedDemoPurchases, seedDemoStockFollowups } from "../demo/stock-scenarios.js";
import { seedDemoServiceScenarios } from "../demo/service-scenarios.js";
import { enableDemoAccess } from "../demo/demo-access.js";
import { seedMaintenanceFixture } from "./inspection-maintenance-fixture.js";
import { checkCompletedWorkorder, checkLegacyMaintenance } from "./workorder-service-checks.js";
import { checkCustomerInvoicePayments } from "./customer-payments-browser-checks.js";
import { createCustomerDocumentGrant } from "../../src/server/db/repositories/customer-documents.repo.js";
import { createRepairGrant } from "../../src/server/db/repositories/customer-repair-portal.repo.js";
import { issueCustomerDocument, previewCustomerDocument, voidCustomerDocument } from "../../src/server/modules/customer-documents/customer-documents.service.js";

const target = new URL(process.env.DATABASE_URL || "");
if (!["localhost", "127.0.0.1", "[::1]"].includes(target.hostname)
  || !/^\/inspection_maintenance_test_[a-f0-9]{32}$/.test(target.pathname)
  || process.env.RUN_INSPECTION_MAINTENANCE_INTEGRATION !== "1") {
  throw new Error("The service browser check requires the inspection runner's disposable loopback PostgreSQL database.");
}

const listener = createServer();
listener.listen(0, "127.0.0.1");
await once(listener, "listening");
const { port } = listener.address();
listener.close();
await once(listener, "close");
const base = `http://127.0.0.1:${port}`;
const storage = await mkdtemp(join(tmpdir(), "workorder-service-browser-"));
const systemChrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
Object.assign(process.env, {
  HOST: "127.0.0.1", PORT: String(port), BETTER_AUTH_URL: base, AUTH_TRUSTED_ORIGINS: base,
  NODE_ENV: "development", SAMSARA_SYNC_ON_STARTUP: "false", WORKORDER_STORAGE_DIR: storage,
  CHROME_PATH: process.env.CHROME_PATH || (existsSync(systemChrome) ? systemChrome : chromium.executablePath()),
});

const { getPool, closePool } = await import("../../src/server/db/pool.js");
const pool = getPool();
const steps = new Map();
const step = async (key, fn) => {
  if (!steps.has(key)) steps.set(key, await fn());
  return steps.get(key);
};

let browser;
let server;
let serverLog = "";
let passed = false;

async function waitForServer() {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (server.exitCode !== null) throw new Error(`Disposable app exited: ${serverLog.slice(-2000)}`);
    try {
      if ((await fetch(`${base}/health/live`)).ok) return;
    } catch {}
    await delay(100);
  }
  throw new Error(`Disposable app failed to start: ${serverLog.slice(-2000)}`);
}

async function signIn(account, width) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, locale: "en-US" });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  await page.goto(base);
  await page.getByLabel("Username or email", { exact: true }).fill(account.username);
  await page.locator("#login-password").fill(account.password);
  const signInResponse = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/auth/sign-in/username");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  assert.equal((await signInResponse).status(), 200);
  await page.locator("#login-password").waitFor({ state: "hidden" });
  return { context, page };
}

async function openToolsTab(page, name) {
  await page.locator(".detail-context-bar").waitFor();
  const tab = page.getByRole("tab", { name, exact: true });
  if (!await tab.isVisible()) {
    await page.getByRole("button", { name: "Open workorder tools", exact: true }).click();
  }
  await tab.click();
}

async function assertPageWidth(page) {
  const geometry = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth, content: document.documentElement.scrollWidth,
  }));
  assert.ok(geometry.content <= geometry.viewport + 1, JSON.stringify(geometry));
}

async function verifyInvoiceExport(page, job) {
  await openToolsTab(page, "Documents");
  const render = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/customer-documents/export", { timeout: 25000 });
  const downloading = page.waitForEvent("download", { timeout: 25000 });
  downloading.catch(() => {});
  await page.getByRole("button", { name: "Download PDF", exact: true }).click();
  const rendered = await render;
  assert.equal(rendered.status(), 200, rendered.ok() ? "" : await rendered.text());
  const download = await downloading;
  assert.match(download.suggestedFilename(), /^Invoice-.*\.pdf$/);
  const bytes = await readFile(await download.path());
  assert.equal(bytes.subarray(0, 5).toString("ascii"), "%PDF-");
  const unauthenticated = await fetch(`${base}/api/customer-documents/revisions/${job.invoiceId}/payments`);
  assert.equal(unauthenticated.status, 401);
}

async function verifyServicePlan(page, job) {
  await openToolsTab(page, "Service");
  const description = "QA inspect charge-air hose next visit";
  await page.getByRole("button", { name: "Plan service", exact: true }).click();
  const work = page.getByRole("textbox", { name: /^Work to do/ });
  await work.fill(description);
  const serviceForm = page.locator(".vehicle-service-form");
  await serviceForm.getByRole("button", { name: /Next shop visit/ }).click();
  await page.getByRole("option", { name: "By date", exact: true }).click();
  await serviceForm.getByRole("button", { name: /Open calendar for Due date/ }).click();
  const dateCalendar = page.getByRole("dialog", { name: "Due date calendar", exact: true });
  await dateCalendar.locator(".date-picker-calendar-cell:not([data-outside-month]):not([data-disabled])").first().click();
  await dateCalendar.waitFor({ state: "hidden" });
  assert.match(await serviceForm.locator(".date-picker-input").textContent(), /\d/);
  await serviceForm.getByRole("button", { name: /By date/ }).click();
  await page.getByRole("option", { name: "Next shop visit", exact: true }).click();
  await openToolsTab(page, "Documents");
  await openToolsTab(page, "Service");
  assert.equal(await work.inputValue(), description, "Service draft survives a tab switch");
  const path = `/api/service-plans/workorders/${job.workorderId}`;
  const save = page.getByRole("button", { name: "Save plan", exact: true });
  const nextSave = () => page.waitForResponse((response) =>
    new URL(response.url()).pathname === path && response.request().method() === "POST");
  // Submit malformed data once to the real route. A server validation error
  // must leave the operator's actual draft in place for a safe retry.
  await page.route(`**${path}`, (route) => {
    const request = route.request();
    const body = request.postDataJSON();
    return route.continue({ postData: { ...body, expectedScope: null } });
  }, { times: 1 });
  const invalid = nextSave();
  await save.click();
  assert.equal((await invalid).status(), 400);
  await page.locator(".vehicle-service-form").getByRole("alert").waitFor();
  assert.equal(await work.inputValue(), description);
  const saved = nextSave();
  await save.click();
  const response = await saved;
  assert.ok([200, 201].includes(response.status()), await response.text());
  await page.getByText("Plan saved.", { exact: true }).waitFor();
  await page.getByText(description, { exact: true }).waitFor();
  await page.reload();
  await openToolsTab(page, "Service");
  await page.getByText(description, { exact: true }).waitFor();
  await assertPageWidth(page);
}

async function verifyHistoricalInvoiceLinks(fixture, job) {
  const row = (await pool.query(
    `select revision.company_id,revision.location_id,revision.document_id,
            revision.recipient_snapshot,workorder.progress_version
       from customer_document_revisions revision
       join customer_documents document on document.id=revision.document_id and document.company_id=revision.company_id
       join operational_workorders workorder on workorder.id=document.workorder_id and workorder.company_id=document.company_id
      where revision.id=$1`,
    [job.invoiceId],
  )).rows[0];
  const context = fixture.context("office", row.location_id);
  const scope = { companyId: row.company_id, locationId: row.location_id };
  const input = {
    ...scope, documentType: "invoice",
    source: { kind: "workorder", id: job.workorderId, expectedVersion: row.progress_version },
  };
  const { projection, reconciliation } = await previewCustomerDocument(context, input);
  const { revision } = await issueCustomerDocument(context, {
    ...input, documentId: row.document_id, predecessorRevisionId: job.invoiceId,
    workorderId: job.workorderId, expectedFinancialFingerprint: projection.financialFingerprint,
    expectedReconciliationHash: reconciliation.reconciliationHash,
    recipient: { channel: "link", customerId: row.recipient_snapshot.customerId }, idempotencyKey: randomUUID(),
  });
  const grantScope = {
    ...scope, actorId: context.actor.id, workorderId: job.workorderId,
    expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(), requestHash: "a".repeat(64),
  };
  const standalone = await createCustomerDocumentGrant({ ...grantScope, revisionId: revision.id, idempotencyKey: randomUUID() });
  const repair = await createRepairGrant({ ...grantScope, idempotencyKey: randomUUID() });
  await voidCustomerDocument(context, revision.id, {
    ...scope, reason: "QA voided invoice lifecycle", idempotencyKey: randomUUID(),
  });

  const page = await browser.newPage({ viewport: { width: 390, height: 900 }, locale: "en-US" });
  page.setDefaultTimeout(10000);
  const checkHistoricalDocument = async (status) => {
    const paper = page.getByRole("article", { name: /^Invoice / });
    await page.getByRole("status").filter({ hasText: new RegExp(`^${status}$`) }).waitFor();
    await paper.getByText("Historical copy", { exact: true }).waitFor();
    await paper.getByText("Original invoice total", { exact: true }).waitFor();
    assert.equal(await paper.getByText("Amount due", { exact: true }).count(), 0);
    assert.equal(await page.getByText("Balance due", { exact: true }).count(), 0);
  };
  try {
    await page.goto(`${base}/${job.invoiceLinkFragment}`);
    await checkHistoricalDocument("Invoice superseded");
    // Reload the app so the standalone router establishes the new grant.
    await page.goto(`${base}/?qa=voided#customerDocument=${standalone.rawToken}`);
    await checkHistoricalDocument("Invoice voided");
    await page.goto(`${base}/?qa=repair#customerRepair=${repair.rawToken}`);
    const cards = page.getByRole("region", { name: "Repair documents", exact: true });
    await cards.getByText("Invoice voided", { exact: true }).waitFor();
    await page.getByText(/^Document history/).click();
    await page.getByText(/Invoice superseded/).waitFor();
    await cards.getByRole("button", { name: "View invoice", exact: true }).click();
    await checkHistoricalDocument("Invoice voided");
  } finally {
    await page.context().close();
  }
}

async function maintenanceWorkorder() {
  const fixture = await seedMaintenanceFixture(pool);
  const workorderId = randomUUID();
  await pool.query(
    `insert into operational_workorders(id,company_id,location_id,asset_id,serial,created_by_user_id,status,concern,form_data)
      values($1,$2,$3,$4,'WO-MAINTENANCE-QA',$5,'accepted','QA request for current vehicle','{}')`,
    [workorderId, fixture.companyId, fixture.locationId, fixture.assetId, fixture.officeId],
  );
  const { auth } = await import("../../src/server/auth/auth.js");
  const username = "maintenanceqa" + randomUUID().slice(0, 8);
  const password = randomUUID();
  const email = `${username}@example.invalid`;
  const account = await auth.api.signUpEmail({ body: { username, displayUsername: username, password, email, name: "QA maintenance office" } });
  await pool.query("update user_profiles set auth_user_id=$2,contact_email=$3 where id=$1", [fixture.officeId, account.user.id, email]);
  return { workorderId, credentials: { username, password } };
}

async function verifySelectedVehicleReminder(page, job) {
  const response = await page.request.get(`${base}/api/office/workorders/${job.workorderId}`);
  assert.equal(response.status(), 200);
  const { workorder } = await response.json();
  const unit = workorder.formData.unitNo;
  const customer = workorder.formData.customerCompanyName;
  const description = "QA inspect charge-air hose next visit";
  await page.goto(`${base}/?view=create`);
  await page.getByRole("combobox", { name: "Unit", exact: true }).fill(unit);
  await page.getByRole("option", { name: `${unit} Truck`, exact: true }).click();
  await page.getByRole("textbox", { name: "Customer", exact: true }).fill(customer);
  await page.getByRole("region", { name: "Upcoming work", exact: true }).getByText(description, { exact: true }).waitFor();
  await page.getByRole("textbox", { name: "Customer", exact: true }).fill("DEMO Valley Freight");
  await page.getByText(description, { exact: true }).waitFor({ state: "hidden" });
  await page.getByRole("textbox", { name: "Customer", exact: true }).fill(customer);
  await page.getByRole("region", { name: "Upcoming work", exact: true }).getByText(description, { exact: true }).waitFor();
  await page.getByText("Draft saved", { exact: true }).first().waitFor();
  await page.reload();
  await page.getByRole("region", { name: "Upcoming work", exact: true }).getByText(description, { exact: true }).waitFor();
  await assertPageWidth(page);
}

async function stockDigest() {
  const tables = [
    "inventory_items", "inventory_stock_movements", "inventory_serialized_units",
    "inventory_stock_tasks", "inventory_stock_task_events",
  ];
  return Promise.all(tables.map(async (table) => {
    const result = await pool.query(`select count(*)::int as rows,
      md5(coalesce(string_agg(to_jsonb(entry)::text, E'\\n' order by id), '')) as hash from ${table} entry`);
    return { table, ...result.rows[0] };
  }));
}

async function frozenInvoices(jobs) {
  return (await pool.query(
    `select revision.id, revision.snapshot, revision.content_hash, workorder.status, workorder.progress_version, workorder.form_data
     from customer_document_revisions revision
     join customer_documents document on document.id=revision.document_id and document.company_id=revision.company_id
     join operational_workorders workorder on workorder.id=document.workorder_id and workorder.company_id=document.company_id
     where revision.id=any($1::uuid[]) order by revision.id`,
    [jobs.map((job) => job.invoiceId)],
  )).rows;
}

try {
  const fixture = await seedDemoFoundation(pool, { step });
  await seedDemoPurchases(fixture);
  const scenarios = await seedDemoServiceScenarios(fixture);
  await seedDemoStockFollowups(fixture, scenarios);
  await enableDemoAccess(fixture);
  const credentials = steps.get("access:private-credentials");
  const [required, optional] = scenarios.completed;
  const jobs = [required, optional];
  const authorization = (await pool.query(
    "select classification from workorder_authorization_events where workorder_id=any($1::uuid[]) order by classification",
    [jobs.map((job) => job.workorderId)],
  )).rows.map((row) => row.classification);
  assert.deepEqual(authorization, ["approval_not_required", "required_external_customer"]);
  const legacy = await maintenanceWorkorder();
  const stockBefore = await stockDigest();
  const invoicesBefore = await frozenInvoices(jobs);
  assert.ok(invoicesBefore.every((entry) => entry.status === "closed"));

  server = spawn(process.execPath, ["server.js"], { env: process.env, stdio: ["ignore", "pipe", "pipe"] });
  server.stdout.on("data", (chunk) => { serverLog += chunk; });
  server.stderr.on("data", (chunk) => { serverLog += chunk; });
  await waitForServer();
  browser = await chromium.launch({ headless: true });
  const desktop = await signIn(credentials.office, 1440);
  await checkCompletedWorkorder(desktop.page, { base, workorderId: required.workorderId });
  await verifyInvoiceExport(desktop.page, required);
  const desktopPayment = await checkCustomerInvoicePayments(desktop.page, { total: required.totals.total, checkStaleRead: true });
  await assertPageWidth(desktop.page);

  const mobile = await signIn(credentials.office, 390);
  await mobile.page.goto(`${base}/?workorder=${optional.workorderId}&section=service`);
  const table = mobile.page.locator(".used-parts-one-page-table");
  await table.waitFor();
  await mobile.page.getByRole("tab", { name: "Service", exact: true }).waitFor();
  assert.equal(await mobile.page.getByRole("tab", { name: "Service", exact: true }).getAttribute("aria-selected"), "true", "Mobile Service deep link keeps Tools open");
  assert.equal(await table.locator("input:visible,textarea:visible").count(), 0);
  assert.equal(await table.getByRole("button", { name: /Choose labor product|Remove labor selection/ }).count(), 0);
  await mobile.page.getByText("Invoice total", { exact: true }).waitFor();
  await assertPageWidth(mobile.page);
  await verifyInvoiceExport(mobile.page, optional);
  const mobilePayment = await checkCustomerInvoicePayments(mobile.page, { total: optional.totals.total });
  await verifyServicePlan(mobile.page, optional);
  for (const width of [320, 768]) {
    await mobile.page.setViewportSize({ width, height: 900 });
    await openToolsTab(mobile.page, "Service");
    await mobile.page.getByText("QA inspect charge-air hose next visit", { exact: true }).waitFor();
    await assertPageWidth(mobile.page);
  }

  await verifySelectedVehicleReminder(mobile.page, optional);

  const customer = await browser.newPage({ viewport: { width: 390, height: 900 }, locale: "en-US" });
  await customer.goto(`${base}/${optional.invoiceLinkFragment}`);
  await customer.getByText("Part paid", { exact: true }).waitFor();
  await customer.getByText(mobilePayment.balanceDue, { exact: true }).waitFor();
  assert.equal(await customer.getByText("QA check 1234", { exact: true }).count(), 0);

  const legacyOffice = await signIn(legacy.credentials, 1440);
  await checkLegacyMaintenance(legacyOffice.page, { base, workorderId: legacy.workorderId });
  await verifyHistoricalInvoiceLinks(fixture, scenarios.completed[2]);

  assert.deepEqual(await stockDigest(), stockBefore, "Payments and planned service leave stock balances, movements, serials and tasks intact");
  assert.deepEqual(await frozenInvoices(jobs), invoicesBefore, "Issued invoice snapshots and closed workorders stay unchanged");
  passed = true;
  console.log(JSON.stringify({ approval: "required and not required", desktop: desktopPayment, mobile: mobilePayment, service: "draft, server error, save, reload", maintenance: "existing workorder finding restored", publicInvoiceHistory: "superseded and voided displayed in standalone and repair portals", preservedStockTables: stockBefore.length }));
} finally {
  try {
    if (!passed && browser) {
      for (const [index, context] of browser.contexts().entries()) {
        await context.pages()[0]?.screenshot({ path: join(storage, `failure-${index}.png`), timeout: 5000 }).catch(() => {});
      }
      console.error(`Failure screenshots and storage: ${storage}`);
    }
    await browser?.close();
    if (server && server.exitCode === null) {
      const exited = once(server, "exit");
      server.kill("SIGTERM");
      const killTimer = setTimeout(() => server.kill("SIGKILL"), 2000);
      try { await exited; } finally { clearTimeout(killTimer); }
    }
  } finally {
    await closePool();
    if (passed) await rm(storage, { recursive: true, force: true });
  }
}
