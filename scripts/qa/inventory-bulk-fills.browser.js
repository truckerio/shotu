import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
import { seedInspectionMaintenanceBase } from "./inspection-maintenance-fixture.js";
import { productFamilyByCode } from "../../shared/product-families.js";

assert.equal(process.env.RUN_INSPECTION_MAINTENANCE_INTEGRATION, "1", "Use the disposable database runner.");
const database = new URL(process.env.DATABASE_URL);
assert.ok(["localhost","127.0.0.1","[::1]"].includes(database.hostname));
assert.match(database.pathname, /^\/inspection_maintenance_test_[a-f0-9]{32}$/);
const root = process.cwd(), directory = await mkdtemp(join(tmpdir(), "inventory-bulk-fills-"));
const app = join(directory, "app");
const probe = createServer();
await new Promise((resolve, reject) => probe.once("error", reject).listen(0, "127.0.0.1", resolve));
const port = probe.address().port;
await new Promise((resolve) => probe.close(resolve));
const base = `http://localhost:${port}`;
Object.assign(process.env, {
  HOST: "127.0.0.1", PORT: String(port), NODE_ENV: "development",
  BETTER_AUTH_URL: base, AUTH_TRUSTED_ORIGINS: base, BETTER_AUTH_SECRET: `fill-qa-${randomUUID()}`,
  SAMSARA_SYNC_ON_STARTUP: "false", WORKORDER_STORAGE_DIR: join(directory, "storage"),
});
const { auth } = await import("../../src/server/auth/auth.js");
const { getPool, closePool } = await import("../../src/server/db/pool.js");
const { receiveDirectInventory } = await import("../../src/server/modules/inventory/direct-inventory-receipt.service.js");
const pool = getPool();
let browser, server;
try {
  await mkdir(app);
  await copyFile(join(root, "server.js"), join(app, "server.js"));
  for (const name of ["src","shared","node_modules","package.json"]) await symlink(join(root,name), join(app,name));
  const build = spawnSync(process.execPath, ["node_modules/vite/bin/vite.js", "build", "--config",
    "frontend/vite.config.js", "--outDir", join(app,"frontend","dist")], { cwd: root, encoding: "utf8" });
  assert.equal(build.status, 0, build.stderr);

  const fixture = await seedInspectionMaintenanceBase(pool);
  const catalogPartId = randomUUID(), sourcePositionId = randomUUID();
  await pool.query(`insert into parts_catalog(id,company_id,part_number,normalized_part_number,description,uom_code,tracking_mode)
    values($1,$2,'QA-DEF-FILL','QADEFFILL','QA diesel exhaust fluid','gal','measured_bulk')`, [catalogPartId, fixture.companyId]);
  await pool.query(`insert into inventory_positions(id,company_id,location_id,code,name,kind,usage,can_store,is_pickable)
    values($1,$2,$3,'DEF-TANK','DEF tank','bin','storage',true,true)`,
  [sourcePositionId, fixture.companyId, fixture.locationId]);
  const password = `Fill-QA-${randomUUID()}!`;
  const email = `fills-${randomUUID()}@example.test`;
  const office = await auth.api.signUpEmail({ body: { name: "QA Fill Office", email, password } });
  await pool.query("update user_profiles set auth_user_id=$2 where id=$1", [fixture.officeId, office.user.id]);
  await receiveDirectInventory({
    locationId: fixture.locationId, catalogPartId, targetPositionId: sourcePositionId, expectedPartVersion: 1,
    trackingMode: "measured_bulk", uomCode: "gal", quantity: 8, idempotencyKey: randomUUID(),
    confirmation: "new_company_stock_received", noPurchaseOrderReason: "Disposable QA bulk fluid",
  }, fixture.officeContext);

  server = spawn(process.execPath, ["server.js"], { cwd: app, env: process.env, stdio: "ignore" });
  let ready = false;
  for (let i=0; i<150; i++) {
    if ((await fetch(`${base}/health/live`).catch(() => null))?.ok) { ready = true; break; }
    await delay(100);
  }
  assert.ok(ready, "Fresh app must start.");
  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, timezoneId: "America/Los_Angeles" });
  page.setDefaultTimeout(15000);
  await page.goto(base);
  await page.getByLabel("Username or email", { exact: true }).fill(email);
  await page.locator("#login-password").fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.locator("#login-password").waitFor({ state: "hidden" });
  const linkedPartId = randomUUID(), zeroPartId = randomUUID(), otherPartId = randomUUID(), otherYardId = randomUUID();
  await pool.query("insert into locations(id,company_id,name) values($1,$2,'Other tenant yard')", [otherYardId, fixture.otherCompanyId]);
  await pool.query(`insert into parts_catalog(id,company_id,part_number,normalized_part_number,description,uom_code,tracking_mode)
    values($1,$2,'ZZZ-ASK-STOCK','ZZZASKSTOCK','Exact Stock source','ea','quantity'),
          ($3,$4,'ZZZ-ASK-STOCK','ZZZASKSTOCK','Foreign Stock source','ea','quantity'),
          ($5,$2,'ZZZ-ASK-ZERO','ZZZASKZERO','Recorded zero stock','ea','quantity')`,
  [linkedPartId, fixture.companyId, otherPartId, fixture.otherCompanyId, zeroPartId]);
  await pool.query(`insert into inventory_items(company_id,location_id,catalog_part_id,part_number,normalized_part_number,
    description,quantity_on_hand,quantity_reserved,uom_code,source_provider,external_id)
    values($1,$2,$3,'ZZZ-ASK-ZERO','ZZZASKZERO','Recorded zero stock',0,0,'ea','local',$4)`,
  [fixture.companyId, fixture.locationId, zeroPartId, `qa-zero-${zeroPartId}`]);
  await pool.query(`insert into parts_catalog(company_id,part_number,normalized_part_number,description,uom_code,tracking_mode)
    select $1,'AAA-ASK-'||number,'AAAASK'||number,'Earlier Stock part','ea','quantity' from generate_series(1,22) number`,
  [fixture.companyId]);
  const firstStockPage = await page.request.get(`${base}/api/office/inventory/stock?limit=20&locationId=${fixture.locationId}`);
  assert.ok(firstStockPage.ok());
  const firstBatch = await firstStockPage.json();
  assert.ok(firstBatch.total > 20);
  assert.ok(!firstBatch.items.some((item) => item.catalogPartId === linkedPartId), "The source part is beyond the first Stock page.");
  const partLink = (id, companyId, locationId) =>
    `${base}/?view=inventory&adminView=inventory&inventorySection=stock&partId=${id}&companyId=${companyId}&taskLocation=${locationId}`;
  const linkedPart = page.getByRole("dialog", { name: "ZZZ-ASK-STOCK", exact: true });
  await page.goto(partLink(linkedPartId, fixture.companyId, fixture.locationId));
  await linkedPart.getByRole("heading", { name: "Maintenance shop", exact: true }).waitFor({ timeout: 5000 });
  await linkedPart.getByText("No local stock record.", { exact: true }).waitFor();
  assert.equal(await linkedPart.getByRole("button", { name: "Add stock", exact: true }).count(), 0);
  await page.reload();
  await linkedPart.getByRole("heading", { name: "Maintenance shop", exact: true }).waitFor();
  await linkedPart.getByRole("button", { name: "Close part details", exact: true }).click();
  assert.equal(new URL(page.url()).searchParams.has("partId"), false);
  async function exactStockRow(id) {
    const response = await page.request.get(`${base}/api/office/inventory/stock?catalogPartId=${id}&locationId=${fixture.locationId}&limit=1`);
    assert.ok(response.ok());
    return (await response.json()).items[0].locations[0];
  }
  assert.deepEqual([await exactStockRow(linkedPartId), await exactStockRow(zeroPartId)]
    .map(({ hasLocalStockRecord, quantityOnHand }) => [hasLocalStockRecord, quantityOnHand]), [[false, 0], [true, 0]]);
  await page.goto(partLink(zeroPartId, fixture.companyId, fixture.locationId));
  const recordedZero = page.getByRole("dialog", { name: "ZZZ-ASK-ZERO", exact: true });
  await recordedZero.getByRole("region", { name: "Maintenance shop stock balance" }).getByText("0 ea", { exact: true }).first().waitFor();
  assert.equal(await recordedZero.getByText("No local stock record.", { exact: true }).count(), 0);
  assert.equal((await pool.query("select count(*)::int as count from inventory_items where catalog_part_id=$1", [linkedPartId])).rows[0].count, 0);

  for (const [id, company, location] of [
    [randomUUID(), fixture.companyId, fixture.locationId],
    [otherPartId, fixture.otherCompanyId, otherYardId],
    [linkedPartId, fixture.otherCompanyId, fixture.locationId],
  ]) {
    await page.goto(partLink(id, company, location));
    await page.getByRole("alert").filter({ hasText: "This part is unavailable at the linked location." }).waitFor();
    assert.equal(await linkedPart.count(), 0);
    assert.equal(await page.getByText("Foreign Stock source", { exact: true }).count(), 0);
  }

  async function openFill() {
    await page.goto(`${base}/?view=inventory&inventorySection=stock`);
    await page.locator('[aria-label^="Open details for QA-DEF-FILL"]').click();
    await page.getByRole("button", { name: /Maintenance shop/ }).first().click();
    await page.getByRole("button", { name: "Record fill", exact: true }).click();
  }
  async function chooseDropdown(container, label, option) {
    await container.getByRole("button", { name: label }).click();
    await page.getByRole("listbox", { name: label, exact: true }).getByRole("option", { name: option }).click();
  }
  await openFill();
  const dialog = page.getByRole("dialog", { name: "Record fill" });
  try {
    await dialog.waitFor();
    await chooseDropdown(dialog, "How was the stock recorded?", "Draw from stock");
    await chooseDropdown(dialog, "Fleet unit", /QA-MAINT-1/);
  } catch (error) {
    console.log(await page.locator("body").ariaSnapshot());
    throw error;
  }
  await dialog.getByLabel("Amount (gal)", { exact: true }).fill("1.125");
  assert.ok(await dialog.evaluate((element) => element.getBoundingClientRect().width <= window.innerWidth));
  // The server commits this request but the browser loses its response.
  const fillPath = `/api/office/inventory/parts/${catalogPartId}/locations/${fixture.locationId}/fill-events`;
  await page.route(`**${fillPath}`, async (route) => {
    const committed = await route.fetch();
    assert.equal(committed.status(), 201, await committed.text());
    await route.abort();
  }, { times: 1 });
  await dialog.getByRole("button", { name: "Record fill", exact: true }).press("Enter");
  await dialog.getByRole("button", { name: "Check fill", exact: true }).waitFor();
  await openFill();
  await page.getByRole("button", { name: "Check fill", exact: true }).press("Enter");
  await page.getByText("Recorded 1.125 gal for QA-MAINT-1.", { exact: true }).waitFor();
  const stock = async () => (await pool.query("select quantity_on_hand from inventory_items where company_id=$1 and catalog_part_id=$2",
    [fixture.companyId,catalogPartId])).rows[0].quantity_on_hand;
  assert.equal(await stock(), "6.875");

  await page.goto(`${base}/?view=inventory&inventorySection=stock&fillLocation=${fixture.locationId}&fillVehicle=${fixture.assetId}`);
  const history = page.getByRole("dialog", { name: "Fill history" });
  await history.getByText("QA-MAINT-1 · 1.125 gal", { exact: true }).waitFor();
  await history.getByText("Stock evidence", { exact: true }).click();
  await history.getByText("Issue ID", { exact: true }).waitFor();
  await history.getByRole("button", { name: "Void entry", exact: true }).click();
  const correction = page.getByRole("dialog", { name: "Void fill entry" });
  await correction.getByLabel("Reason", { exact: true }).fill("Disposable QA entry correction");
  const restore = correction.getByRole("checkbox");
  await restore.check();
  await restore.uncheck();
  assert.equal(await correction.getByRole("button", { name: "Void and restore stock" }).isDisabled(), true);
  await restore.check();
  await correction.getByRole("button", { name: "Void and restore stock" }).click();
  await page.getByText("Fill voided and stock restored.", { exact: true }).waitFor();
  assert.equal(await stock(), "8.000");
  const saved = (await pool.query("select id from inventory_bulk_fill_events where company_id=$1", [fixture.companyId])).rows[0];
  await page.goto(`${base}/?view=inventory&inventorySection=stock&fillLocation=${fixture.locationId}&fillEvent=${saved.id}`);
  await page.getByText("Voided · Disposable QA entry correction", { exact: true }).waitFor();
  const { reserveAggregateWorkorderUsage, markAggregateUsagesPending, consumeAggregateUsagesForApproval } =
    await import("../../src/server/db/repositories/inventory-aggregate-workorder-usage.repo.js");
  const workorderId = randomUUID();
  await pool.query(`insert into operational_workorders(
    id,company_id,serial,asset_id,location_id,created_by_user_id,concern,status,created_at)
    values($1,$2,'QA-FILL-BROWSER-WO',$3,$4,$5,'Workorder fill QA','in_progress',now()-interval '1 hour')`,
  [workorderId, fixture.companyId, fixture.assetId, fixture.locationId, fixture.officeId]);
  const usage = await reserveAggregateWorkorderUsage({
    workorderId, catalogPartId, companyIds: [fixture.companyId], locationIds: [fixture.locationId],
    actorId: fixture.officeId, sourcePositionId, quantity: 3, uomCode: "gal",
    repairOrder: "QA confirmed measured use", idempotencyKey: randomUUID(), requestHash: "a".repeat(64),
  });
  assert.equal(usage.kind, "reserved");
  const client = await pool.connect();
  try {
    await client.query("begin");
    const approval = { workorderId, companyId: fixture.companyId, actorId: fixture.officeId };
    await markAggregateUsagesPending(client, approval);
    await consumeAggregateUsagesForApproval(client, approval);
    await client.query("update operational_workorders set status='closed',closed_at=now() where company_id=$1 and id=$2", [fixture.companyId, workorderId]);
    await client.query("commit");
  } finally {
    client.release();
  }
  assert.equal(await stock(), "5.000");
  await openFill();
  await chooseDropdown(dialog, "How was the stock recorded?", "Already recorded on a Workorder");
  await chooseDropdown(dialog, "Approved Workorder usage", /QA-FILL-BROWSER-WO/);
  const fillTime = dialog.getByLabel(/Fill date and time/);
  assert.equal(await fillTime.inputValue(), "");
  await fillTime.fill(await page.evaluate(() => {
    const event = new Date(Date.now() - 60_000);
    return new Date(event.getTime() - event.getTimezoneOffset()*60_000).toISOString().slice(0,16);
  }));
  await dialog.getByLabel("Amount (gal)", { exact: true }).fill("1.125");
  await dialog.getByRole("button", { name: "Record fill", exact: true }).press("Enter");
  await page.getByText("Recorded 1.125 gal for QA-MAINT-1.", { exact: true }).waitFor();
  await page.getByRole("link", { name: "QA-FILL-BROWSER-WO", exact: true }).waitFor();
  assert.equal(await stock(), "5.000", "Annotating an approved Workorder does not issue stock again");
  await chooseDropdown(history, "Fill source", "Stock draws");
  await history.getByText("Voided · Disposable QA entry correction", { exact: true }).waitFor();
  assert.equal(await history.getByRole("link", { name: "QA-FILL-BROWSER-WO" }).count(), 0);
  await chooseDropdown(history, "Fill source", "Workorder usage");
  await history.getByRole("link", { name: "QA-FILL-BROWSER-WO", exact: true }).waitFor();
  const recorded = (await pool.query("select id from inventory_workorder_bulk_fill_events where company_id=$1", [fixture.companyId])).rows[0];
  await page.goto(`${base}/?view=inventory&inventorySection=stock&fillLocation=${fixture.locationId}&fillEvent=${recorded.id}&fillSource=workorder`);
  await history.getByRole("button", { name: "Void entry", exact: true }).click();
  await correction.getByLabel("Reason", { exact: true }).fill("Duplicate Workorder annotation");
  assert.equal(await correction.getByRole("checkbox").count(), 0);
  await correction.getByRole("button", { name: "Void fill entry" }).click();
  await page.getByText("Workorder fill voided.", { exact: true }).waitFor();
  assert.equal(await stock(), "5.000", "Voiding annotation does not restore Workorder stock");

  const reviewResponse = await page.request.post(`${base}${fillPath}`, { data: {
    source: "workorder", aggregateUsageId: usage.usage.id, quantity: "1.125", uomCode: "gal",
    occurredAt: new Date(Date.now() - 60_000).toISOString(), idempotencyKey: randomUUID(),
  } });
  assert.equal(reviewResponse.status(), 201, await reviewResponse.text());
  await pool.query("update operational_workorders set asset_id=null where company_id=$1 and id=$2", [fixture.companyId, workorderId]);
  await pool.query("update operational_workorders set asset_id=$3 where company_id=$1 and id=$2", [fixture.companyId, workorderId, fixture.assetId]);
  await page.goto(`${base}/?view=inventory&inventorySection=stock&fillLocation=${fixture.locationId}&fillSource=workorder`);
  await history.getByText("Some fill entries need review and were excluded from confirmed totals.").waitFor();
  assert.equal(await history.getByText(/Needs review ·/).count(), 0);
  await history.getByRole("checkbox", { name: "Include voided and needs review" }).check();
  await history.getByText(/Needs review · The Workorder unit or yard changed/).waitFor();
  await history.getByText("Voided · Duplicate Workorder annotation", { exact: true }).waitFor();
  await history.getByRole("checkbox", { name: "Include voided and needs review" }).uncheck();
  await history.getByText("No recorded fills match these filters.").waitFor();
  assert.equal(await stock(), "5.000");

  const unauthenticated = await fetch(`${base}/api/office/inventory/fill-events?locationId=${fixture.locationId}`);
  assert.equal(unauthenticated.status, 401);
  console.log("Bulk fill browser passed: mobile Stock entry, lost-response recovery, persistent all-part evidence, correction, and Workorder annotation without additional stock movement, and authentication.");

  const adminEmail = `reporting-admin-${randomUUID()}@example.test`;
  const admin = await auth.api.signUpEmail({ body: { name: "QA Reporting Admin", email: adminEmail, password } });
  const adminId = randomUUID();
  await pool.query("insert into user_profiles(id,auth_user_id,display_name) values($1,$2,'QA Reporting Admin')", [adminId, admin.user.id]);
  await pool.query("insert into user_company_memberships(user_id,company_id,role) values($1,$2,'admin')", [adminId, fixture.companyId]);
  const adminPage = await browser.newPage({ viewport: { width: 390, height: 844 } });
  adminPage.setDefaultTimeout(15000);
  await adminPage.goto(base);
  await adminPage.getByLabel("Username or email", { exact: true }).fill(adminEmail);
  await adminPage.locator("#login-password").fill(password);
  await adminPage.getByRole("button", { name: "Sign in", exact: true }).click();
  await adminPage.locator("#login-password").waitFor({ state: "hidden" });

  const familyPath = (id) => `/api/office/inventory/parts/${id}/reporting-family`;
  const familyId = productFamilyByCode("def").id;
  const reportingLink = partLink(catalogPartId, fixture.companyId, fixture.locationId);
  async function openReportingGroup(actorPage) {
    await actorPage.goto(reportingLink);
    const details = actorPage.getByRole("dialog", { name: "QA-DEF-FILL", exact: true });
    await details.getByRole("button", { name: "Details", exact: true }).click();
    await details.getByText("Reporting group", { exact: true }).press("Enter");
    return details;
  }
  const adminDetails = await openReportingGroup(adminPage);
  const familyControl = adminDetails.getByRole("button", { name: /Product family/ });
  const saveGroup = adminDetails.getByRole("button", { name: "Save group", exact: true });
  await familyControl.getByText("Unclassified", { exact: true }).waitFor();
  await familyControl.press("ArrowDown");
  await adminPage.getByRole("option", { name: "DEF fluid", exact: true }).click();
  let firstRequest;
  await adminPage.route(`**${familyPath(catalogPartId)}`, async (route) => {
    firstRequest = route.request().postDataJSON();
    const committed = await route.fetch();
    assert.equal(committed.status(), 200, await committed.text());
    await route.abort();
  }, { times: 1 });
  await saveGroup.press("Enter");
  await adminDetails.getByRole("alert").waitFor();
  await familyControl.getByText("DEF fluid", { exact: true }).waitFor();
  const retryResponse = adminPage.waitForResponse((response) =>
    new URL(response.url()).pathname === familyPath(catalogPartId) && response.request().method() === "PATCH");
  await saveGroup.press("Enter");
  const retry = await retryResponse;
  assert.deepEqual(retry.request().postDataJSON(), firstRequest);
  assert.equal((await retry.json()).replayed, true);
  await adminDetails.getByText("Reporting group saved.", { exact: true }).waitFor();
  assert.deepEqual(await exactStockRow(catalogPartId).then(({ quantityOnHand }) => quantityOnHand), 5);

  const officeDetails = await openReportingGroup(page);
  const officeFamily = officeDetails.getByRole("button", { name: /Product family/ });
  await officeFamily.getByText("DEF fluid", { exact: true }).waitFor();
  assert.equal(await officeFamily.isDisabled(), true);
  assert.equal(await officeDetails.getByRole("button", { name: "Save group", exact: true }).count(), 0);
  const newCommand = { data: { familyId, expectedVersion: 1, requestId: randomUUID() } };
  assert.equal((await page.request.patch(`${base}${familyPath(catalogPartId)}`, newCommand)).status(), 403);
  assert.equal((await adminPage.request.get(`${base}${familyPath(otherPartId)}`)).status(), 404);
  assert.equal((await adminPage.request.patch(`${base}${familyPath(otherPartId)}`, newCommand)).status(), 404);
  assert.equal((await fetch(`${base}${familyPath(catalogPartId)}`)).status, 401);
  const { rows: familyEvents } = await pool.query(
    "select request_id,version from parts_catalog_reporting_family_events where company_id=$1 and catalog_part_id=$2",
    [fixture.companyId, catalogPartId]);
  assert.deepEqual(familyEvents, [{ request_id: firstRequest.requestId, version: 1 }]);
  console.log("Reporting family browser passed: authenticated mobile Stock Details, keyboard selection, durable save and lost-response retry, Office read-only after reload, tenant and authentication denial, unchanged stock.");

  for (const input of ["touch", "mouse"]) {
    const touch = input === "touch";
    const sourcePage = await browser.newPage({
      viewport: touch ? { width: 390, height: 844 } : { width: 1440, height: 900 },
      hasTouch: touch, isMobile: touch,
      timezoneId: "America/Los_Angeles",
    });
    try {
      await sourcePage.goto(base);
      await sourcePage.getByLabel("Username or email", { exact: true }).fill(email);
      await sourcePage.locator("#login-password").fill(password);
      await sourcePage.getByRole("button", { name: "Sign in", exact: true }).click();
      await sourcePage.locator("#login-password").waitFor({ state: "hidden" });
      await sourcePage.goto(`${base}/?view=inventory&adminView=inventory&inventorySection=reports&reportLocation=${fixture.locationId}`);
      await sourcePage.getByRole("tab", { name: "Ask", exact: true }).click();
      const ask = sourcePage.getByRole("tabpanel", { name: "Ask", exact: true });
      await ask.getByLabel("Your question", { exact: true }).fill("Find part QA-DEF-FILL");
      await ask.getByRole("button", { name: "Ask", exact: true }).click();
      await ask.getByRole("button", { name: "View results", exact: true }).click();
      const sourceLink = ask.getByRole("region", { name: "Results" })
        .getByRole("link", { name: "QA-DEF-FILL", exact: true });
      const destination = new URL(await sourceLink.getAttribute("href"), base);
      assert.equal(destination.origin, base);
      assert.equal(destination.pathname, "/");
      assert.equal(destination.searchParams.get("partId"), catalogPartId);
      assert.equal(destination.searchParams.get("companyId"), fixture.companyId);
      assert.equal(destination.searchParams.get("taskLocation"), fixture.locationId);
      assert.equal(destination.searchParams.get("inventorySection"), "stock");

      if (touch) await sourceLink.tap();
      else await sourceLink.click();
      await sourcePage.waitForURL(destination.href);
      const details = sourcePage.getByRole("dialog", { name: "QA-DEF-FILL", exact: true });
      const balance = details.getByRole("region", { name: "Maintenance shop stock balance" });
      await balance.getByText("5 gal", { exact: true }).first().waitFor();
      await details.getByRole("button", { name: "Details", exact: true }).click();
      await details.getByText("Reporting group", { exact: true }).click();
      const group = details.getByRole("button", { name: /Product family/ });
      await group.getByText("DEF fluid", { exact: true }).waitFor();
      assert.equal(await group.isDisabled(), true);
      assert.equal(await stock(), "5.000");
      console.log(`Ask Stock source browser passed: first ${input} activation at ${touch ? 390 : 1440}px opened the exact existing part, with unchanged stock and read-only Reporting group.`);
    } finally {
      await sourcePage.close();
    }
  }
} finally {
  await browser?.close();
  if (server?.exitCode === null) {
    server.kill("SIGTERM");
    await Promise.race([new Promise((resolve) => server.once("exit", resolve)), delay(3000)]);
    if (server.exitCode === null) server.kill("SIGKILL");
  }
  await closePool();
  await rm(directory,{ recursive: true, force: true });
}
