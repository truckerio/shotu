import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { seedInspectionMaintenanceBase } from "./inspection-maintenance-fixture.js";

const database = new URL(process.env.DATABASE_URL || "");
assert.match(database.protocol, /^postgres(?:ql)?:$/);
assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(database.hostname));
assert.match(database.pathname, /^\/inspection_maintenance_test_[a-f0-9]{32}$/);
assert.equal(process.env.RUN_INSPECTION_MAINTENANCE_INTEGRATION, "1");

const port = process.env.SERVICE_PRESETS_BROWSER_PORT || "4247";
const base = `http://localhost:${port}`;
const artifacts = await mkdtemp(join(tmpdir(), "service-presets-browser-"));
Object.assign(process.env, {
  HOST: "127.0.0.1",
  PORT: port,
  BETTER_AUTH_URL: base,
  AUTH_TRUSTED_ORIGINS: base,
  NODE_ENV: "development",
  SAMSARA_SYNC_ON_STARTUP: "false",
  WORKORDER_STORAGE_DIR: artifacts,
});

const { getPool, closePool } = await import("../../src/server/db/pool.js");
const { auth } = await import("../../src/server/auth/auth.js");
const pool = getPool();
const label = "Preventive service";
const instructions = "Inspect before draining the fluid.";
const partNumber = "SER-FILTER-QA";
const laborName = "Preventive QA labor";
const partId = randomUUID();
const productId = randomUUID();
const hourlyRows = [
  { id: randomUUID(), partNo: "QA-HOURLY-DIAG", description: "QA hourly diagnostics", qty: "1.25", rate: 100 },
  { id: randomUUID(), partNo: "QA-HOURLY-REPAIR", description: "QA hourly repair", qty: "2.5", rate: 80 },
];
const password = `Preset-${randomUUID()}!`;
let browser, server, page, log = "";

async function account(profileId, role) {
  const username = `preset${role}${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const result = await auth.api.signUpEmail({ body: {
    name: `Preset ${role}`, email: `${username}@example.test`, username, displayUsername: username, password,
  } });
  await pool.query("update user_profiles set auth_user_id=$2 where id=$1", [profileId, result.user.id]);
  return username;
}

async function signIn(username, width) {
  const context = await browser.newContext({ viewport: { width, height: 900 } });
  const target = await context.newPage();
  target.setDefaultTimeout(12000);
  target.on("pageerror", (error) => { console.error(`Browser error: ${error.message}`); });
  await target.goto(base);
  await target.getByLabel("Username or email", { exact: true }).fill(username);
  await target.locator("#login-password").fill(password);
  await target.getByRole("button", { name: "Sign in", exact: true }).click();
  await target.locator("#login-password").waitFor({ state: "hidden" });
  return target;
}

async function checkedJson(response) {
  const body = await response.json();
  assert.ok(response.ok(), `${response.status()} ${response.url()} ${JSON.stringify(body)}`);
  return body;
}

async function selectOption(target, control, text) {
  await control.click();
  await target.getByRole("option", { name: text, exact: true }).click();
  await target.locator(".dropdown-select-popover").waitFor({ state: "detached" });
}

async function waitForServer() {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (server.exitCode !== null) break;
    try {
      if ((await fetch(`${base}/health/live`)).ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Server did not start: ${log.slice(-2000)}`);
}

async function checkGeometry(target, width) {
  await target.setViewportSize({ width, height: 900 });
  await target.evaluate(() => document.fonts.ready);
  const geometry = await target.locator(".service-preset-picker").evaluate((root) => ({
    document: document.documentElement.scrollWidth,
    right: root.getBoundingClientRect().right,
    controls: [...root.querySelectorAll("button")].filter((item) => item.getBoundingClientRect().height > 0)
      .map((item) => ({ label: item.textContent.trim(), height: item.getBoundingClientRect().height })),
  }));
  assert.ok(geometry.document <= width + 1 && geometry.right <= width + 1, `Overflow at ${width}: ${JSON.stringify(geometry)}`);
}

try {
  const fixture = await seedInspectionMaintenanceBase(pool);
  const { companyId, locationId, officeId, otherOfficeId, assetId } = fixture;
  await pool.query("update user_company_memberships set company_id=$2,role='admin' where user_id=$1", [otherOfficeId, companyId]);
  await pool.query("insert into user_location_memberships(user_id,location_id,company_id) values($1,$2,$3)", [otherOfficeId, locationId, companyId]);
  await pool.query(`insert into parts_catalog(id,company_id,normalized_part_number,part_number,description,uom_code,tracking_mode)
    values($1,$2,'SERFILTERQA',$3,'Preset QA filter','ea','serialized')`, [partId, companyId, partNumber]);
  await pool.query(`insert into local_labor_products(id,company_id,name,normalized_name,code,normalized_code,uom_code,created_by_user_id)
    values($1,$2,$3,lower($3),'PQAL','pqal','hr',$4)`, [productId, companyId, laborName, otherOfficeId]);
  for (const { id, partNo, description, rate } of hourlyRows) {
    await pool.query(`insert into parts_catalog(id,company_id,normalized_part_number,part_number,description,uom_code,tracking_mode)
      values($1,$2,replace($3,'-',''),$3,$4,'hr','no_stock')`, [id, companyId, partNo, description]);
    await pool.query(`insert into odoo_service_products(company_id,external_id,default_code,display_name,uom_external_id)
      values($1,$2,$2,$3,'hour')`, [companyId, partNo, description]);
    await pool.query(`insert into odoo_product_mappings(company_id,external_id,catalog_part_id)
      values($1,$2,$3)`, [companyId, partNo, id]);
    await pool.query(`insert into inventory_part_selling_policy_versions
      (company_id,location_id,catalog_part_id,version,method,value,currency,reason,created_by,idempotency_key,request_hash)
      values($1,$2,$3,1,'fixed',$4,'USD','Hourly row QA rate',$5,$6,$7)`,
    [companyId, locationId, id, rate, officeId, randomUUID(), "a".repeat(64)]);
  }
  const adminUsername = await account(otherOfficeId, "admin");
  const officeUsername = await account(officeId, "office");

  server = spawn(process.execPath, ["server.js"], { env: process.env, stdio: ["ignore", "pipe", "pipe"] });
  server.stdout.on("data", (chunk) => { log += chunk; });
  server.stderr.on("data", (chunk) => { log += chunk; });
  await waitForServer();
  browser = await chromium.launch();
  page = await signIn(adminUsername, 1440);

  await page.goto(`${base}/?adminView=settings&settingsTab=integrations`);
  await page.locator(".integration-summary-card").filter({ has: page.getByRole("heading", { name: "Service presets", exact: true }) })
    .getByRole("button", { name: "Manage", exact: true }).click();
  await page.getByRole("heading", { name: "Service presets", exact: true }).waitFor();
  await page.getByRole("button", { name: "New preset", exact: true }).click();
  await page.getByRole("button", { name: "Save draft", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: "Enter a preset name." }).waitFor();
  await page.getByLabel("Preset name").fill(label);
  await page.getByLabel("Planned instructions").fill(instructions);
  await page.getByLabel("Service variant").fill("Engine A");
  await selectOption(page, page.locator('button[aria-label="Location"]'), "Maintenance shop");
  await selectOption(page, page.locator('button[aria-label="Unit type"]'), "Truck");
  await page.getByRole("button", { name: "Choose labor product", exact: true }).click();
  await page.getByRole("searchbox", { name: "Search labor products" }).fill("Preventive QA");
  await page.getByRole("button", { name: `[PQAL] ${laborName}`, exact: true }).click();
  await page.getByRole("spinbutton", { name: "Labor quantity" }).fill("1.5");
  await page.getByRole("button", { name: "Add part", exact: true }).click();
  await page.getByRole("combobox", { name: "Part 1", exact: true }).fill(partNumber);
  await page.getByRole("option", { name: new RegExp(partNumber) }).click();
  await page.getByRole("spinbutton", { name: "Part 1 quantity" }).fill("2");
  await page.getByRole("button", { name: "Save draft", exact: true }).click();
  await page.getByText("Draft saved.", { exact: true }).waitFor();
  const availablePath = `${base}/api/service-presets?locationId=${locationId}&unitType=Truck`;
  assert.deepEqual((await checkedJson(await page.request.get(availablePath))).items, []);
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await page.getByText("Preset published.", { exact: true }).waitFor();
  const { items } = await checkedJson(await page.request.get(availablePath));
  assert.equal(items.length, 1);
  const version = items[0];
  assert.equal(version.definition.parts[0].catalogPartId, partId);
  assert.equal(version.definition.labor.productId, productId);

  await page.reload();
  await selectOption(page, page.locator('button[aria-label="Saved service presets"]'), `${label} · Published · v1`);
  await page.getByRole("button", { name: `Choose labor product: [PQAL] ${laborName}`, exact: true }).waitFor();
  assert.equal(await page.getByRole("combobox", { name: "Part 1", exact: true }).inputValue(), partNumber);
  const adminPage = page;

  page = await signIn(officeUsername, 1440);
  assert.equal((await page.request.get(`${base}/api/admin/service-presets?companyId=${companyId}`)).status(), 403);
  const draftResult = await checkedJson(await page.request.post(`${base}/api/workorder-drafts`, { data: {
    type: "workorder", locationId, authorizationClassification: "approval_not_required",
    payload: {
      companyId, locationId, assetId, concern: "A planned service",
      formData: {
        unitNo: "QA-MAINT-1", unitType: "Truck", customerCompanyName: "QA fleet",
        workPerformed: "Existing repair notes",
        laborHours: "2",
        parts: [{ partNo: "MANUAL-ROW", qty: "1", uomCode: "pc", repairOrder: "Keep this row" }],
      },
      pricing: { mode: "quotation", parts: [] },
    },
  } }));
  const draftUrl = `${base}/?view=create&draft=${draftResult.draft.id}`;
  await page.goto(draftUrl);
  const presetSelector = page.locator('button[aria-label="Service preset"]');
  await presetSelector.waitFor();
  assert.equal(await page.getByRole("button", { name: "Use service preset", exact: true }).count(), 0);
  const closeDocuments = page.getByRole("button", { name: "Close documents", exact: true }).first();
  if (await closeDocuments.isVisible()) await closeDocuments.click();
  await selectOption(page, page.locator('button[aria-label="Service preset"]'), `${label} · Engine A`);
  await page.locator(".service-preset-preview").getByText(instructions, { exact: true }).waitFor();
  await checkGeometry(page, 1440);
  await checkGeometry(page, 390);
  const applyPreset = page.getByRole("button", { name: "Apply preset", exact: true });
  assert.equal(await applyPreset.isDisabled(), true);
  await page.getByLabel("I reviewed these changes").check();
  await page.screenshot({ path: join(artifacts, "preset-preview-phone.png") });
  assert.equal(await applyPreset.isEnabled(), true);
  await applyPreset.focus();
  const [saveResponse] = await Promise.all([
    page.waitForResponse((response) => response.request().method() === "PATCH"
      && response.url().endsWith(`/api/workorder-drafts/${draftResult.draft.id}`)
      && response.request().postDataJSON()?.payload?.formData?.servicePresetApplication?.versionId === version.id),
    applyPreset.click(),
  ]);
  const saved = (await checkedJson(saveResponse)).draft.payload;
  assert.equal(saved.formData.servicePresetApplication.instructions, instructions);
  assert.equal(saved.formData.workPerformed, "Existing repair notes");
  assert.equal(saved.formData.laborProduct.productId, productId);
  assert.equal(saved.formData.laborHours, "1.5");
  assert.deepEqual(saved.formData.parts.map(({ partNo }) => partNo), ["MANUAL-ROW", partNumber]);
  const presetPart = saved.formData.parts[1];
  assert.equal(presetPart.servicePresetSource.versionId, version.id);
  assert.equal(presetPart.servicePresetSource.applicationId, saved.formData.servicePresetApplication.applicationId);
  assert.deepEqual(saved.inventoryUnitSelections, []);
  assert.deepEqual(saved.inventoryPositionSelections, []);
  await page.reload();
  await page.locator(".service-preset-current").getByText(instructions, { exact: true }).waitFor();
  await page.getByRole("button", { name: `Edit ${partNumber}`, exact: true }).click();
  // Opening the compact editor schedules focus on the part field in the next
  // animation frame. Wait for that focus before typing into quantity, otherwise
  // the delayed focus can redirect Playwright's fill to the part field.
  const partEditor = page.locator('.create-part-editor[data-part-editor-index="1"]');
  const partInput = partEditor.getByRole("combobox", { name: "Part number 2", exact: true });
  await partInput.waitFor();
  await page.waitForFunction(() => document.activeElement === document.querySelector('.create-part-editor[data-part-editor-index="1"] .part-catalog-field input'));
  assert.equal(await partInput.inputValue(), partNumber);
  const partQuantity = partEditor.getByRole("spinbutton", { name: "Quantity", exact: true });
  assert.equal(await partQuantity.inputValue(), "2");
  const [editedResponse] = await Promise.all([
    page.waitForResponse((response) => response.request().method() === "PATCH"
      && response.url().endsWith(`/api/workorder-drafts/${draftResult.draft.id}`)
      && response.request().postDataJSON()?.payload?.formData?.parts[1]?.qty === "3"),
    partQuantity.fill("3"),
  ]);
  assert.equal((await checkedJson(editedResponse)).draft.payload.formData.parts[1].quoteLineId, presetPart.quoteLineId);
  await page.reload();
  await page.locator(".service-preset-current").getByText(instructions, { exact: true }).waitFor();
  await page.getByRole("button", { name: `Edit ${partNumber}`, exact: true }).click();
  assert.equal(await page.getByRole("spinbutton", { name: "Quantity", exact: true }).inputValue(), "3");

  const hourlyDraft = await checkedJson(await page.request.post(`${base}/api/workorder-drafts`, { data: {
    type: "workorder", locationId,
    payload: {
      companyId, locationId, assetId, concern: "Hourly row QA",
      formData: {
        unitNo: "QA-MAINT-1", unitType: "Truck", customerCompanyName: "QA fleet",
        parts: [],
      },
      pricing: { mode: "inventory", parts: [] },
    },
  } }));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${base}/?view=create&draft=${hourlyDraft.draft.id}`);
  const addPart = page.getByRole("button", { name: "Add part", exact: true });
  const selectHourlyPart = async (rowIndex, row) => {
    const input = page.getByRole("combobox", { name: `Part number ${rowIndex}`, exact: true });
    await input.fill(row.partNo);
    await page.getByRole("option", { name: new RegExp(row.partNo) }).click();
    assert.equal(await input.getAttribute("aria-expanded"), "false", "An hourly selection has no stock popup");
    await input.click();
    assert.equal(await input.getAttribute("aria-expanded"), "false", "Clicking the selected service opens no stock popup");
    return page.locator(".operational-part-row").filter({ has: input });
  };
  const chooseHourlyRate = async (row, rate) => {
    await page.getByText("Updating prices…", { exact: true }).waitFor({ state: "hidden" });
    await row.locator('button[aria-label="Price source"]').click();
    const selling = page.getByRole("option", { name: /^Selling price/ });
    await selling.waitFor();
    assert.notEqual(await selling.getAttribute("aria-disabled"), "true", `Selling price must be available for the $${rate} hourly row`);
    await selling.click();
    const price = row.getByRole("spinbutton", { name: "Workorder unit price", exact: true });
    await row.locator('input[aria-label="Workorder unit price"]:enabled').waitFor();
    assert.equal(await price.inputValue(), rate.toFixed(2));
  };
  await page.getByRole("combobox", { name: "Part number 3", exact: true }).waitFor();
  await addPart.click();
  const firstHourlyRow = await selectHourlyPart(4, hourlyRows[0]);
  await page.getByRole("spinbutton", { name: "Quantity 4", exact: true }).fill(hourlyRows[0].qty);
  await chooseHourlyRate(firstHourlyRow, hourlyRows[0].rate);

  await page.setViewportSize({ width: 390, height: 900 });
  const closePhoneDocuments = page.getByRole("dialog", { name: "Documents", exact: true })
    .getByRole("button", { name: "Close documents", exact: true });
  if (await closePhoneDocuments.isVisible()) await closePhoneDocuments.click();
  await addPart.click();
  const secondHourlyRow = await selectHourlyPart(1, hourlyRows[1]);
  const [hourlySaveResponse] = await Promise.all([
    page.waitForResponse((response) => response.request().method() === "PATCH"
      && response.url().endsWith(`/api/workorder-drafts/${hourlyDraft.draft.id}`)
      && response.request().postDataJSON()?.payload?.formData?.parts?.some(({ partNo, qty }) =>
        partNo === hourlyRows[1].partNo && qty === hourlyRows[1].qty)),
    page.getByRole("spinbutton", { name: "Quantity", exact: true }).fill(hourlyRows[1].qty),
  ]);
  const hourlyPayload = (await checkedJson(hourlySaveResponse)).draft.payload;
  assert.equal(hourlyPayload.pricing.mode ?? "inventory", "inventory");
  assert.deepEqual(hourlyPayload.formData.parts.map(({ catalogPartId, partNo, qty, uomCode, trackingMode }) =>
    ({ catalogPartId, partNo, qty, uomCode, trackingMode })).sort((a, b) => a.partNo.localeCompare(b.partNo)), hourlyRows.map(({ id, partNo, qty }) =>
    ({ catalogPartId: id, partNo, qty, uomCode: "hr", trackingMode: "no_stock" })));
  const [pricedSave] = await Promise.all([
    page.waitForResponse((response) => {
      if (response.request().method() !== "PATCH" || !response.url().endsWith(`/api/workorder-drafts/${hourlyDraft.draft.id}`)) return false;
      const preferences = response.request().postDataJSON()?.payload?.pricing?.parts;
      return preferences?.length === hourlyRows.length && preferences.every(({ selection }) => selection === "selling_price");
    }),
    chooseHourlyRate(secondHourlyRow, hourlyRows[1].rate),
  ]);
  const pricedPayload = (await checkedJson(pricedSave)).draft.payload;
  assert.deepEqual(pricedPayload.pricing.parts, [
    { partIndex: 0, selection: "selling_price" },
    { partIndex: 1, selection: "selling_price" },
  ]);
  const subtotal = page.locator(".workorder-pricing-footer-row")
    .filter({ has: page.getByText("Parts & labor", { exact: true }) })
    .getByText("$325.00", { exact: true });
  await subtotal.waitFor();
  assert.deepEqual(hourlyPayload.inventoryUnitSelections, []);
  assert.deepEqual(hourlyPayload.inventoryPositionSelections, []);
  await page.reload();
  for (const { partNo, qty } of hourlyRows) {
    const summary = page.getByRole("button", { name: `Edit ${partNo}`, exact: true });
    await summary.getByText(`${qty} hr`, { exact: true }).waitFor();
  }
  await subtotal.waitFor();

  page = adminPage;
  await page.getByRole("button", { name: "Create revision", exact: true }).click();
  await page.getByText("Draft saved.", { exact: true }).waitFor();
  await page.getByLabel("Planned instructions").fill("Next version.");
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await page.getByText("Preset published.", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Archive", exact: true }).click();
  await page.getByRole("button", { name: "Archive preset", exact: true }).click();
  await page.getByText("Preset archived.", { exact: true }).waitFor();
  assert.deepEqual((await checkedJson(await page.request.get(availablePath))).items, []);
  console.log(`PASS service preset lifecycle and autosave, Office scope, 1440/390 preview, and desktop/phone hourly Add part rows. Artifacts: ${artifacts}`);
} catch (error) {
  console.error(error);
  if (page) {
    console.error((await page.locator("body").innerText()).slice(0, 3000));
    await page.screenshot({ path: join(artifacts, "failure.png") }).catch(() => {});
  }
  console.error(`Artifacts: ${artifacts}`);
  process.exitCode = 1;
} finally {
  if (browser) await browser.close();
  if (server && server.exitCode === null) {
    server.kill("SIGTERM");
    await new Promise((resolve) => { server.once("exit", resolve); setTimeout(resolve, 2000); });
    if (server.exitCode === null) server.kill("SIGKILL");
  }
  await closePool();
}
