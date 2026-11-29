import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { seedInspectionMaintenanceBase } from "./inspection-maintenance-fixture.js";

const database = new URL(process.env.DATABASE_URL || "");
assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(database.hostname));
assert.match(database.pathname, /^\/inspection_maintenance_test_[a-f0-9]{32}$/);
assert.equal(process.env.RUN_INSPECTION_MAINTENANCE_INTEGRATION, "1");
const port = process.env.PART_COMPATIBILITY_BROWSER_PORT || "4259";
const base = `http://localhost:${port}`;
Object.assign(process.env, {
  HOST: "127.0.0.1", PORT: port, BETTER_AUTH_URL: base, AUTH_TRUSTED_ORIGINS: base,
  NODE_ENV: "development", SAMSARA_SYNC_ON_STARTUP: "false",
  WORKORDER_STORAGE_DIR: await mkdtemp(join(tmpdir(), "part-compatibility-browser-")),
});
const { getPool, closePool } = await import("../../src/server/db/pool.js");
const { auth } = await import("../../src/server/auth/auth.js");
const { importOdooServiceHistory } = await import("../../src/server/integrations/odoo/odoo.admin.repo.js");
const { seedFitmentWorkorder } = await import("./workorder-fitment-fixture.js");
const pool = getPool();
let browser, server, log = "";

async function waitForServer() {
  for (let attempt = 0; attempt < 100 && server.exitCode === null; attempt += 1) {
    try {
      if ((await fetch(`${base}/health/live`)).ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Server did not start: ${log.slice(-2000)}`);
}

try {
  const { companyId, locationId, officeId, otherOfficeId, assetId } = await seedInspectionMaintenanceBase(pool);
  const trailerId = randomUUID(), partId = randomUUID(), otherPartId = randomUUID();
  await pool.query("update user_company_memberships set company_id=$2,role='admin' where user_id=$1", [otherOfficeId, companyId]);
  await pool.query("insert into user_location_memberships(user_id,location_id,company_id) values($1,$2,$3)", [otherOfficeId, locationId, companyId]);
  await pool.query("update assets set unit_type='Truck',make='Freightliner',model='Cascadia',year=2022,raw_provider_data='{\"engineModel\":\"DD15\"}' where id=$1", [assetId]);
  await pool.query(`insert into assets(id,company_id,location_id,unit_type,make,model,year)
    values($1,$2,$3,'Trailer','Utility','3000R',2023)`, [trailerId, companyId, locationId]);
  await pool.query(`insert into parts_catalog(id,company_id,part_number,normalized_part_number,description,manufacturer,uom_code,tracking_mode)
    values($1,$3,'FIT-1','FIT1','Test valve','Bendix','ea','quantity'),
          ($2,$3,'FIT-2','FIT2','Test valve','Meritor','ea','quantity')`, [partId, otherPartId, companyId]);

  const vin = "1HGBH41JXMN109186";
  await pool.query("update assets set vin=$2 where id=$1", [assetId, vin]);
  await pool.query(
    `insert into odoo_vehicles(company_id,external_id,unit_number,vin) values($1,'91','Service truck',$2)`,
    [companyId, vin],
  );
  await pool.query(
    `insert into odoo_vehicles(company_id,external_id,unit_number,mapping_status,app_asset_id,confirmed_by_user_id,confirmed_at)
     values($1,'92','Service trailer','mapped',$2,$3,now())`,
    [companyId, trailerId, otherOfficeId],
  );
  await pool.query("insert into odoo_product_mappings(company_id,external_id,catalog_part_id) values($1,'81',$2)", [companyId, partId]);
  await importOdooServiceHistory(companyId, {
    orders: [
      { id: 101, name: "Service order 101", vehicle_id: [91, "Service truck"], state: "sale", effective_date: "2026-11-01" },
      { id: 102, name: "Service order 102", vehicle_id: [92, "Service trailer"], state: "done", effective_date: "2026-11-02" },
    ],
    lines: [101, 102].map((id) => ({ id, order_id: [id], product_id: [81, "Test valve"], product_uom_qty: 1 })),
    products: [{ id: 81, name: "Test valve", type: "product" }],
  });
  const { workorderId, installedAllocationId } = await seedFitmentWorkorder({
    companyId, locationId, assetId, actorId: officeId, installedPartId: otherPartId, reservedPartId: partId,
  });
  const password = `Fit-${randomUUID()}!`;
  const accounts = new Map();
  for (const profileId of [otherOfficeId, officeId]) {
    const username = `fit${randomUUID().replaceAll("-", "").slice(0, 12)}`;
    const email = `${username}@example.test`;
    const result = await auth.api.signUpEmail({ body: { name: "Fitment QA", email, username, displayUsername: username, password } });
    await pool.query("update user_profiles set auth_user_id=$2 where id=$1", [profileId, result.user.id]);
    accounts.set(profileId, email);
  }
  server = spawn(process.execPath, ["server.js"], { env: process.env, stdio: ["ignore", "pipe", "pipe"] });
  server.stdout.on("data", (chunk) => { log += chunk; });
  server.stderr.on("data", (chunk) => { log += chunk; });
  await waitForServer();
  browser = await chromium.launch(process.env.QA_BROWSER_CHANNEL ? { channel: process.env.QA_BROWSER_CHANNEL } : {});

  async function signIn(profileId) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    const login = await context.request.post(`${base}/api/auth/sign-in/email`, {
      headers: { Origin: base }, data: { email: accounts.get(profileId), password },
    });
    assert.equal(login.status(), 200);
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    return page;
  }

  const admin = await signIn(otherOfficeId);
  const inventoryUrl = `${base}/?view=inventory&adminView=inventory`;
  await admin.goto(inventoryUrl);
  const row = (number) => admin.getByLabel(new RegExp(`Open details for ${number},`));
  async function assertBottomSheet() {
    const panel = admin.getByRole("dialog", { name: "FIT-1", exact: true });
    const geometry = await panel.evaluate((element) => {
      const { top, right, bottom, left } = element.getBoundingClientRect();
      return { top, right, bottom, left, width: innerWidth, height: innerHeight };
    });
    assert.ok(geometry.top > 0 && Math.abs(geometry.bottom - geometry.height) <= 1);
    assert.ok(Math.abs(geometry.left - (geometry.width - geometry.right)) <= 1);
  }
  await row("FIT-1").click();
  await assertBottomSheet();
  await admin.getByRole("button", { name: "Details", exact: true }).click();
  const checklist = admin.getByRole("group", { name: "Vehicle compatibility" });
  const compatibilityDisclosure = admin.getByText("Vehicle compatibility", { exact: true });
  const truck = checklist.getByRole("checkbox", { name: /Cascadia/ });
  const trailerConfiguration = checklist.getByRole("checkbox", { name: /3000R/ });
  const history = checklist.getByRole("region", { name: "History" });
  const truckHistory = checklist.getByRole("button", { name: /History for .*Cascadia/ });
  const trailerHistory = checklist.getByRole("button", { name: /History for .*3000R/ });
  await truck.waitFor({ timeout: 5000 });
  await trailerConfiguration.waitFor({ timeout: 5000 });
  assert.equal(await checklist.getByRole("checkbox", { name: "Add compatibility" }).count(), 0);
  await compatibilityDisclosure.click();
  await truck.waitFor({ state: "hidden" });
  await compatibilityDisclosure.press("Enter");
  await truck.waitFor();
  assert.equal(await history.count(), 0);
  const searchConfigurations = checklist.getByRole("searchbox", { name: "Search truck and trailer configurations" });
  await searchConfigurations.waitFor({ timeout: 5000 });
  await searchConfigurations.fill("Cascadia");
  await truck.waitFor();
  assert.equal(await trailerConfiguration.count(), 0);
  await searchConfigurations.clear();
  await trailerConfiguration.waitFor();
  await truckHistory.press("Enter");
  const truckOrder = history.getByRole("listitem").filter({ hasText: "Service order 101" });
  const trailerOrder = history.getByRole("listitem").filter({ hasText: "Service order 102" });
  await truckOrder.getByText("Listed on service order · Installation unverified", { exact: true }).waitFor({ timeout: 5000 });
  assert.equal(await trailerOrder.count(), 0);
  await trailerHistory.click();
  await trailerOrder.getByText("Listed on service order · Installation unverified", { exact: true }).waitFor({ timeout: 5000 });
  assert.equal(await truckOrder.count(), 0);
  assert.equal(await trailerOrder.getByRole("button").count(), 0);
  assert.equal(await truckHistory.getAttribute("aria-expanded"), "false");
  await trailerHistory.press("Enter");
  assert.equal(await history.count(), 0);
  assert.equal(await truck.isChecked(), false);
  assert.equal(await trailerConfiguration.isChecked(), false);
  assert.equal(await admin.getByRole("button", { name: "Save", exact: true }).isEnabled(), false);
  await truck.check();
  await trailerConfiguration.check();
  const saved = admin.waitForResponse((response) => response.request().method() === "PATCH" && response.url().endsWith(`/parts/${partId}`));
  await admin.getByRole("button", { name: "Save", exact: true }).click();
  assert.equal((await saved).status(), 200);
  await admin.reload();
  await row("FIT-1").click();
  await admin.getByRole("button", { name: "Details", exact: true }).click();
  assert.equal(await truck.isChecked(), true);
  await admin.getByRole("button", { name: "Close part details", exact: true }).click();
  await admin.getByRole("button", { name: "Vehicle configuration" }).click();
  await admin.getByRole("option", { name: /3000R/ }).click();
  await row("FIT-2").waitFor({ state: "hidden" });
  await row("FIT-1").waitFor();
  await admin.getByRole("button", { name: "Reset view" }).click();
  await row("FIT-2").waitFor();

  const office = await signIn(officeId);
  const closed = await office.request.post(`${base}/api/office/workorders/${workorderId}/close`, {
    data: { note: "Reviewed and completed" },
  });
  assert.ok(closed.ok(), await closed.text());
  await row("FIT-2").click();
  await admin.getByRole("button", { name: "Details", exact: true }).click();
  await truckHistory.click();
  await history.getByText("Previously used", { exact: true }).waitFor();
  await admin.getByRole("button", { name: "Close part details", exact: true }).click();
  const draft = await office.request.post(`${base}/api/workorder-drafts`, { data: {
    type: "workorder", locationId, authorizationClassification: "approval_not_required",
    payload: {
      companyId, locationId, assetId, concern: "Valve replacement",
      formData: { unitNo: "QA-MAINT-1", unitType: "Truck", customerCompanyName: "QA fleet",
        parts: [{ partNo: "Test valve", qty: "1", uomCode: "ea", repairOrder: "Replace valve" }] },
      pricing: { mode: "quotation", parts: [] },
    },
  } });
  assert.equal(draft.status(), 201);
  const draftUrl = `${base}/?view=create&draft=${(await draft.json()).draft.id}`;
  await office.goto(draftUrl);
  const field = office.getByRole("combobox", { name: "Part number 1", exact: true });
  await field.fill("Test val");
  const known = office.getByRole("option").filter({ hasText: "FIT-1" });
  const unknown = office.getByRole("option").filter({ hasText: "FIT-2" });
  await known.getByText("Confirmed fit", { exact: true }).waitFor();
  await unknown.waitFor();
  assert.equal(await unknown.getByText("Confirmed fit", { exact: true }).count(), 0);
  await unknown.getByText("Previously used", { exact: true }).waitFor();
  const completedUrl = `${base}/?workorder=${workorderId}&section=parts`;
  await office.goto(completedUrl);
  await office.getByText("Installed part compatibility", { exact: true }).click();
  const confirm = office.getByRole("button", { name: "Confirm fit for this configuration", exact: true });
  assert.equal(await confirm.count(), 1);
  await confirm.click();
  await office.getByText("Confirmed fit", { exact: true }).waitFor();
  await office.goto(draftUrl);
  await field.fill("Test valv");
  await unknown.getByText("Confirmed fit", { exact: true }).waitFor();

  await admin.reload();
  await row("FIT-2").click();
  await admin.getByRole("button", { name: "Details", exact: true }).click();
  await truck.waitFor();
  assert.equal(await truck.isChecked(), true);
  await truckHistory.click();
  await history.getByText("Confirmed fit", { exact: true }).waitFor();
  await truckHistory.click();
  const trailer = checklist.getByRole("checkbox", { name: /3000R/ });
  await searchConfigurations.fill("3000R");
  await trailer.check();
  await pool.query("update part_allocations set status='returned' where id=$1", [installedAllocationId]);
  const stale = admin.waitForResponse((response) => response.request().method() === "PATCH" && response.url().endsWith(`/parts/${otherPartId}`));
  await admin.getByRole("button", { name: "Save", exact: true }).click();
  assert.equal((await stale).status(), 409);
  const reloaded = admin.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === "/api/office/inventory/stock" && url.searchParams.get("catalogPartId") === otherPartId;
  });
  await admin.getByRole("button", { name: "Reload details", exact: true }).click();
  assert.equal((await reloaded).status(), 200);
  await truck.waitFor();
  await trailer.waitFor();
  assert.equal(await truck.isChecked(), false);
  assert.equal(await trailer.isChecked(), false);
  assert.equal(await admin.getByRole("button", { name: "Save", exact: true }).isEnabled(), false);
  await admin.getByRole("button", { name: "Close part details", exact: true }).click();
  await admin.setViewportSize({ width: 390, height: 844 });
  await admin.getByRole("button", { name: "Vehicle configuration" }).click();
  await admin.getByRole("option", { name: /3000R/ }).click();
  await row("FIT-2").waitFor({ state: "hidden" });
  await row("FIT-1").waitFor();
  const filterFits = await admin.getByRole("button", { name: "Vehicle configuration" }).evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.left >= 0 && rect.right <= innerWidth;
  });
  assert.equal(filterFits, true);
  await row("FIT-1").click();
  await assertBottomSheet();
  await admin.getByRole("button", { name: "Details", exact: true }).click();
  await trailerHistory.click();
  await trailerOrder.getByText("Listed on service order · Installation unverified", { exact: true }).waitFor();
  assert.equal(await history.evaluate((element) => {
    const { left, right } = element.getBoundingClientRect();
    return left >= 0 && right <= innerWidth && element.scrollWidth <= element.clientWidth;
  }), true);
  console.log("Inline compatibility history, workorder close, Previously used, Office confirmation, and inventory filters passed.");
} finally {
  await browser?.close();
  if (server && server.exitCode === null) server.kill();
  await closePool();
}
