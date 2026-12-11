import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFile, mkdir, mkdtemp, symlink } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { localLaborProductValue } from "../../frontend/src/components/workorders/labor-product-selector-model.js";
import { seedInspectionMaintenanceBase } from "./inspection-maintenance-fixture.js";
import { seedWorkorderDocumentsFixture } from "./workorder-documents-fixture.js";

const database = new URL(process.env.DATABASE_URL || "");
assert.match(database.protocol, /^postgres(?:ql)?:$/);
assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(database.hostname));
assert.match(database.pathname, /^\/inspection_maintenance_test_[a-f0-9]{32}$/);
assert.equal(process.env.RUN_INSPECTION_MAINTENANCE_INTEGRATION, "1");

const artifacts = await mkdtemp(join(tmpdir(), "workorder-recovery-browser-"));
const app = join(artifacts, "app");
const root = process.cwd();
await mkdir(app);
await copyFile(join(root, "server.js"), join(app, "server.js"));
for (const name of ["src", "shared", "node_modules", "package.json"]) {
  await symlink(join(root, name), join(app, name));
}
const runner = createServer();
await new Promise((resolve, reject) => runner.once("error", reject).listen(0, "127.0.0.1", resolve));
const { port } = runner.address();
await new Promise((resolve) => runner.close(resolve));
const base = `http://localhost:${port}`;
Object.assign(process.env, {
  PORT: String(port), HOST: "127.0.0.1", BETTER_AUTH_URL: base, AUTH_TRUSTED_ORIGINS: base,
  BETTER_AUTH_SECRET: `workflow-recovery-${randomUUID()}-${randomUUID()}`,
  NODE_ENV: "development", SAMSARA_SYNC_ON_STARTUP: "false",
  WORKORDER_STORAGE_DIR: join(artifacts, "storage"),
});
const build = spawnSync(process.execPath, [
  "node_modules/vite/bin/vite.js", "build", "--config", "frontend/vite.config.js",
  "--outDir", join(app, "frontend", "dist"),
], { stdio: "inherit" });
assert.equal(build.status, 0, "Build the browser fixture from the current source.");

const { auth } = await import("../../src/server/auth/auth.js");
const { getPool, closePool } = await import("../../src/server/db/pool.js");
const { permissionsForRole } = await import("../../src/server/auth/permissions.js");
const {
  createCustomerDocumentGrant, respondToCustomerDocument, voidCustomerDocument,
} = await import("../../src/server/modules/customer-documents/customer-documents.service.js");
const { markOperationalWorkorderDone, closeOperationalWorkorder } = await import("../../src/server/db/repositories/operational-workorders.repo.js");
const pool = getPool();
let server;
let browser;
let page;
let stage = "setup";

async function checked(response) {
  const body = await response.json();
  assert.equal(response.ok(), true, `${response.status()} ${response.url()}: ${JSON.stringify(body)}`);
  return body;
}

async function openDocuments() {
  const button = page.getByRole("button", { name: "Open documents", exact: true }).first();
  if (await button.isVisible()) await button.click();
}

try {
  const fixture = await seedInspectionMaintenanceBase(pool);
  const { companyId, locationId, officeId, otherOfficeId, mechanicId } = fixture;
  const scope = { companyId, locationId };
  const context = {
    actor: { id: officeId, role: "office" },
    companyIds: new Set([companyId]), companyRoles: new Map([[companyId, "office"]]),
    locationIds: new Set([locationId]), permissions: permissionsForRole("office"),
  };
  await pool.query("update user_company_memberships set company_id=$2,role='admin' where user_id=$1", [otherOfficeId, companyId]);
  await seedWorkorderDocumentsFixture(pool, fixture);
  const { rows: [labor] } = await pool.query(
    "select id, name, code, uom_code from local_labor_products where company_id=$1 and active=true",
    [companyId],
  );
  assert.ok(labor?.id);
  await pool.query(
    "update local_labor_products set tax_category_code='ordinary_repair_labor' where company_id=$1 and id=$2",
    [companyId, labor.id],
  );
  const partId = randomUUID();
  await pool.query(
    `insert into parts_catalog(id,company_id,normalized_part_number,part_number,description,uom_code,tracking_mode)
     values($1,$2,'WORKFLOWFEE','WORKFLOW-FEE','Replace and test primary components','ea','no_stock')`,
    [partId, companyId],
  );
  await pool.query(
    `insert into inventory_part_selling_policy_versions
       (company_id,location_id,catalog_part_id,version,method,value,currency,reason,created_by,idempotency_key,request_hash)
     values($1,$2,$3,1,'fixed',40,'USD','Browser fixture selling rate',$4,$5,$6)`,
    [companyId, locationId, partId, officeId, randomUUID(), "a".repeat(64)],
  );
  const username = `workflowoffice${randomUUID().slice(0, 8)}`;
  const password = `Workflow-${randomUUID()}!`;
  const signup = await auth.api.signUpEmail({ body: {
    name: "Workflow Office", email: `${username}@example.test`, username, displayUsername: username, password,
  } });
  await pool.query("update user_profiles set auth_user_id=$2 where id=$1", [officeId, signup.user.id]);
  server = spawn(process.execPath, [join(app, "server.js")], { env: process.env, cwd: root, stdio: "ignore" });
  let ready = false;
  for (let attempt = 0; attempt < 100 && server.exitCode == null; attempt += 1) {
    if ((await fetch(`${base}/health/live`).catch(() => null))?.ok) { ready = true; break; }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.ok(ready, "Fixture server started.");
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(12000);
  await page.goto(base);
  await page.getByLabel("Username or email", { exact: true }).fill(username);
  await page.locator("#login-password").fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.locator("#login-password").waitFor({ state: "hidden" });

  async function draftFor(label, authorizationClassification, taxCategoryCode = "ordinary_repair_labor") {
    const assetId = randomUUID();
    const unitNo = `RECOVERY-${label}`;
    await pool.query(
      `insert into assets(id,company_id,location_id,provider,unit_type,unit_no,name)
       values($1,$2,$3,'manual','Truck',$4,$4)`, [assetId, companyId, locationId, unitNo],
    );
    return (await checked(await page.request.post(`${base}/api/workorder-drafts`, { data: {
      type: "workorder", locationId, authorizationClassification,
      payload: {
        ...scope, assetId, concern: "Replace and test primary components", mechanicUserIds: [mechanicId],
        authorizationClassification,
        formData: {
          customerCompanyName: "Recovery Fleet", unitNo, unitType: "Truck", laborHours: "1",
          laborProduct: localLaborProductValue({ id: labor.id, name: labor.name, code: labor.code, uomCode: labor.uom_code, taxCategoryCode }),
          parts: [{
            catalogPartId: partId, partNo: "WORKFLOW-FEE", qty: "2", uomCode: "ea",
            trackingMode: "no_stock", repairOrder: "Replace and test primary components",
          }],
        },
        pricing: { mode: "quotation", parts: [], labor: { selection: "selling_price" } },
      },
    } }))).draft;
  }

  async function issueDisplayedDraft(draft) {
    await page.goto(`${base}/?view=create&draft=${draft.id}`);
    await page.getByRole("button", { name: "Create", exact: true }).first().waitFor();
    const close = page.getByRole("button", { name: "Close documents", exact: true }).first();
    if (await close.isVisible()) await close.click();
    await openDocuments();
    const [response] = await Promise.all([
      page.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith("/customer-documents/revisions")),
      page.getByRole("button", { name: "Issue Estimate", exact: true }).click(),
    ]);
    const { revision } = await checked(response);
    await page.getByRole("button", { name: "Refresh response", exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Issue Estimate", exact: true }).count(), 0);
    return revision;
  }

  stage = "desktop Documents preview on direct draft load";
  const optional = await draftFor("OPTIONAL", "approval_not_required");
  await page.goto(`${base}/?view=create&draft=${optional.id}`);
  await page.getByRole("button", { name: "Create", exact: true }).first().waitFor();
  await page.locator("#workorder-documents-panel .customer-document-concern")
    .getByText("Replace and test primary components", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Issue Estimate", exact: true }).waitFor();
  const create = page.getByRole("button", { name: "Create", exact: true }).first();
  await page.waitForFunction(() => [...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "Create" && !b.disabled));
  stage = "document preview follows autosave";
  const closeDocuments = page.getByRole("button", { name: "Close documents", exact: true }).first();
  if (await closeDocuments.isVisible()) await closeDocuments.click();
  const updatedConcern = "Replace and test primary components after the saved inspection";
  let allowSave;
  const saveGate = new Promise((resolve) => { allowSave = resolve; });
  const draftEndpoint = `**/api/workorder-drafts/${optional.id}`;
  const delaySave = async (route) => {
    if (route.request().method() === "PATCH") await saveGate;
    await route.continue();
  };
  await page.route(draftEndpoint, delaySave);
  try {
    await page.locator("#workorder-concern").fill(updatedConcern);
    await openDocuments();
    await page.getByText("Preparing document…", { exact: true }).waitFor();
  } finally {
    allowSave();
  }
  await page.locator(".customer-document-concern").getByText(updatedConcern, { exact: true }).waitFor();
  await page.unroute(draftEndpoint, delaySave);

  stage = "Create with a known quotation default";
  const [submitted] = await Promise.all([
    page.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith(`/workorder-drafts/${optional.id}/submit`)),
    create.click(),
  ]);
  const { workorder } = await checked(submitted);
  await page.waitForURL((url) => url.searchParams.get("workorder") === workorder.id);
  const detailUrl = page.url();

  stage = "closed Workorder Invoice and Review authorization";
  await markOperationalWorkorderDone(workorder.id, mechanicId, {
    diagnosis: "Worn components", workPerformed: "Replaced and tested components", confirmPartsInstalled: true,
  });
  await closeOperationalWorkorder(workorder.id, officeId, "Browser workflow manager approval");
  await page.goto(detailUrl);
  await page.getByRole("tab", { name: "Documents", exact: true }).click();
  await page.getByRole("button", { name: "Review Invoice", exact: true }).click();
  await page.getByRole("button", { name: "Issue final Invoice", exact: true }).click();
  await page.getByRole("button", { name: "Invoice", exact: true }).waitFor();
  await page.screenshot({ path: join(artifacts, "closed-workorder-invoice.png") });
  await page.getByRole("button", { name: "More workorder tools", exact: true }).click();
  await page.getByRole("menuitem", { name: "Review", exact: true }).click();
  await page.getByText("Customer authorization", { exact: true }).waitFor();
  const authorization = page.locator("dt").filter({ hasText: "Customer authorization" }).locator("xpath=following-sibling::dd");
  assert.equal(await authorization.textContent(), "No approval required");

  stage = "accepted Estimate activation and submitted-draft recovery";
  await page.setViewportSize({ width: 1440, height: 900 });
  const required = await draftFor("REQUIRED", "required_external_customer", "fabrication_labor");
  const accepted = await issueDisplayedDraft(required);
  assert.equal(accepted.snapshot.lines.find((line) => line.type === "labor").source.taxCategoryCode, "ordinary_repair_labor",
    "Issued tax evidence comes from the current catalog even when the draft has older picker metadata.");
  const grant = await createCustomerDocumentGrant(context, {
    ...scope, revisionId: accepted.id, expiresAt: new Date(Date.now() + 600_000).toISOString(), idempotencyKey: randomUUID(),
  });
  await respondToCustomerDocument(grant.rawToken, {
    response: "accepted", customerName: "Fleet manager", idempotencyKey: randomUUID(),
  });
  const draftUrl = `${base}/?view=create&draft=${required.id}`;
  await page.getByRole("button", { name: "Refresh response", exact: true }).click();
  let result;
  let activationCount = 0;
  const activationPath = `**/customer-documents/revisions/${accepted.id}/activate`;
  await page.route(activationPath, async (route) => {
    activationCount += 1;
    result = await checked(await route.fetch());
    await route.abort("failed");
  });
  await page.getByRole("button", { name: "Activate Workorder", exact: true }).click();
  await page.waitForURL((url) => Boolean(result?.workorderId) && url.searchParams.get("workorder") === result.workorderId);
  assert.equal(activationCount, 1, "Recover the committed Workorder without another activation request.");
  await page.goto(draftUrl);
  await page.waitForURL((url) => url.searchParams.get("workorder") === result.workorderId);
  assert.equal(await page.getByRole("button", { name: "Activate Workorder", exact: true }).count(), 0);
  assert.equal(activationCount, 1);
  await page.unroute(activationPath);

  stage = "accepted Estimate with matching charges can proceed to Invoice after repairs";
  const activatedWorkorderUrl = page.url();
  await markOperationalWorkorderDone(result.workorderId, mechanicId, {
    diagnosis: "Worn components", workPerformed: "Replaced and tested components", confirmPartsInstalled: true,
  });
  await page.goto(activatedWorkorderUrl);
  await page.getByRole("tab", { name: "Documents", exact: true }).click();
  const reviewInvoice = page.getByRole("button", { name: "Review Invoice", exact: true });
  await reviewInvoice.waitFor();
  assert.equal(await page.getByText("Estimate needs updating", { exact: true }).count(), 0);
  await page.getByText("Workorder details differ from the issued Estimate.", { exact: true }).waitFor();
  const [invoicePreview] = await Promise.all([
    page.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith("/customer-documents/previews")
      && r.request().postDataJSON().documentType === "invoice"),
    reviewInvoice.click(),
  ]);
  assert.equal((await checked(invoicePreview)).projection.totals.total, accepted.snapshot.totals.total);
  await page.getByRole("button", { name: "Issue final Invoice", exact: true }).waitFor();

  stage = "void recovery and narrow document geometry";
  const voided = await draftFor("VOID", "approval_not_required");
  const prior = await issueDisplayedDraft(voided);
  await voidCustomerDocument(context, prior.id, {
    ...scope, reason: "Correct the customer Estimate", idempotencyKey: randomUUID(),
  });
  await page.getByRole("button", { name: "Refresh response", exact: true }).click();
  const replace = page.getByRole("button", { name: "Replace Estimate", exact: true });
  await replace.waitFor();
  const description = page.locator(".customer-document-line:not(.customer-document-line-head) > :first-child").last();
  assert.ok((await description.boundingBox()).width >= 120, "The desktop side-pane description should be readable.");
  await page.screenshot({ path: join(artifacts, "voided-estimate-desktop.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  await openDocuments();
  assert.ok((await description.boundingBox()).width >= 110, "The phone description should be readable.");
  await page.screenshot({ path: join(artifacts, "voided-estimate-phone.png") });
  await replace.click();
  const [replacement] = await Promise.all([
    page.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith("/customer-documents/revisions")),
    page.getByRole("button", { name: "Issue replacement Estimate", exact: true }).click(),
  ]);
  assert.equal(replacement.request().postDataJSON().documentId, prior.documentId);
  assert.equal(replacement.request().postDataJSON().predecessorRevisionId, prior.id);
  assert.notEqual((await checked(replacement)).revision.id, prior.id);

  console.log(`PASS workflow recovery browser. Artifacts: ${artifacts}`);
} catch (error) {
  console.error(`Failed ${stage}. Artifacts: ${artifacts}`);
  await page?.screenshot({ path: join(artifacts, "failure.png") }).catch(() => {});
  if (page) console.error((await page.locator("body").innerText()).slice(0, 3500));
  throw error;
} finally {
  await browser?.close();
  if (server && server.exitCode === null) {
    server.kill("SIGTERM");
    await new Promise((resolve) => server.once("exit", resolve));
  }
  await closePool();
}
