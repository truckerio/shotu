import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import {
  access,
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createServer as netServer } from "node:net";
import { createServer as httpServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
import { seedInspectionMaintenanceBase } from "./inspection-maintenance-fixture.js";

assert.equal(
  process.env.RUN_INSPECTION_MAINTENANCE_INTEGRATION,
  "1",
  "Use the disposable DB runner.",
);
const db = new URL(process.env.DATABASE_URL || "");
assert.match(db.pathname, /^\/inspection_maintenance_test_[a-f0-9]{32}$/);
const root = process.cwd(),
  artifacts = await mkdtemp(join(tmpdir(), "reports-workflow-")),
  app = join(artifacts, "app");
const probe = netServer();
await new Promise((ok, bad) =>
  probe.once("error", bad).listen(0, "127.0.0.1", ok),
);
const port = probe.address().port;
await new Promise((ok) => probe.close(ok));
const base = `http://localhost:${port}`;
let askOnline = true;
const ai = httpServer(async (req, res) => {
  if (req.method !== "POST" || req.url !== "/v1/responses")
    return res.writeHead(404).end();
  let body = "";
  for await (const chunk of req) body += chunk;
  const input = JSON.parse(body);
  assert.equal(input.text?.format?.strict, true);
  if (!askOnline) return res.writeHead(503).end("offline");
  const question = JSON.parse(input.input?.[1]?.content || "{}").question || "";
  const answer = question.includes("clarify")
    ? {
        intent: "part_price_history",
        period: { preset: "unchanged" },
        entitySearch: [],
        clarification: null,
      }
    : {
        intent: "received_purchase_lines",
        period: { preset: "unchanged" },
        entitySearch: [],
        display: "table",
        clarification: null,
      };
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify({ output_text: JSON.stringify(answer) }));
});
await new Promise((ok) => ai.listen(0, "127.0.0.1", ok));
const provider = `http://127.0.0.1:${ai.address().port}/v1`;
await mkdir(app);
await copyFile(join(root, "server.js"), join(app, "server.js"));
for (const n of ["src", "shared", "node_modules", "package.json"])
  await symlink(join(root, n), join(app, n));
const built = spawnSync(
  process.execPath,
  [
    "node_modules/vite/bin/vite.js",
    "build",
    "--config",
    "frontend/vite.config.js",
    "--outDir",
    join(app, "frontend", "dist"),
  ],
  { cwd: root, stdio: "inherit" },
);
assert.equal(built.status, 0, "Fresh UI build succeeds.");
Object.assign(process.env, {
  HOST: "127.0.0.1",
  PORT: String(port),
  BETTER_AUTH_URL: base,
  AUTH_TRUSTED_ORIGINS: base,
  BETTER_AUTH_SECRET: `reports-${randomUUID()}-${randomUUID()}`,
  NODE_ENV: "development",
  SAMSARA_SYNC_ON_STARTUP: "false",
  WORKORDER_STORAGE_DIR: join(artifacts, "storage"),
  REPORTS_OPENAI_API_KEY: "qa",
  OPENAI_API_BASE_URL: provider,
  REPORTS_OPENAI_BASE_URL: provider,
});
const { getPool, closePool } = await import("../../src/server/db/pool.js");
const { auth } = await import("../../src/server/auth/auth.js");
const { savePurchase, receivePurchaseOrder } =
  await import("../../src/server/modules/inventory/inventory-purchasing.service.js");
const { readPurchaseOrderForReceipt } =
  await import("../../src/server/db/repositories/inventory-purchasing.repo.js");
const pool = getPool();
let server, browser, page;
const definition = (f, more = {}) => ({
  version: 1,
  kind: "received_purchase_lines",
  companyId: f.companyId,
  locationIds: [f.locationId],
  period: { from: "2026-01-01", to: "2026-12-31", dateBasis: "received_at" },
  timezone: "America/Los_Angeles",
  filters: { currency: "USD" },
  sort: "newest",
  page: 1,
  pageSize: 100,
  ...more,
  filters: { currency: "USD", ...(more.filters || {}) },
});
async function ready() {
  for (let i = 0; i < 150; i++) {
    if ((await fetch(`${base}/health/live`).catch(() => null))?.ok) return;
    await new Promise((ok) => setTimeout(ok, 100));
  }
  throw Error("Isolated Reports app did not start.");
}
async function account(id, label) {
  const username = `reports${label}${randomUUID().slice(0, 8)}`,
    password = `Reports-${randomUUID()}!`;
  const signup = await auth.api.signUpEmail({
    body: {
      name: `QA ${label}`,
      email: `${username}@example.test`,
      username,
      displayUsername: username,
      password,
    },
  });
  await pool.query("update user_profiles set auth_user_id=$2 where id=$1", [
    id,
    signup.user.id,
  ]);
  return { username, password };
}
async function login(ctx, credentials) {
  const p = await ctx.newPage();
  await p.goto(base);
  await p
    .getByLabel("Username or email", { exact: true })
    .fill(credentials.username);
  await p.locator("#login-password").fill(credentials.password);
  await p.getByRole("button", { name: "Sign in", exact: true }).click();
  await p.locator("#login-password").waitFor({ state: "hidden" });
  return p;
}
const post = (ctx, path, data) => ctx.request.post(`${base}${path}`, { data });
async function digest(companyId) {
  return JSON.stringify(
    (
      await pool.query(
        `select (select json_agg(x order by x.id)::text from (select id,quantity_on_hand,quantity_reserved from inventory_items where company_id=$1) x) items,(select json_agg(x order by x.position_id,x.inventory_item_id)::text from (select position_id,inventory_item_id,catalog_part_id,quantity,quantity_reserved from inventory_position_balances where company_id=$1) x) positions,(select json_agg(x order by x.id)::text from (select id,catalog_part_id,quantity_on_hand,unit_cost from inventory_aggregate_cost_layers where company_id=$1) x) layers,(select json_agg(x order by x.id)::text from (select id,catalog_part_id,quantity_delta,receipt_id from inventory_stock_movements where company_id=$1) x) movements,(select json_agg(x order by x.id)::text from (select id,status from inventory_serialized_units where company_id=$1) x) serials,(select json_agg(x order by x.id)::text from (select id,status,received_at from inventory_purchase_deliveries where company_id=$1) x) deliveries`,
        [companyId],
      )
    ).rows[0],
  );
}
async function receipt(f, { prefix, currency = "USD", count, special = {} }) {
  const context = {
      actor: { id: f.officeId, role: "office" },
      companyIds: new Set([f.companyId]),
      locationIds: new Set([f.locationId]),
    },
    supplierId = randomUUID();
  await pool.query(
    "insert into inventory_suppliers(id,company_id,name) values($1,$2,$3)",
    [supplierId, f.companyId, `QA Reports ${prefix}`],
  );
  const lines = Array.from({ length: count }, (_, i) => ({
    partNumber: `${prefix}-${String(i + 1).padStart(3, "0")}`,
    description: `QA receipt ${i + 1}`,
    uomCode: i === 1 ? "gal" : "ea",
    trackingMode: "quantity",
    quantity: 2,
    unitPrice:
      prefix === "USD" && i === 0
        ? null
        : String(i === 0 ? 12.34 : i === 1 ? 3.5 : 10 + i / 10),
  }));
  const saved = await savePurchase(
    {
      action: "create",
      locationId: f.locationId,
      supplierId,
      currency,
      notes: "QA canonical Reports fixture",
      expectedDeliveryDate: null,
      placeOrder: false,
      idempotencyKey: randomUUID(),
      lines,
    },
    context,
  );
  await pool.query(
    "update inventory_purchase_orders set status='ordered' where id=$1",
    [saved.order.id],
  );
  const recorded = await receivePurchaseOrder(
    saved.order.id,
    {
      locationId: f.locationId,
      expectedVersion: saved.order.version,
      idempotencyKey: randomUUID(),
      reference: `QA-${prefix}`,
      lines: saved.order.lines.map((line) => {
        const lineIndex = Number(line.part_number.match(/-(\d+)$/)?.[1]) - 1;
        assert.ok(
          Number.isInteger(lineIndex) && lineIndex >= 0,
          "QA part number has a stable line index.",
        );
        const kind = special[lineIndex] || "accepted";
        return {
          purchaseLineId: line.id,
          acceptedQuantity: kind === "accepted" ? 2 : 0,
          heldQuantity: kind === "held" ? 2 : 0,
          rejectedQuantity: kind === "rejected" ? 2 : 0,
          notReceivedQuantity: kind === "shortage" ? 2 : 0,
          outcome:
            { held: "damaged", rejected: "wrong", shortage: "short" }[kind] ||
            kind,
          notes: `QA ${kind}`,
          holdLocation: kind === "held" ? "QA HOLD" : "",
          serialNumbers: [],
        };
      }),
    },
    context,
  );
  assert.equal(recorded.recorded, true);
  // Different receipt months make trend layout and drill-down meaningful.
  await pool.query("update inventory_purchase_deliveries set received_at=$2 where company_id=$1 and order_id=$3", [f.companyId, prefix === "USD" ? "2026-10-15T18:00:00Z" : "2026-11-15T18:00:00Z", saved.order.id]);
  const order = await readPurchaseOrderForReceipt({
    companyIds: [f.companyId],
    locationIds: [f.locationId],
    locationId: f.locationId,
    orderId: saved.order.id,
  });
  const firstPart = order.lines.find(
    (line) => line.part_number === `${prefix}-001`,
  );
  assert.ok(
    firstPart?.catalog_part_id,
    "First QA part has catalog identity after receipt.",
  );
  const knownPart = order.lines.find(line => line.part_number === `${prefix}-005`);
  if (prefix === "USD") {
    assert.ok(knownPart?.catalog_part_id);
    // Historical PO lines may predate a catalog binding; the posted receipt owns identity.
    await pool.query("update inventory_purchase_lines set catalog_part_id=null where id=$1 and company_id=$2", [knownPart.id, f.companyId]);
  }
  return { partId: firstPart.catalog_part_id, knownPartId: knownPart?.catalog_part_id };
}
try {
  const f = await seedInspectionMaintenanceBase(pool),
    adminId = randomUUID(),
    unassignedId = randomUUID();
  await pool.query(
    "insert into user_profiles(id,display_name) values($1,'QA reports admin'),($2,'QA reports unassigned')",
    [adminId, unassignedId],
  );
  await pool.query(
    "insert into user_company_memberships(user_id,company_id,role) values($1,$3,'admin'),($2,$3,'office')",
    [adminId, unassignedId, f.companyId],
  );
  await pool.query(
    "insert into user_location_memberships(user_id,location_id,company_id) values($1,$2,$3)",
    [adminId, f.locationId, f.companyId],
  );
  const users = {
    office: await account(f.officeId, "office"),
    mechanic: await account(f.mechanicId, "mechanic"),
    other: await account(f.otherOfficeId, "other"),
    unassigned: await account(unassignedId, "unassigned"),
    admin: await account(adminId, "admin"),
  };
  const main = await receipt(f, { prefix: "USD", count: 100 });
  await receipt(f, {
    prefix: "USD2",
    count: 5,
    special: { 1: "held", 2: "rejected", 3: "shortage" },
  });
  await receipt(f, { prefix: "CAD", currency: "CAD", count: 1 });
  server = spawn(process.execPath, ["server.js"], {
    cwd: app,
    env: process.env,
    stdio: "ignore",
  });
  await ready();
  browser = await chromium.launch();
  const office = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    }),
    mechanic = await browser.newContext(),
    other = await browser.newContext(),
    unassigned = await browser.newContext(),
    admin = await browser.newContext(),
    anon = await browser.newContext();
  page = await login(office, users.office);
  await login(mechanic, users.mechanic);
  await login(other, users.other);
  await login(unassigned, users.unassigned);
  await login(admin, users.admin);
  const d = definition(f);
  for (const [ctx, status, label] of [
    [anon, 401, "anonymous"],
    [mechanic, 403, "mechanic"],
    [other, 404, "cross tenant"],
    [unassigned, 404, "unassigned"],
  ]) {
    const r = await post(ctx, "/api/office/reports/run", d);
    assert.equal(r.status(), status, `${label} report boundary`);
  }
  let r = await post(admin, "/api/office/reports/run", d);
  assert.equal(
    r.status(),
    200,
    "Admin has report access in the assigned shop.",
  );
  const before = await digest(f.companyId);
  r = await post(office, "/api/office/reports/run", d);
  assert.equal(r.status(), 200, await r.text());
  const report = await r.json();
  assert.equal(await digest(f.companyId), before, "Reports are read-only.");
  assert.deepEqual(report.definition, d);
  assert.ok(report.export.contentHash);
  for (const row of report.rows) {
    assert.match(row.receivedAt, /Z$/);
    assert.match(row.receivedDisplay, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} [+-]\d{2}:\d{2}$/);
    assert.equal(row.receivedDisplay.slice(0, 10), row.receivedLocalDate);
  }
  assert.equal(report.export.rowCount, 104);
  assert.equal(report.rows.length, 100);
  assert.equal(report.pagination.pageCount, 2);
  assert.equal(
    report.summaries.find((x) => x.currency === "USD")?.value,
    "3002.28",
  );
  assert.equal(report.coverage.heldRows, 1);
  assert.equal(report.coverage.rejectedRows, 1);
  assert.equal(report.coverage.unknownCostRows, 1);
  assert.equal(report.coverage.knownValueRows, 103);
  assert.ok(
    report.rows.every(
      (x) => x.purchaseOrderId && x.deliveryId && x.evidence.length >= 2,
    ),
  );
  r = await post(office, "/api/office/reports/run", { ...d, page: 2 });
  assert.equal(r.status(), 200);
  assert.equal((await r.json()).rows.length, 4);
  r = await post(
    office,
    "/api/office/reports/run",
    definition(f, { kind: "received_purchase_trend", sort: "oldest" }),
  );
  assert.equal(r.status(), 200);
  assert.ok((await r.json()).charts.length);
  r = await post(
    office,
    "/api/office/reports/run",
    definition(f, {
      kind: "expensive_received_purchases",
      sort: "highest_unit_cost",
      filters: { currency: "USD", minUnitPrice: "19" },
    }),
  );
  assert.equal(r.status(), 200);
  const expensiveResult = await r.json();
  assert.equal(expensiveResult.rows.length, 10);
  assert.ok(expensiveResult.rows.every((x) => Number(x.unitCost) >= 19));
  r = await post(
    office,
    "/api/office/reports/run",
    definition(f, {
      kind: "part_price_history",
      sort: "oldest",
      filters: { currency: "USD", catalogPartId: main.knownPartId },
    }),
  );
  assert.equal(r.status(), 200);
  const partHistory = await r.json();
  assert.equal(partHistory.rows.length, 1, "A received PO part resolves to its recorded catalog identity.");
  assert.equal(partHistory.rows[0].part.catalogPartId, main.knownPartId);
  assert.equal(partHistory.charts[0].points.length, 1);
  assert.ok(Array.isArray(partHistory.charts));
  r = await post(office, "/api/office/reports/ask", {
    question: "Show received purchases",
    definition: d,
  });
  assert.equal(r.status(), 200);
  const asked = await r.json();
  assert.equal(asked.state, "complete");
  assert.equal(asked.interpretation.intent, "received_purchase_lines");
  r = await post(office, "/api/office/reports/ask", {
    question: "clarify price history",
    definition: d,
  });
  assert.equal(r.status(), 200);
  assert.equal((await r.json()).state, "needs_clarification");
  r = await post(office, "/api/office/reports/export", {
    definition: d,
    expectedContentHash: report.export.contentHash,
    format: "csv",
  });
  assert.equal(r.status(), 200);
  const csv = await r.text();
  assert.match(csv, /USD2-005/);
  assert.ok(csv.includes('"Received (report timezone)","Received at (UTC)"'));
  assert.ok(csv.includes(report.rows[0].receivedDisplay));
  assert.ok(csv.includes(report.rows[0].receivedAt));
  assert.match(csv, /Records","104/);
  r = await post(office, "/api/office/reports/export", {
    definition: d,
    expectedContentHash: report.export.contentHash,
    format: "pdf",
  });
  assert.equal(r.status(), 200, await r.text());
  const pdf = Buffer.from(await r.body());
  assert.match(pdf.subarray(0, 5).toString("ascii"), /^%PDF-/);
  await writeFile(join(artifacts, "report.pdf"), pdf);
  await pool.query(
    "update inventory_receipt_lines set unit_cost=21.0000 where company_id=$1 and catalog_part_id=$2",
    [f.companyId, main.partId],
  );
  r = await post(office, "/api/office/reports/export", {
    definition: d,
    expectedContentHash: report.export.contentHash,
    format: "csv",
  });
  assert.equal(r.status(), 409, "stale export");
  await page.goto(
    `${base}/?view=inventory&adminView=inventory&inventorySection=reports&reportLocation=${f.locationId}&reportFrom=2026-01-01&reportTo=2026-12-31&reportView=purchases&reportCurrency=USD`,
  );
  await page
    .getByRole("heading", { name: "Reports", exact: true })
    .first()
    .waitFor();
  assert.equal(
    await page.getByRole("heading", { name: "Reports", exact: true }).count(),
    1,
    "Reports has one canonical page heading.",
  );
  await page
    .getByRole("heading", { name: "Received purchases", exact: true })
    .first()
    .waitFor();
  await page.reload();
  await page
    .getByRole("heading", { name: "Received purchases", exact: true })
    .first()
    .waitFor();
  const chartBounds = await page.locator(".reports-chart").evaluateAll(nodes => nodes.map(node => {const b=node.getBoundingClientRect(); return {x:b.x,y:b.y,width:b.width};}));
  assert.equal(chartBounds.length, 2);
  assert.ok(chartBounds[1].x > chartBounds[0].x + chartBounds[0].width);
  assert.ok(Math.abs(chartBounds[1].y-chartBounds[0].y)<2);
  assert.ok((await page.locator(".reports-records").boundingBox()).y < 900);
  await page.screenshot({
    path: join(artifacts, "desktop.png"),
    fullPage: false,
  });
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: /^Export/ }).click();
  await page.getByRole("menuitem", { name: "Export CSV", exact: true }).click();
  const downloadedCsv = await download;
  assert.equal(await downloadedCsv.failure(), null);
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  await page.getByRole("combobox", { name: "Part (optional)", exact: true }).fill("USD-005");
  const selectedReport = page.waitForResponse(response => response.url().endsWith("/api/office/reports/run") && response.request().method() === "POST" && JSON.parse(response.request().postData() || "{}").filters?.catalogPartId);
  await page.getByRole("option", { name: /USD-005/ }).click();
  const selectedResponse = await selectedReport;
  assert.equal(selectedResponse.status(), 200, await selectedResponse.text());
  const selectedBody = await selectedResponse.json();
  assert.equal(selectedBody.definition.filters.catalogPartId, main.knownPartId);
  assert.equal(selectedBody.rows.length, 1);
  assert.equal(selectedBody.rows[0].part.partNumber, "USD-005");
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await page.getByRole("button", { name: "Clear part filter: USD-005", exact: true }).waitFor();
  assert.ok(new URL(page.url()).searchParams.get("reportPart"));
  await page.locator('.reports-table [data-label="Part"]').waitFor();
  assert.equal((await page.locator('.reports-table [data-label="Part"]').innerText()).split("\n")[0], "USD-005");
  assert.equal(await page.locator(".reports-table [role=row]").count(), 2);
  await page.reload();
  await page.locator('.reports-table [data-label="Part"]').waitFor();
  assert.equal((await page.locator('.reports-table [data-label="Part"]').innerText()).split("\n")[0], "USD-005");
  await page.getByRole("button", { name: "Clear part filter: USD-005", exact: true }).click();
  await page.getByRole("heading", { name: "Received purchases", exact: true }).waitFor();
  await page.setViewportSize({ width: 768, height: 1024 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await page.screenshot({ path: join(artifacts, "tablet.png"), fullPage: false });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  await page.getByRole("dialog", { name: "Filters", exact: true }).waitFor();
  await page.screenshot({ path: join(artifacts, "filters.png"), fullPage: false });
  await page.keyboard.press("Escape");
  await page.getByRole("tab", { name: "Ask", exact: true }).first().click();
  await page
    .getByRole("textbox", { name: "Question", exact: true })
    .fill("Show received purchases");
  await page.getByRole("button", { name: "Ask", exact: true }).first().click();
  await page
    .getByRole("heading", { name: "Received purchases", exact: true })
    .first()
    .waitFor();
  await page.screenshot({ path: join(artifacts, "ask.png"), fullPage: false });
  askOnline = false;
  await page
    .getByRole("textbox", { name: "Question", exact: true })
    .fill("Show received purchases again");
  await page.getByRole("button", { name: "Ask", exact: true }).first().click();
  await page.getByRole("alert").waitFor();
  assert.match(
    await page.getByRole("alert").textContent(),
    /temporarily unavailable/i,
  );
  await page.getByRole("tab", { name: "Reports", exact: true }).first().click();
  await page
    .getByRole("heading", { name: "Received purchases", exact: true })
    .first()
    .waitFor();
  askOnline = true;
  await page.setViewportSize({ width: 390, height: 844 });
  const toolbar = await page.locator(".reports-toolbar").boundingBox();
  assert.ok(toolbar.height <= 120, `Phone toolbar is ${toolbar.height}px`);
  assert.ok((await page.locator(".reports-summary-grid").boundingBox()).y < 650);
  const geo = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    width: innerWidth,
  }));
  assert.ok(geo.scroll <= geo.width + 1);
  await page.keyboard.press("Tab");
  assert.ok(
    await page.evaluate(() =>
      document.activeElement?.matches("button,input,textarea,[href]"),
    ),
  );
  await page.screenshot({
    path: join(artifacts, "mobile.png"),
    fullPage: false,
  });
  // Half-width CSS viewport covers the reflow required by desktop 200% zoom.
  await page.setViewportSize({ width: 720, height: 450 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await page.goto(
    `${base}/?view=inventory&adminView=inventory&inventorySection=reports&reportLocation=${randomUUID()}`,
  );
  await page
    .getByRole("alert")
    .filter({ hasText: "This shop is unavailable" })
    .waitFor();
  console.log(
    `PASS reports full API/browser regression. Artifacts: ${artifacts}`,
  );
  if (process.env.QA_KEEP_REPORTS_RUNTIME === "1") {
    const handoff = join(artifacts, "handoff.json"),
      resume = join(artifacts, "resume.txt");
    await writeFile(
      handoff,
      JSON.stringify({
        base,
        username: users.office.username,
        password: users.office.password,
        scope: { companyId: f.companyId, locationId: f.locationId },
      }),
      { mode: 0o600 },
    );
    await chmod(handoff, 0o600);
    for (let elapsed = 0; elapsed < 300000; elapsed += 500) {
      if (
        await access(resume).then(
          () => true,
          () => false,
        )
      )
        break;
      await delay(500);
    }
  }
} catch (error) {
  if (page) {
    await page
      .screenshot({ path: join(artifacts, "failure.png"), fullPage: true })
      .catch(() => {});
    await writeFile(
      join(artifacts, "failure-dom.txt"),
      await page
        .locator("body")
        .innerText()
        .catch(() => ""),
    ).catch(() => {});
  }
  console.error(`Reports QA failure artifacts: ${artifacts}`);
  throw error;
} finally {
  await browser?.close();
  if (server?.exitCode === null) server.kill("SIGTERM");
  await new Promise((ok) => ai.close(ok));
  await closePool();
}
