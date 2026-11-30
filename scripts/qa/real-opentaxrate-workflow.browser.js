import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { copyFile, mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
import { seedInspectionMaintenanceBase } from "./inspection-maintenance-fixture.js";
import { seedWorkorderDocumentsFixture } from "./workorder-documents-fixture.js";

assert.equal(process.env.RUN_REAL_OPENTAXRATE_WORKFLOW, "1", "Set RUN_REAL_OPENTAXRATE_WORKFLOW=1 to run the live tax check.");
assert.equal(process.env.RUN_INSPECTION_MAINTENANCE_INTEGRATION, "1", "Run through the disposable inspection database runner.");
const database = new URL(process.env.DATABASE_URL || "");
assert.match(database.protocol, /^postgres(?:ql)?:$/);
assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(database.hostname));
assert.match(database.pathname, /^\/inspection_maintenance_test_[a-f0-9]{32}$/);

const provider = "http://127.0.0.1:8301";
const shopAddress = "13220 Central Ave, Chino, CA 91710";
const zip = "91710";
const providerDate = new Date().toISOString().slice(0, 10);
const query = { state: "CA", street: "13220 Central Ave", city: "Chino", zip, date: providerDate };
const liveRateUrl = new URL("/v1/rate", provider);
liveRateUrl.search = new URLSearchParams({ ...query, code: "goods.general,service.goods.repair" });
const rateResponse = await fetch(liveRateUrl, {
  headers: { accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(15000),
}).catch(() => null);
assert.ok(rateResponse?.ok, `Real OpenTaxRate must return a rate at ${provider} (HTTP ${rateResponse?.status || "unavailable"}).`);
const rate = await rateResponse.json();
assert.equal(rate.state, "CA");
assert.ok(Number.isFinite(rate.rate) && rate.rate > 0 && rate.rate < 1, "Live provider must report nonzero California tax.");
assert.match(rate.source, /CDTFA/i, "The California lookup must identify the official rate source.");
assert.equal(rate.match, "authority");
assert.ok(Array.isArray(rate.parts) && rate.parts.length > 0);
assert.ok(Math.abs(rate.parts.reduce((total, item) => total + item.rate, 0) - rate.rate) < 1e-9);
const taxCents = Math.round(8000 * rate.rate);
const expectedTax = (taxCents / 100).toFixed(2);
const expectedTotal = ((18000 + taxCents) / 100).toFixed(2);

const artifacts = await mkdtemp(join(tmpdir(), "real-opentaxrate-workflow-"));
const app = join(artifacts, "app");
const root = process.cwd();
await mkdir(app);
await copyFile(join(root, "server.js"), join(app, "server.js"));
for (const name of ["src", "shared", "node_modules", "package.json"]) {
  await symlink(join(root, name), join(app, name));
}
const listener = createServer();
await new Promise((resolve, reject) => listener.once("error", reject).listen(0, "127.0.0.1", resolve));
const { port } = listener.address();
await new Promise((resolve) => listener.close(resolve));
const base = `http://localhost:${port}`;
Object.assign(process.env, {
  PORT: String(port), HOST: "127.0.0.1", BETTER_AUTH_URL: base, AUTH_TRUSTED_ORIGINS: base,
  BETTER_AUTH_SECRET: `live-tax-${randomUUID()}-${randomUUID()}`,
  NODE_ENV: "development", SAMSARA_SYNC_ON_STARTUP: "false",
  WORKORDER_STORAGE_DIR: join(artifacts, "storage"),
  OPENTAXRATE_URL: provider,
});
delete process.env.QA_LOCATION_TAX_PROVIDER;
delete process.env.OPENTAXRATE_ADDRESS_URL;
delete process.env.OPENTAXRATE_API_KEY;

const build = spawnSync(process.execPath, [
  "node_modules/vite/bin/vite.js", "build", "--config", "frontend/vite.config.js",
  "--outDir", join(app, "frontend", "dist"),
], { stdio: "inherit" });
assert.equal(build.status, 0, "Build the current application into the isolated browser runtime.");

const { auth } = await import("../../src/server/auth/auth.js");
const { getPool, closePool } = await import("../../src/server/db/pool.js");
const { postLocalInventoryReceipt } = await import("../../src/server/db/repositories/local-inventory.repo.js");
const { createInventoryPosition, moveInventoryPosition, readPartPositions } =
  await import("../../src/server/modules/inventory/inventory-positions.service.js");
const pool = getPool();
let server;
let browser;
let page;
let stage = "seed disposable shop";

async function checked(response) {
  const body = await response.json().catch(() => ({}));
  assert.ok(response.ok(), `HTTP ${response.status()} ${new URL(response.url()).pathname} ${body.code || ""} ${body.message || ""}`);
  return body;
}

async function postByClick(target, path, button) {
  const [response] = await Promise.all([
    target.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname.endsWith(path)),
    button.click(),
  ]);
  return checked(response);
}

async function seedStock(fixture, catalogPartId) {
  const { companyId, locationId, officeId, officeContext } = fixture;
  const runId = randomUUID();
  const receiptId = randomUUID();
  const requestHash = createHash("sha256").update(receiptId).digest("hex");
  const draft = {
    invoiceNumber: { value: "BRAKE-STOCK-1" },
    vendorName: { value: "Brake Parts Supplier" },
    currency: { value: "USD" },
    lines: [{ partNumber: { value: "BRAKE-1" }, quantity: { value: 6 }, unitPrice: { value: 10 } }],
  };
  await pool.query(
    `insert into invoice_extraction_runs
      (id,company_id,location_id,created_by,reviewed_by,document_hash,file_name,mime_type,
       byte_size,idempotency_key,status,provider,model,prompt_version,reviewed_draft,reviewed_at)
     values($1,$2,$3,$4,$4,$5,'stock.pdf','application/pdf',1,$6,'reviewed','qa','qa','qa-v1',$7,now())`,
    [runId, companyId, locationId, officeId, requestHash, randomUUID(), JSON.stringify(draft)],
  );
  const receipt = await postLocalInventoryReceipt({
    receiptId, runId, actorId: officeId, companyIds: [companyId], locationIds: [locationId],
    idempotencyKey: randomUUID(), requestHash, reviewedRunVersion: 1,
    physicalConfirmation: "all_received_undamaged", confirmationHash: requestHash, labelBatchId: null,
    postingRoute: "no_purchase_order", noPurchaseOrderReason: "Live tax workflow fixture stock",
    lines: [{
      id: randomUUID(), lineIndex: 0, catalogPartId, normalizedPartNumber: "BRAKE1", partNumber: "BRAKE-1",
      description: "Brake hose", quantity: 6, acceptedQuantity: 6, uomCode: "ea", trackingMode: "quantity",
      currency: "USD", unitCost: 10, lineTotal: 60, costSource: "invoice_line", serializedUnits: [],
    }],
  });
  assert.equal(receipt.kind, "posted");
  const { position } = await createInventoryPosition(locationId, {
    code: "BRAKE-BIN", name: "Brake parts", kind: "bin", usage: "storage", canStore: true,
    isPickable: true, idempotencyKey: randomUUID(),
  }, officeContext);
  const stock = await readPartPositions(catalogPartId, locationId, officeContext);
  const receiving = stock.positions.find((row) => row.usage === "receiving");
  assert.equal(receiving.available, 6);
  await moveInventoryPosition(catalogPartId, locationId, {
    fromPositionId: receiving.id, toPositionId: position.id, quantity: 6,
    expectedSourceVersion: Number(receiving.version), idempotencyKey: randomUUID(), reason: "Put away received brake hoses",
  }, officeContext);
}

async function createAccount(id, role) {
  const username = `livetax${role}${randomUUID().slice(0, 8)}`;
  const password = `LiveTax-${randomUUID()}!`;
  const signup = await auth.api.signUpEmail({ body: {
    name: `QA ${role}`, email: `${username}@example.test`, username, displayUsername: username, password,
  } });
  await pool.query("update user_profiles set auth_user_id=$2 where id=$1", [id, signup.user.id]);
  return { username, password };
}

async function signIn(target, { username, password }) {
  await target.goto(base);
  try {
    await target.getByLabel("Username or email", { exact: true }).fill(username);
    await target.locator("#login-password").fill(password);
    await target.getByRole("button", { name: "Sign in", exact: true }).click();
    await target.locator("#login-password").waitFor({ state: "hidden" });
  } catch {
    throw new Error("Sign in to the disposable application.");
  }
}

async function screenshot(target, name) {
  await target.screenshot({ path: join(artifacts, `${name}.png`), fullPage: true });
}

async function openWorkorderTool(name) {
  const open = page.getByRole("button", { name: "Open workorder tools", exact: true });
  if (await open.isVisible()) await open.click();
  await page.getByRole("tab", { name, exact: true }).click();
}

async function savedRevision(id) {
  const { rows: [revision] } = await pool.query(
    "select snapshot,content_hash from customer_document_revisions where id=$1",
    [id],
  );
  assert.match(revision?.content_hash || "", /^[a-f0-9]{64}$/);
  return revision;
}

function verifyCharges(projection, profileVersionId) {
  assert.equal(projection.taxProfileVersionId, profileVersionId);
  assert.equal(projection.totals.currency, "USD");
  assert.equal(projection.totals.subtotal, "180.00");
  assert.equal(projection.totals.tax, expectedTax);
  assert.equal(projection.totals.total, expectedTotal);
  assert.equal(projection.lines.length, 2);
  const labor = projection.lines.find((line) => line.type === "labor");
  const parts = projection.lines.find((line) => line.type === "part");
  assert.equal(Number(labor.quantity), 1);
  assert.equal(Number(labor.unitPrice), 100);
  assert.equal(labor.tax, "0.00");
  assert.equal(labor.taxTreatment, "out_of_scope");
  assert.equal(Number(parts.quantity), 2);
  assert.equal(Number(parts.unitPrice), 40);
  assert.equal(parts.tax, expectedTax);
  assert.equal(parts.taxTreatment, "exclusive");
  assert.ok(Math.abs(parts.taxComponents.reduce((sum, component) => sum + Number(component.rate), 0) - rate.rate * 100) < 1e-8);
  assert.equal(labor.taxCategory, "ordinary_repair_labor");
  assert.equal(parts.taxCategory, "replacement_part");
  for (const line of [labor, parts]) {
    assert.equal(line.source.taxCategoryCode, line.taxCategory);
    assert.equal(line.source.transactionContext, "ordinary_retail_repair");
    assert.ok(Number(line.source.taxSetupVersion) >= 1);
  }
}

async function verifyStaffPdf(revisionId, label) {
  const response = await page.request.post(`${base}/api/customer-documents/export`, { data: { revisionId } });
  assert.equal(response.status(), 200, `${label} PDF export succeeds.`);
  assert.match(response.headers()["content-type"] || "", /^application\/pdf/);
  assert.match((await response.body()).subarray(0, 8).toString("ascii"), /^%PDF-/);
}

async function verifyMobileDocument(target, label) {
  await target.setViewportSize({ width: 390, height: 844 });
  await target.evaluate(() => document.fonts.ready);
  const geometry = await target.evaluate(() => ({ document: document.documentElement.scrollWidth, viewport: innerWidth }));
  assert.ok(geometry.document <= geometry.viewport + 1, `${label} fits the phone viewport.`);
  await screenshot(target, `${label}-phone`);
  await target.setViewportSize({ width: 1440, height: 900 });
}

function taxEvidence(projection) {
  return projection.lines.map((line) => ({
    type: line.type,
    taxCategory: line.taxCategory,
    tax: line.tax,
    taxTreatment: line.taxTreatment,
    transactionContext: line.source.transactionContext,
    taxSetupVersion: line.source.taxSetupVersion,
    taxPolicyVersion: line.source.taxPolicyVersion,
  }));
}

try {
  const fixture = await seedInspectionMaintenanceBase(pool);
  const { companyId, locationId, officeId, otherOfficeId, mechanicId } = fixture;
  const scope = { companyId, locationId };
  await pool.query("update user_company_memberships set company_id=$2,role='admin' where user_id=$1", [otherOfficeId, companyId]);
  await pool.query("insert into user_location_memberships(user_id,location_id,company_id) values($1,$2,$3)", [otherOfficeId, locationId, companyId]);
  await pool.query("update locations set address=$2 where id=$1", [locationId, shopAddress]);
  const initial = await seedWorkorderDocumentsFixture(pool, fixture);
  const initialRevision = await savedRevision(initial.revisionId);
  const { rows: [labor] } = await pool.query(
    "select id,name,code,uom_code from local_labor_products where company_id=$1 and active=true",
    [companyId],
  );
  const catalogPartId = randomUUID();
  const customerAccountId = randomUUID();
  await pool.query(
    `insert into customer_directory_customers(id,company_id,name,created_by_user_id,updated_by_user_id)
     values($1,$2,'Brake Test Fleet',$3,$3)`,
    [customerAccountId, companyId, officeId],
  );
  await pool.query(
    `insert into parts_catalog(id,company_id,normalized_part_number,part_number,description,uom_code,tracking_mode,tax_category_code)
     values($1,$2,'BRAKE1','BRAKE-1','Brake hose','ea','quantity','replacement_part')`,
    [catalogPartId, companyId],
  );
  await pool.query(
    "update local_labor_products set tax_category_code='ordinary_repair_labor' where company_id=$1 and id=$2",
    [companyId, labor.id],
  );
  const { rows: [savedTaxCategories] } = await pool.query(
    `select part.tax_category_code as part_category, labor.tax_category_code as labor_category
       from parts_catalog part
       join local_labor_products labor on labor.id=$2 and labor.company_id=part.company_id
      where part.id=$1 and part.company_id=$3`,
    [catalogPartId, labor.id, companyId],
  );
  assert.deepEqual(savedTaxCategories, {
    part_category: "replacement_part",
    labor_category: "ordinary_repair_labor",
  }, "The real-tax fixture uses saved catalog categories, not per-job tax selectors.");
  await pool.query(
    `insert into inventory_part_selling_policy_versions
       (company_id,location_id,catalog_part_id,version,method,value,currency,reason,created_by,idempotency_key,request_hash)
     values($1,$2,$3,1,'fixed',40,'USD','Live tax workflow fixture selling rate',$4,$5,$6)`,
    [companyId, locationId, catalogPartId, officeId, randomUUID(), "a".repeat(64)],
  );
  await seedStock(fixture, catalogPartId);
  const admin = await createAccount(otherOfficeId, "admin");
  const office = await createAccount(officeId, "office");

  stage = "start isolated application";
  server = spawn(process.execPath, [join(app, "server.js")], { env: process.env, cwd: app, stdio: "ignore" });
  let ready = false;
  for (let attempt = 0; attempt < 150 && server.exitCode === null; attempt += 1) {
    if ((await fetch(`${base}/health/ready`).catch(() => null))?.ok) { ready = true; break; }
    await delay(100);
  }
  assert.ok(ready, "Disposable application became ready.");
  browser = await chromium.launch();
  const viewport = { width: 1440, height: 900 };
  page = await browser.newPage({ viewport });
  page.setDefaultTimeout(25000);

  async function taxConfiguration() {
    const { rows: [settings] } = await pool.query(
      `select address,
        (select to_jsonb(s) from location_tax_setups s where s.location_id=l.id) as setup,
        (select count(*)::int from location_tax_setup_audit where location_id=l.id) as audits,
        (select count(*)::int from inventory_tax_profile_versions where company_id=l.company_id) as versions
       from locations l where l.id=$1`, [locationId],
    );
    return settings;
  }

  stage = "Admin ZIP entry and live Census/OpenTaxRate preview";
  await signIn(page, admin);
  await page.goto(`${base}/?adminView=settings&settingsTab=taxes&taxLocation=${locationId}`);
  const taxWorkspace = page.getByRole("region", { name: "Taxes workspace" });
  await taxWorkspace.getByRole("link", { name: "Back to Taxes", exact: true }).waitFor();
  const prior = await taxConfiguration();
  await page.getByRole("button", { name: "Change tax setup", exact: true }).click();
  const zipField = page.getByRole("textbox", { name: "ZIP code", exact: true });
  assert.equal(await zipField.inputValue(), zip, "The publicly listed shop address supplies the saved ZIP.");
  await zipField.fill(zip);
  const standardRepairs = page.getByRole("checkbox", { name: "Standard customer repairs at this shop", exact: true });
  await standardRepairs.check();
  assert.equal(await standardRepairs.isChecked(), true, "The fixture explicitly enables saved categories for standard customer repairs.");
  assert.equal(await page.getByLabel("Business address", { exact: true }).count(), 0);
  await screenshot(page, "zip-entry");
  const { proposal } = await postByClick(page, "/setup/preview", page.getByRole("button", { name: "Find tax settings", exact: true }));
  assert.equal(proposal.address, shopAddress);
  assert.equal(proposal.profile.mode, "automatic");
  assert.equal(proposal.defaultTransactionContext, "ordinary_retail_repair");
  assert.ok(Math.abs(proposal.profile.components.reduce((sum, component) => sum + Number(component.rate), 0) - rate.rate * 100) < 1e-8);
  await page.getByRole("heading", { name: "Review tax setup", exact: true }).waitFor();
  assert.deepEqual(await taxConfiguration(), prior, "Review alone leaves address, setup, saved rate versions and audit unchanged.");
  await page.getByText("View rates", { exact: true }).last().click();
  await screenshot(page, "tax-review");

  stage = "apply and reload the automatic tax setup";
  const { location } = await postByClick(page, "/setup/apply", page.getByRole("button", { name: "Use this setup", exact: true }));
  const saved = await taxConfiguration();
  const profileVersionId = location.saved.profileVersionId;
  assert.equal(location.taxSetup.provider, "opentaxrate");
  assert.equal(location.taxSetup.testMode, false);
  assert.equal(location.taxSetup.status, "ready");
  assert.equal(location.taxSetup.taxProfileVersionId, profileVersionId);
  assert.equal(saved.setup.tax_profile_version_id, profileVersionId);
  assert.equal(saved.setup.default_transaction_context, "ordinary_retail_repair");
  assert.equal(saved.address, shopAddress);
  assert.equal(saved.audits, prior.audits + 1);
  assert.equal(saved.versions, prior.versions + 1);
  const automatic = saved.setup.automatic_evidence;
  const { evidence } = automatic;
  assert.equal(automatic.provider, "opentaxrate");
  assert.equal(Number(automatic.rate), rate.rate * 100);
  assert.equal(evidence.addressQuality, "census_exact_components");
  assert.equal(evidence.inputAddress, shopAddress);
  assert.match(evidence.confirmedAddress, /^13220 CENTRAL AVE, *CHINO, *CA, *91710$/i);
  assert.equal(evidence.effectiveDate, providerDate);
  assert.equal(evidence.checkedAt.slice(0, 10), providerDate);
  assert.deepEqual(evidence.query, query);
  assert.equal(evidence.source, rate.source);
  assert.equal(evidence.match, rate.match);
  assert.deepEqual(evidence.parts, rate.parts);
  await page.reload();
  await taxWorkspace.getByRole("status").filter({ hasText: /^Saved$/ }).waitFor();
  await taxWorkspace.getByText("View rates", { exact: true }).click();
  await screenshot(page, "tax-saved");
  assert.deepEqual(await taxConfiguration(), saved);

  const adminPage = page;
  page = await browser.newPage({ viewport });
  page.setDefaultTimeout(25000);
  await signIn(page, office);
  await adminPage.close();

  async function stockBalance(onHand, reserved) {
    const { rows } = await pool.query(
      "select quantity_on_hand,quantity_reserved from inventory_items where company_id=$1 and location_id=$2 and catalog_part_id=$3",
      [companyId, locationId, catalogPartId],
    );
    assert.deepEqual(rows.map((row) => [Number(row.quantity_on_hand), Number(row.quantity_reserved)]), [[onHand, reserved]]);
    return { onHand, reserved };
  }

  async function workorderStock(workorderId, status) {
    const { rows } = await pool.query(
      "select catalog_part_id,quantity,status from workorder_aggregate_part_usages where workorder_id=$1",
      [workorderId],
    );
    assert.deepEqual(rows, [{ catalog_part_id: catalogPartId, quantity: "2.000", status }]);
    assert.equal((await pool.query("select id from workorder_part_requests where workorder_id=$1", [workorderId])).rowCount, 0);
    const consumption = await pool.query(
      `select event.quantity_delta from workorder_aggregate_part_usage_events event
       join workorder_aggregate_part_usages usage on usage.id=event.usage_id
       where usage.workorder_id=$1 and event.event_type='consumed'`,
      [workorderId],
    );
    assert.deepEqual(consumption.rows.map((event) => Number(event.quantity_delta)), status === "consumed" ? [-2] : []);
  }

  async function workorderState(id, expected) {
    const { rows: [row] } = await pool.query("select status,progress_version from operational_workorders where id=$1", [id]);
    if (expected) assert.equal(row.status, expected);
    return { version: Number(row.progress_version), status: row.status };
  }

  const workflows = [];
  for (const [required, available] of [[false, 6], [true, 4]]) {
    const label = required ? "approval-required" : "approval-not-required";
    const authorizationClassification = required ? "required_external_customer" : "approval_not_required";
    stage = `${label} draft and Estimate`;
    const assetId = randomUUID();
    const unitNo = required ? "TAX-QA-2" : "TAX-QA-1";
    await pool.query(
      `insert into assets(id,company_id,location_id,provider,unit_type,unit_no,name)
       values($1,$2,$3,'manual','Truck',$4,$4)`, [assetId, companyId, locationId, unitNo],
    );
    const { draft } = await checked(await page.request.post(`${base}/api/workorder-drafts`, { data: {
      type: "workorder", locationId, authorizationClassification,
      payload: {
        ...scope, assetId, concern: "Replace worn brake hoses", mechanicUserIds: [mechanicId], authorizationClassification,
        formData: {
          customerCompanyName: "Brake Test Fleet", customerAccountId, unitNo, unitType: "Truck",
          laborHours: "1", laborProduct: { productId: labor.id, name: labor.name, code: labor.code, uomCode: labor.uom_code },
          parts: [{
            catalogPartId, partNo: "BRAKE-1", qty: "2", uomCode: "ea",
            trackingMode: "quantity", repairOrder: "Replace and test brake hoses",
          }],
        },
        pricing: { mode: "quotation", parts: [{ partIndex: 0, selection: "selling_price" }], labor: { selection: "selling_price" } },
      },
    } }));
    await page.goto(`${base}/?view=create&draft=${draft.id}`);
    const categoryBlocker = page.getByText("Set the tax category for BRAKE-1 in Inventory before billing.", { exact: true });
    assert.equal(await categoryBlocker.count(), 0, "Saved catalog tax categories must keep Documents available for billing.");
    const openDocuments = page.getByRole("button", { name: "Open documents", exact: true }).first();
    const issueEstimate = page.getByRole("button", { name: "Issue Estimate", exact: true });
    await issueEstimate.or(openDocuments).first().waitFor();
    if (await openDocuments.isVisible()) await openDocuments.click();
    const { revision: estimate } = await postByClick(page, "/customer-documents/revisions", issueEstimate);
    const issuedEstimate = await savedRevision(estimate.id);
    verifyCharges(issuedEstimate.snapshot, profileVersionId);
    await verifyStaffPdf(estimate.id, `${label} Estimate`);
    const quotedStock = await stockBalance(available, 0);
    const countUnitWorkorders = async () => (await pool.query(
      "select id from operational_workorders where company_id=$1 and asset_id=$2", [companyId, assetId],
    )).rowCount;
    assert.equal(await countUnitWorkorders(), 0);

    stage = `${label} customer Estimate and Workorder creation`;
    const customerLink = page.getByRole("link", { name: "Open customer link", exact: true });
    await customerLink.waitFor();
    const link = new URL(await customerLink.getAttribute("href"));
    assert.equal(link.origin, base);
    let portal;
    try {
      portal = await browser.newPage({ viewport });
      await portal.goto(link.href).catch(() => { throw new Error("Open the issued Estimate in the customer portal."); });
      const total = portal.getByRole("region", { name: "Document total", exact: true });
      await total.getByText(`$${expectedTax}`, { exact: true }).waitFor();
      await total.getByText(`$${expectedTotal}`, { exact: true }).waitFor();
      await verifyMobileDocument(portal, `${label}-estimate`);
      if (required) {
        await portal.getByRole("button", { name: "Approve estimate", exact: true }).click();
        await portal.getByRole("region", { name: "Respond to this estimate" }).getByLabel("Your name", { exact: true }).fill("QA Fleet Manager");
        await portal.getByRole("button", { name: "Confirm response", exact: true }).click();
        await portal.getByRole("heading", { name: "Response recorded", exact: true }).waitFor();
        await portal.getByText("Your response is accepted.", { exact: true }).waitFor();
      } else {
        await portal.getByRole("heading", { name: "No approval needed", exact: true }).waitFor();
        assert.equal(await portal.getByRole("button", { name: "Approve estimate", exact: true }).count(), 0);
      }
    } finally {
      await portal?.close();
    }
    const authorizedStock = await stockBalance(available, 0);
    assert.equal(await countUnitWorkorders(), 0);
    assert.deepEqual(await savedRevision(estimate.id), issuedEstimate);
    let workorderId;
    if (required) {
      await page.getByRole("button", { name: "Refresh response", exact: true }).click();
      ({ workorderId } = await postByClick(page, `/revisions/${estimate.id}/activate`, page.getByRole("button", { name: "Activate Workorder", exact: true })));
    } else {
      const { workorder } = await postByClick(page, `/workorder-drafts/${draft.id}/submit`, page.getByRole("button", { name: "Create", exact: true }).first());
      workorderId = workorder.id;
    }
    await page.waitForURL((url) => url.searchParams.get("workorder") === workorderId);
    assert.equal(await countUnitWorkorders(), 1);
    const reservedStock = await stockBalance(available, 2);
    await workorderStock(workorderId, "reserved");
    await workorderState(workorderId);
    assert.deepEqual(await savedRevision(estimate.id), issuedEstimate);

    stage = `${label} complete repairs and confirm installation`;
    await openWorkorderTool("Review");
    await page.getByRole("button", { name: "Work done", exact: true }).first().click();
    const confirm = page.getByRole("dialog", { name: "Are all parts installed?" });
    await postByClick(page, `/${workorderId}/mark-done`, confirm.getByRole("button", { name: "Yes, work is done", exact: true }));
    await confirm.waitFor({ state: "hidden" });
    await workorderState(workorderId, "mechanic_done");
    const installedStock = await stockBalance(available, 2);
    await workorderStock(workorderId, "installed_pending_approval");

    async function approveWorkorder() {
      stage = `${label} manager approval`;
      await openWorkorderTool("Review");
      await page.getByRole("button", { name: "Approve", exact: true }).first().click();
      const approval = page.getByRole("dialog", { name: "Approve workorder", exact: true });
      await approval.getByLabel("Approval note (optional)", { exact: true }).fill("QA manager reviewed completed repairs.");
      await postByClick(page, `/${workorderId}/close`, approval.getByRole("button", { name: "Approve workorder", exact: true }));
      await approval.waitFor({ state: "hidden" });
      await workorderState(workorderId, "closed");
      await stockBalance(available - 2, 0);
      await workorderStock(workorderId, "consumed");
    }

    if (required) await approveWorkorder();
    stage = `${label} Invoice review and issuance`;
    await workorderState(workorderId, required ? "closed" : "mechanic_done");
    await openWorkorderTool("Documents");
    const { projection } = await postByClick(page, "/customer-documents/previews", page.getByRole("button", { name: "Review Invoice", exact: true }));
    verifyCharges(projection, profileVersionId);
    assert.deepEqual(projection.totals, issuedEstimate.snapshot.totals);
    assert.deepEqual(taxEvidence(projection), taxEvidence(issuedEstimate.snapshot));
    const { revision: invoice } = await postByClick(page, "/customer-documents/revisions", page.getByRole("button", { name: "Issue final Invoice", exact: true }));
    assert.equal(invoice.approvedEstimateRevisionId, required ? estimate.id : null);
    const issuedInvoice = await savedRevision(invoice.id);
    verifyCharges(issuedInvoice.snapshot, profileVersionId);
    assert.deepEqual(issuedInvoice.snapshot.totals, issuedEstimate.snapshot.totals);
    assert.deepEqual(taxEvidence(issuedInvoice.snapshot), taxEvidence(issuedEstimate.snapshot));
    await verifyStaffPdf(invoice.id, `${label} Invoice`);
    await page.getByRole("button", { name: "Invoice", exact: true }).waitFor();
    const invoiceTotal = page.getByRole("article", { name: /^Invoice / }).getByRole("region", { name: "Document total", exact: true });
    await invoiceTotal.getByText(`$${expectedTax}`, { exact: true }).waitFor();
    await invoiceTotal.getByText(`$${expectedTotal}`, { exact: true }).waitFor();
    await page.setViewportSize({ ...viewport, height: 1160 });
    await invoiceTotal.scrollIntoViewIfNeeded();
    await screenshot(page, `${label}-invoice`);
    await verifyMobileDocument(page, `${label}-invoice`);
    if (!required) await approveWorkorder();
    assert.deepEqual(await savedRevision(estimate.id), issuedEstimate);
    assert.deepEqual(await savedRevision(invoice.id), issuedInvoice);
    const consumedStock = await stockBalance(available - 2, 0);
    await workorderStock(workorderId, "consumed");
    workflows.push({
      authorizationClassification, invoiceTiming: required ? "after_manager_approval" : "before_manager_approval",
      workorderId, estimateRevisionId: estimate.id, invoiceRevisionId: invoice.id, profileVersionId,
      estimateHash: issuedEstimate.content_hash, invoiceHash: issuedInvoice.content_hash,
      totals: issuedInvoice.snapshot.totals, estimateLines: issuedEstimate.snapshot.lines,
      invoiceLines: issuedInvoice.snapshot.lines,
      stock: { quoted: quotedStock, authorized: authorizedStock, reserved: reservedStock, installed: installedStock, consumed: consumedStock },
    });
  }

  stage = "write regression evidence";
  assert.deepEqual(await savedRevision(initial.revisionId), initialRevision);
  const result = {
    provider: "opentaxrate", rate: rate.rate, source: evidence.source, rateMatch: evidence.match, components: evidence.parts,
    address: shopAddress, confirmedAddress: evidence.confirmedAddress, addressQuality: evidence.addressQuality,
    checkedAt: evidence.checkedAt, effectiveDate: evidence.effectiveDate, profileVersionId, workflows,
  };
  await writeFile(join(artifacts, "evidence.json"), JSON.stringify(result, null, 2) + "\n");
  console.log(`PASS real OpenTaxRate Estimate to Invoice workflows. Artifacts: ${artifacts}`);
} catch (error) {
  console.error(`Failed during ${stage}. Artifacts: ${artifacts}`);
  await page?.screenshot({ path: join(artifacts, "failure.png") }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  if (server && server.exitCode === null && server.signalCode === null) {
    const stopped = new Promise((resolve) => server.once("exit", resolve));
    server.kill("SIGTERM");
    await stopped;
  }
  await closePool();
}
