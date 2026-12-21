import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import {
  access,
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createServer as netServer } from "node:net";
import { createServer as httpServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
import ExcelJS from "exceljs";
import { DEFAULT_COMPANY_ID } from "../../src/server/db/company.js";
import { seedInspectionMaintenanceBase } from "./inspection-maintenance-fixture.js";
import { seedStockUsageAnalyticsFixture } from "./stock-usage-analytics-fixture.js";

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
  const answer = input.text?.format?.name === "ask_plan" ? {
    metrics: [question.includes("purchase value") ? "received_value" : "received_quantity"], groupBy: ["day"], entitySearch: [],
    period: JSON.parse(input.input?.[1]?.content || "{}").period,
    currency: null, clarification: null, order: null,
  } : question.includes("clarify")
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
async function checkChartPreviews(page, container, name) {
  const chart = page.locator(container).locator(".reports-chart").first();
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 850 });
    const overview = page.locator(name === "ask" ? ".ask-report" : ".reports-result").first();
    await overview.locator(".report-highlights").getByText("Most purchased part", { exact: true }).first().waitFor({ timeout: 4000 });
    await page.mouse.move(1, 1);
    await page.keyboard.press("Escape");
    await overview.evaluate(node => {
      const scroller = node.closest(".ask-report-pane, .reports-tab-content");
      if (scroller) scroller.scrollTop = 0;
    });
    await page.screenshot({ path: join(artifacts, `${name}-overview-${width}.png`), animations: "disabled" });
    assert.ok((await chart.locator(".reports-time-chart").boundingBox()).width <= 640);
    const slider = chart.getByRole("slider");
    await slider.press("End");
    await slider.press("Enter");
    const preview = chart.locator(".chart-preview");
    await preview.waitFor();
    assert.match(await preview.innerText(), /posted receipt/);
    await preview.scrollIntoViewIfNeeded();
    await chart.screenshot({ path: join(artifacts, `${name}-preview-${width}.png`), animations: "disabled" });
    await preview.getByRole("button", { name: "Close preview" }).click();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  }
  await page.setViewportSize({ width: 1440, height: 900 });
}

async function login(ctx, credentials, url = base) {
  const p = await ctx.newPage();
  await p.goto(url);
  await p
    .getByLabel("Username or email", { exact: true })
    .fill(credentials.username);
  await p.locator("#login-password").fill(credentials.password);
  await p.getByRole("button", { name: "Sign in", exact: true }).click();
  await p.locator("#login-password").waitFor({ state: "hidden" });
  return p;
}
const post = (ctx, path, data) => ctx.request.post(`${base}${path}`, { data });
const stockUsageReport = (ctx, locationId, options = {}) => ctx.request.get(`${base}/api/office/inventory/reports?${new URLSearchParams({
  locationId, section: "usage", from: "2026-11-01", to: "2026-11-30", timezone: "America/Los_Angeles", currency: "USD", ...options,
})}`);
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
  await pool.query("update inventory_purchase_deliveries set received_at=$2 where company_id=$1 and order_id=$3", [f.companyId, prefix === "USD" ? "2026-10-16T00:30:00Z" : "2026-11-15T18:00:00Z", saved.order.id]);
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
  const legacy = { ...f, companyId: DEFAULT_COMPANY_ID, locationId: randomUUID() };
  await pool.query("insert into locations(id,company_id,name) values($1,$2,'QA legacy reports shop')", [legacy.locationId, legacy.companyId]);
  await pool.query("insert into user_company_memberships(user_id,company_id,role) values($1,$2,'admin')", [adminId, legacy.companyId]);
  await pool.query("insert into user_location_memberships(user_id,location_id,company_id) values($1,$2,$3)", [adminId, legacy.locationId, legacy.companyId]);
  const legacyMain = await receipt(legacy, { prefix: "LEGACY", count: 1 });
  const main = await receipt(f, { prefix: "USD", count: 100 });
  await receipt(f, {
    prefix: "USD2",
    count: 5,
    special: { 1: "held", 2: "rejected", 3: "shortage" },
  });
  await receipt(f, { prefix: "CAD", currency: "CAD", count: 1 });
  const stockUsage = await seedStockUsageAnalyticsFixture(pool, f);
  // The fixture records historical usage in aggregate reservation timestamps,
  // while stock movement rows default created_at to insertion time. Align the
  // disposable ledger timestamps so selected-period stock reporting exercises
  // the same historical window as usage analytics (and remains deterministic).
  await pool.query(`
    update inventory_stock_movements movement
       set created_at = usage.reserved_at
      from workorder_aggregate_part_usages usage
     where movement.company_id = $1
       and usage.company_id = movement.company_id
       and usage.id = movement.aggregate_usage_id
       and usage.reserved_at is not null
  `, [f.companyId]);
  server = spawn(process.execPath, ["server.js"], {
    cwd: app,
    env: process.env,
    stdio: "ignore",
  });
  await ready();
  browser = await chromium.launch();
  const office = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      timezoneId: "America/Los_Angeles",
      locale: "en-US",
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
  for (const [ctx, status, label] of [[anon, 401, "anonymous"], [mechanic, 403, "mechanic"], [other, 404, "cross tenant"], [unassigned, 404, "unassigned"]]) {
    const denied = await stockUsageReport(ctx, f.locationId);
    assert.equal(denied.status(), status, `${label} Stock usage boundary`);
  }
  for (const invalid of [{ from: "2026-02-30" }, { from: "2026-12-01", to: "2026-11-30" }, { timezone: "not-a-timezone" }, { currency: "USD,CAD" }]) {
    assert.equal((await stockUsageReport(office, f.locationId, invalid)).status(), 400, "Invalid usage scope is rejected");
  }
  assert.equal((await stockUsageReport(admin, f.locationId)).status(), 200, "Assigned Admin can read usage analytics");
  const usageBefore = await digest(f.companyId);
  const usageResponse = await stockUsageReport(office, f.locationId);
  assert.equal(usageResponse.status(), 200, await usageResponse.text());
  const usage = await usageResponse.json();
  assert.equal(usage.mostUsedParts[0].catalogPartId, stockUsage.parts.topUsedId);
  assert.equal(usage.mostUsedParts[0].workorderCount, stockUsage.expected.topUsedWorkorderCount);
  assert.equal(usage.highestPartsCost[0].catalogPartId, stockUsage.parts.highestCostId);
  assert.equal(usage.highestPartsCost[0].knownCostTotal, stockUsage.expected.highestCostTotal);
  assert.ok(!usage.highestPartsCost.some(part => part.catalogPartId === stockUsage.parts.uomMismatchId), "Unknown-only costs must not be ranked as zero");
  assert.equal(usage.highestPartsCost.find(part => part.catalogPartId === stockUsage.parts.zeroCostId)?.knownCostTotal, stockUsage.expected.zeroCostTotal, "A genuinely recorded zero cost remains distinct from unknown");
  assert.equal(usage.mostUsedParts.find(part => part.catalogPartId === stockUsage.parts.serializedId)?.workorderCount, stockUsage.expected.serializedRemovedCount, "Genuine serialized removal retains historical installation usage");
  assert.ok(!usage.mostUsedParts.some(part => part.catalogPartId === stockUsage.parts.reversedId), "Reversed usage is excluded");
  assert.equal(usage.coverage.usageCount, stockUsage.expected.usageCount);
  assert.equal(usage.coverage.unknownCostUsageCount, stockUsage.expected.unknownCostUsageCount);
  assert.equal(usage.coverage.knownCostUsageCount, stockUsage.expected.knownCostUsageCount);
  assert.equal(usage.coverage.partialCostUsageCount, stockUsage.expected.partialCostUsageCount);
  assert.equal(usage.coverage.otherCurrencyUsageCount, stockUsage.expected.otherCurrencyUsageCount);
  assert.equal(usage.coverage.legacyRemovalWithoutInstallEvidenceCount, stockUsage.expected.legacyRemovalWithoutInstallEvidenceCount);
  assert.deepEqual([...usage.coverage.currencies].sort(), stockUsage.expected.currencies);
  assert.ok(usage.usageOverTime.some(point => point.workorderCount === 0), "Calendar buckets retain days without recorded usage");
  for (const point of usage.usageOverTime) assert.match(point.periodStart, /^\d{4}-\d{2}-\d{2}$/, "Trend bucket dates have a stable timezone-independent API representation");
  assert.ok(usage.usageOverTime.some(point => point.periodStart === "2026-11-10"));
  const weeklyUsage = await (await stockUsageReport(office, f.locationId, { to: "2027-01-31" })).json();
  assert.equal(weeklyUsage.period.bucket, "week");
  assert.equal(weeklyUsage.usageOverTime[0].periodStart, "2026-10-26", "Partial weeks retain their true calendar start for drilldown");
  assert.equal(weeklyUsage.usageOverTime[0].workorderCount, 1);
  const firstEvidence = await stockUsageReport(office, f.locationId, { includeEvidence: "true", catalogPartId: stockUsage.parts.topUsedId });
  assert.equal(firstEvidence.status(), 200, await firstEvidence.text());
  const evidence = (await firstEvidence.json()).evidence;
  assert.equal(evidence.total, stockUsage.expected.topUsedEvidenceTotal);
  assert.equal(evidence.pageCount, stockUsage.expected.topUsedPageCount);
  assert.equal(evidence.items.length, 25);
  const secondEvidence = (await (await stockUsageReport(office, f.locationId, { includeEvidence: "true", catalogPartId: stockUsage.parts.topUsedId, page: "2" })).json()).evidence;
  assert.equal(secondEvidence.items.length, stockUsage.expected.topUsedEvidenceTotal - 25);
  assert.ok([...evidence.items, ...secondEvidence.items].every(item => stockUsage.workorders.topUsed.includes(item.workorderId)));
  const expandedLegacy = await (await stockUsageReport(office, f.locationId, { from: "2026-10-01", includeEvidence: "true", catalogPartId: stockUsage.parts.serializedId })).json();
  assert.equal(expandedLegacy.coverage.legacyRemovalWithoutInstallEvidenceCount, 1, "Known installations outside the narrower period are not missing history");
  assert.ok(expandedLegacy.evidence.items.some(item => item.workorderId === stockUsage.workorders.legacyReusedId), "Reused legacy units retain their later proven installation");
  assert.equal((await stockUsageReport(office, f.locationId, { includeEvidence: "true", evidenceFrom: "2026-10-01" })).status(), 400, "Evidence cannot escape the selected period");
  const cadUsage = await (await stockUsageReport(office, f.locationId, { currency: "CAD" })).json();
  assert.ok(cadUsage.highestPartsCost.length > 0);
  assert.ok(cadUsage.highestPartsCost.every(part => part.currency === "CAD"), "Cost ranking never mixes currencies");
  const lateStockPage = await office.request.get(`${base}/api/office/inventory/reports?${new URLSearchParams({ locationId: f.locationId, section: "stock", from: stockUsage.period.from, to: stockUsage.period.to, timezone: stockUsage.period.timezone, page: "2" })}`);
  assert.equal(lateStockPage.status(), 200, await lateStockPage.text());
  const lateTopPart = (await lateStockPage.json()).items.find(item => item.id === stockUsage.parts.topUsedId);
  assert.ok(lateTopPart, "Most-used part is outside the first loaded stock page");
  assert.equal(lateTopPart.used_last_30_days, stockUsage.expected.topUsedSelectedIssueQuantity);
  assert.equal(await digest(f.companyId), usageBefore, "Stock usage, costs and drilldowns are read-only");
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
  assert.equal(partHistory.charts[0].points[0].label, "2026-10-15");
  assert.equal(partHistory.rows[0].receivedDisplay, "2026-10-15 17:30:00 -07:00");
  assert.ok(Array.isArray(partHistory.charts));
  const legacyDefinition = definition(legacy);
  r = await post(other, "/api/office/reports/run", legacyDefinition);
  assert.equal(r.status(), 404, "Legacy-company reports retain tenant scope.");
  r = await post(admin, "/api/office/reports/run", { ...legacyDefinition, companyId: "not-a-uuid" });
  assert.equal(r.status(), 400, "Malformed company IDs remain rejected.");
  r = await post(admin, "/api/office/reports/run", legacyDefinition);
  assert.equal(r.status(), 200, await r.text());
  const legacyReport = await r.json();
  assert.equal(legacyReport.definition.companyId, DEFAULT_COMPANY_ID);
  assert.equal(legacyReport.rows.length, 1);
  assert.equal(legacyReport.rows[0].part.catalogPartId, legacyMain.partId);
  r = await post(admin, "/api/office/reports/ask", { question: "Show received purchases", definition: legacyDefinition });
  assert.equal(r.status(), 200, await r.text());
  assert.equal((await r.json()).state, "complete");
  for (const format of ["csv", "pdf"]) {
    r = await post(admin, "/api/office/reports/export", {
      definition: legacyDefinition,
      expectedContentHash: legacyReport.export.contentHash,
      format,
    });
    assert.equal(r.status(), 200, await r.text());
    const bytes = Buffer.from(await r.body());
    if (format === "csv") assert.match(bytes.toString("utf8"), /LEGACY-001/);
    else assert.match(bytes.subarray(0, 5).toString("ascii"), /^%PDF-/);
  }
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
  const beforeUi = await digest(f.companyId);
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
  await page.goto(
    `${base}/?view=inventory&adminView=inventory&inventorySection=reports&reportLocation=${f.locationId}&reportFrom=2026-06-01&reportTo=2026-11-30&reportView=trend&reportCurrency=USD`,
  );
  await page
    .getByRole("heading", { name: "Received purchase value over time", exact: true })
    .waitFor();
  await checkChartPreviews(page, ".reports-charts", "reports");
  await page.getByText("View exact values", { exact: true }).click();
  const [monthlyResponse] = await Promise.all([
    page.waitForResponse((response) => {
    if (!response.url().endsWith("/api/office/reports/run") || response.request().method() !== "POST") return false;
    const body = JSON.parse(response.request().postData() || "{}");
    return body.kind === "received_purchase_lines";
    }),
    page.locator(".reports-chart .reports-point-values").getByRole("button", { name: "2026-11", exact: true }).click(),
  ]);
  const monthlyDefinition = JSON.parse(monthlyResponse.request().postData() || "{}");
  assert.equal(monthlyDefinition.period.from, "2026-11-01");
  assert.equal(monthlyDefinition.period.to, "2026-11-30");
  assert.equal(monthlyResponse.status(), 200, await monthlyResponse.text());
  assert.equal(new URL(page.url()).searchParams.get("reportFrom"), "2026-11-01");
  assert.equal(new URL(page.url()).searchParams.get("reportTo"), "2026-11-30");
  await page.getByRole("heading", { name: "Received purchases", exact: true }).waitFor();
  await page.reload();
  await page.getByRole("heading", { name: "Received purchases", exact: true }).waitFor();
  assert.equal(new URL(page.url()).searchParams.get("reportFrom"), "2026-11-01");
  assert.equal(new URL(page.url()).searchParams.get("reportTo"), "2026-11-30");
  await page.goto(
    `${base}/?view=inventory&adminView=inventory&inventorySection=reports&reportLocation=${f.locationId}&reportFrom=2026-01-01&reportTo=2026-12-31&reportView=purchases&reportCurrency=USD`,
  );
  await page.getByRole("heading", { name: "Received purchases", exact: true }).waitFor();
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
  const priceUrl = `${base}/?view=inventory&adminView=inventory&inventorySection=reports&reportLocation=${f.locationId}&reportFrom=2026-10-01&reportTo=2026-10-31&reportView=prices&reportPart=${main.knownPartId}&reportCurrency=USD`;
  const pricePhone = await browser.newContext({ storageState: await office.storageState(), viewport: { width: 390, height: 844 }, timezoneId: "America/Los_Angeles", isMobile: true, hasTouch: true });
  const priceMobile = await pricePhone.newPage();
  for (const pricePage of [page, priceMobile]) {
    await pricePage.goto(priceUrl);
    await pricePage.getByRole("heading", { name: "Historical recorded part prices", exact: true }).waitFor();
    await pricePage.locator('.reports-table [data-label="Received"]').getByText("2026-10-15 17:30:00 -07:00", { exact: true }).waitFor();
    await pricePage.locator(".reports-chart").getByText("2026-10-15", { exact: true }).first().waitFor();
    await pricePage.getByRole("button", { name: /^Export/ }).click();
    const [excel] = await Promise.all([
      pricePage.waitForEvent("download"),
      pricePage.getByRole("menuitem", { name: "Export Excel", exact: true }).click(),
    ]);
    assert.match(excel.suggestedFilename(), /\.xlsx$/);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(await excel.path());
    assert.deepEqual(workbook.worksheets.map(sheet => sheet.name), ["Summary", "Details"]);
    assert.equal(workbook.getWorksheet("Details").getCell("A2").value, "2026-10-15 17:30:00 -07:00");
    assert.equal(workbook.getWorksheet("Details").getCell("F2").value, "USD-005");
  }
  await pricePhone.close();
  await page.goto(`${base}/?view=inventory&adminView=inventory&inventorySection=reports&reportLocation=${f.locationId}&reportFrom=2026-01-01&reportTo=2026-12-31&reportView=purchases&reportCurrency=USD`);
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
  const conversationRequest = page.waitForResponse(response => response.url().endsWith("/api/ask/conversations") && response.request().method() === "POST");
  askOnline = false;
  await page.getByRole("textbox", { name: "Your question", exact: true }).fill("How do approvals work for estimates?");
  const helpRequest = page.waitForResponse(response => /\/api\/ask\/conversations\/[^/]+\/messages$/.test(response.url()) && response.request().method() === "POST");
  await page.locator(".ask-composer").getByRole("button", { name: "Ask", exact: true }).click();
  const created = await conversationRequest;
  assert.equal(created.status(), 201);
  const sentScope = JSON.parse(created.request().postData());
  assert.equal(sentScope.companyId, f.companyId);
  assert.deepEqual(sentScope.locationIds, [f.locationId]);
  assert.deepEqual(sentScope.period, { from: d.period.from, to: d.period.to });
  assert.equal(sentScope.currency, "USD");
  assert.equal(sentScope.initialFilters.partId, main.knownPartId);
  const helpSent = await helpRequest;
  assert.equal(helpSent.status(), 202);
  await page.getByText(/approval-free flow can proceed without that step/i).waitFor({ timeout: 30000 });
  const helpRun = await office.request.get(`${base}/api/ask/runs/${(await helpSent.json()).run.id}`);
  assert.equal((await helpRun.json()).run.result.type, "answer");
  askOnline = true;
  await page.getByRole("textbox", { name: "Your question", exact: true }).fill("Show received purchase quantity");
  const messageRequest = page.waitForResponse(response => /\/api\/ask\/conversations\/[^/]+\/messages$/.test(response.url()) && response.request().method() === "POST");
  await page.locator(".ask-composer").getByRole("button", { name: "Ask", exact: true }).click();
  const sent = await messageRequest;
  assert.equal(sent.status(), 202);
  const runId = (await sent.json()).run.id;
  await page.getByRole("button", { name: "View report", exact: true }).waitFor({ timeout: 30000 });
  const runResponse = await office.request.get(`${base}/api/ask/runs/${runId}`);
  assert.equal(runResponse.status(), 200);
  const result = (await runResponse.json()).run.result;
  assert.equal(result.type, "report");
  assert.deepEqual(result.plan.locationIds, [f.locationId]);
  assert.equal(result.plan.filters.partId, main.knownPartId);
  assert.deepEqual(result.plan.period, sentScope.period);
  assert.equal(result.plan.currency, "USD");
  assert.equal(result.report.scope.companyId, f.companyId);
  assert.equal(result.report.metrics.find(metric => metric.unit === "ea").value, "2.000");
  await page.getByRole("button", { name: "View report", exact: true }).click();
  await page.locator(".ask-report .ask-metrics").getByText("2.000 ea", { exact: true }).waitFor();
  await checkChartPreviews(page, ".ask-report", "ask");
  for (const format of ["csv", "pdf"]) {
    const exported = await office.request.get(`${base}/api/ask/runs/${runId}/export?format=${format}`);
    assert.equal(exported.status(), 200, await exported.text());
    const bytes = Buffer.from(await exported.body());
    if (format === "csv") { assert.match(bytes.toString("utf8"), /2\.000/); assert.match(bytes.toString("utf8"), /2026-01-01/); }
    else assert.match(bytes.subarray(0, 5).toString("ascii"), /^%PDF-/);
    await page.locator(".ask-report").getByRole("button", { name: "Share report", exact: true }).click();
    const item = page.getByRole("menuitem", { name: `Export ${format.toUpperCase()}`, exact: true });
    assert.equal(await item.isVisible(), true);
    if (format === "csv") assert.equal(await item.getAttribute("href"), `/api/ask/runs/${runId}/export?format=csv`);
    await item.press("Escape");
  }
  await page.screenshot({ path: join(artifacts, "ask.png"), fullPage: false });
  const activeChat = page.locator('.ask-chat-row:has([aria-current])');
  await activeChat.getByRole('button', { name: 'Pin chat', exact: true }).click();
  await activeChat.getByRole('button', { name: 'Unpin chat', exact: true }).waitFor();
  assert.ok(await page.locator('.ask-report').isVisible());
  const shareOwner = await office.newPage();
  await shareOwner.goto(page.url());
  const savedChat = shareOwner.locator('.ask-chat-row').filter({hasText:/How do approvals work for estimates/i});
  await savedChat.getByRole('button', { name: 'Unpin chat', exact: true }).click();
  await savedChat.getByRole('button', { name: 'Pin chat', exact: true }).waitFor();
  await shareOwner.getByRole("navigation", { name: "Conversation history" }).getByRole("button", { name: /How do approvals work for estimates/i }).click();
  await shareOwner.getByRole("button", {name:"View report",exact:true}).first().click();
  // Two real sessions share one live report on desktop and phone. SMTP is
  // deliberately bypassed by choosing Grant access only for these QA accounts.
  const inventoryBeforeShare = await digest(f.companyId);
  await shareOwner.getByRole("button", { name: "Share report", exact: true }).click();
  await shareOwner.getByRole("menuitem", { name: "Email", exact: true }).click();
  const shareDialog = shareOwner.getByRole("dialog", { name: "Share report", exact: true });
  const teammateEmail = `${users.admin.username}@example.test`;
  await shareDialog.getByLabel("Teammate email").fill(teammateEmail);
  await shareDialog.getByRole("button", { name: "Grant access only" }).click();
  await shareDialog.getByText(/Access granted/).waitFor();
  await shareOwner.screenshot({ path: join(artifacts, "shared-report-access-desktop.png") });
  const shareLink = await shareDialog.getByLabel("Report link").inputValue();
  assert.equal(new URL(shareLink).origin, base);
  const sharedId = new URL(shareLink).searchParams.get("reportShared");
  const sharedPath = `/api/ask/shared-reports/${sharedId}`;
  const sharedPhone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const adminPage = await login(sharedPhone, users.admin, shareLink);
  await adminPage.locator(".ask-report .ask-metrics").getByText("2.000 ea", {exact:true}).waitFor();
  assert.equal(await adminPage.getByRole("textbox", { name: "Ask to edit this report" }).count(), 0);
  assert.equal((await post(admin, sharedPath + "/preview", { question: "Group by day", version: 1 })).status(), 403);
  assert.ok(await adminPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));

  await shareDialog.getByRole("button", { name: /Access for/ }).click();
  const updatedAccess = shareOwner.waitForResponse(response => response.url().endsWith(sharedPath + "/access") && response.request().method()==="POST");
  await shareOwner.getByRole("option", { name: "Can edit", exact: true }).click();
  assert.equal((await updatedAccess).status(), 200);
  await adminPage.reload();
  const editor = adminPage.getByRole("textbox", { name: "Ask to edit this report" });
  await editor.fill("Group this report by day");
  await adminPage.getByRole("button", { name: "Preview changes", exact: true }).click();
  const proposal = adminPage.getByRole("dialog", { name: "Preview changes", exact: true });
  await proposal.locator(".ask-report").waitFor();
  await adminPage.screenshot({ path: join(artifacts, "shared-report-preview-phone.png") });
  const applyResult = adminPage.waitForResponse(response => response.url().endsWith(sharedPath+"/apply"));
  await proposal.getByRole("button", { name: "Apply changes" }).click();
  assert.equal((await applyResult).status(), 200);
  const sharedOwnerResult = await office.request.get(base+sharedPath);
  assert.equal(sharedOwnerResult.status(), 200);
  const sharedOwnerView = await sharedOwnerResult.json();
  assert.equal(sharedOwnerView.shared.version, 2);
  assert.ok(sharedOwnerView.report.tables[0].rows[0].day, "The editor’s grouping is visible to the owner");
  const sharedDesktopContext = await browser.newContext({ storageState: await sharedPhone.storageState(), viewport: { width: 1440, height: 900 } });
  const sharedDesktop = await sharedDesktopContext.newPage();
  await sharedDesktop.goto(shareLink);
  for (const viewerPage of [sharedDesktop, adminPage]) {
    await viewerPage.getByRole("button", { name: "Share report", exact: true }).click();
    const downloaded = viewerPage.waitForEvent("download");
    downloaded.catch(() => {});
    const [response] = await Promise.all([
      viewerPage.waitForResponse(reply => reply.url().includes(`${sharedPath}/export?format=xlsx`)),
      viewerPage.getByRole("menuitem", { name: "Export Excel", exact: true }).click(),
    ]);
    assert.equal(response.status(), 200);
    const file = await downloaded;
    assert.equal(file.suggestedFilename(), "shared-report.xlsx");
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(await file.path());
    assert.ok(workbook.getWorksheet("Summary").getSheetValues().some(row => row[1] === "Version" && row[2] === 2));
    assert.ok(workbook.getWorksheet("Details").getSheetValues().some(row => row.includes("2026-10-15") && row.includes(2)));
  }
  await sharedDesktopContext.close();
  for (const format of ["CSV", "PDF"]) {
    await adminPage.getByRole("button", { name: "Share report", exact: true }).click();
    const download = adminPage.waitForEvent("download", {timeout: 45000});
    await adminPage.getByRole("menuitem", { name: `Export ${format}`, exact: true }).click();
    const file = await download;
    const bytes = await readFile(await file.path());
    if (format === "PDF") assert.match(bytes.subarray(0, 5).toString(), /^%PDF-/);
    else assert.match(bytes.toString(), /2\.000/);
  }
  await adminPage.getByRole("button", { name: "Version history", exact: true }).click();
  await adminPage.getByRole("dialog", { name: "Version history", exact: true }).getByText("Current", {exact:true}).waitFor();
  await adminPage.keyboard.press("Escape");

  await shareDialog.getByRole("button", { name: `Remove access for ${teammateEmail}` }).click();
  await shareDialog.getByRole("button", { name: `Remove access for ${teammateEmail}` }).waitFor({state:"hidden"});
  const deniedShared = await sharedPhone.request.get(base+sharedPath);
  assert.equal(deniedShared.status(), 404);
  assert.equal(await digest(f.companyId), inventoryBeforeShare, "Sharing and applying report edits preserve inventory");
  await shareOwner.keyboard.press("Escape");
  console.log("PASS shared report desktop/mobile sign-in, view/edit, Ask apply, CSV/PDF and revocation; inventory digest matches");
  await shareOwner.close();

  askOnline = false;
  await page.getByRole("textbox", { name: "Your question", exact: true }).fill("Show purchases");
  await page.locator(".ask-composer").getByRole("button", { name: "Ask", exact: true }).click();
  await page.getByRole("button", {name:"Spend by date", exact:true}).click();
  const failed = page.getByRole("status").filter({ hasText: "Ask could not complete this request" });
  await failed.waitFor({ timeout: 30000 });
  const manualDuringOutage = await post(office, "/api/office/reports/run", d);
  assert.equal(manualDuringOutage.status(), 200, await manualDuringOutage.text());
  const outageReport = await manualDuringOutage.json();
  assert.deepEqual(outageReport.definition, d);
  assert.equal(outageReport.export.rowCount, 104);
  assert.equal(outageReport.rows.length, 100);
  assert.ok(outageReport.rows.some(row => row.part.partNumber === "USD2-005"));
  askOnline = true;
  await failed.getByRole("button", { name: "Retry", exact: true }).click();
  await failed.waitFor({ state: "hidden", timeout: 30000 });
  await page.waitForFunction(() => [...document.querySelectorAll(".ask-message button")].filter(button => button.textContent.trim() === "View report").length === 2, null, { timeout: 30000 });
  await page.getByRole("button", { name: "View report", exact: true }).last().click();
  const facts = page.locator(".ask-report .report-highlights");
  await facts.getByText(/Largest PO/).first().waitFor({timeout:5000});
  for (const width of [1440, 390]) {
    await page.setViewportSize({width, height:850});
    await page.screenshot({path:join(artifacts, `purchase-${width}.png`), animations:"disabled"});
    const fit = await facts.evaluate(node => ({
      bottom: node.getBoundingClientRect().bottom,
      limit: Math.min(innerHeight, node.closest(".ask-report-pane").getBoundingClientRect().bottom),
    }));
    assert.ok(fit.bottom <= fit.limit + 1, JSON.stringify(fit));
  }
  await page.setViewportSize({width:1440,height:900});
  await page.getByRole("button", { name: "New chat", exact: true }).click();
  await page.locator(".ask-history-rail").getByRole("navigation", { name: "Conversation history" }).waitFor();
  assert.equal(await page.getByRole("button", { name: "History", exact: true }).count(), 0, "Desktop history stays visible without a drawer button.");
  await page.getByRole("navigation", { name: "Conversation history" }).getByRole("button", { name: /How do approvals work for estimates/i }).click();
  await page.getByText(/approval-free flow can proceed without that step/i).waitFor();
  assert.equal(await page.getByRole("button", { name: "View report", exact: true }).count(), 2);
  await page.getByRole("tab", { name: "Reports", exact: true }).first().click();
  await page.getByRole("button", { name: "Clear part filter: USD-005", exact: true }).click();
  await page.getByRole("heading", { name: "Received purchases", exact: true }).first().waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  const toolbar = await page.locator(".reports-toolbar").boundingBox();
  assert.ok(toolbar.height <= 120, `Phone toolbar is ${toolbar.height}px`);
  assert.ok((await page.locator(".reports-summary-grid").boundingBox()).y < 650);
  const geo = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    width: innerWidth,
  }));
  assert.ok(geo.scroll <= geo.width + 1);
  await page.getByRole("button", { name: "Filters", exact: true }).focus();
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
  // Stock uses the shared Reports scope and preserves its operational evidence.
  await page.goto(`${base}/?view=inventory&adminView=inventory&inventorySection=reports&reportView=stock&reportLocation=${f.locationId}&reportFrom=${stockUsage.period.from}&reportTo=${stockUsage.period.to}`);
  await page.getByRole("heading", { name: "Stock and usage", exact: true }).waitFor();
  await page.getByRole("heading", { name: "Most used parts", exact: true }).waitFor();
  const usageChart = page.locator(".reports-chart").filter({ has: page.getByRole("heading", { name: "Most used parts", exact: true }) });
  assert.equal(await usageChart.getByText(`${stockUsage.expected.topUsedWorkorderCount} jobs`, { exact: true }).count(), 1);
  await page.getByRole("button", { name: "Export loaded report window", exact: true }).waitFor({ state: "visible" });
  await page.getByRole("button", { name: "Export loaded report window", exact: true }).click({ trial: true });
  assert.equal(await page.getByText("Location", { exact: true }).count(), 0, "Shared report filter owns the shop selector");
  assert.equal(await page.locator(".inventory-reports").count(), 1);
  assert.equal(await page.locator('.inventory-reports [data-label="Used (30 days)"]').count(), 0, "Scoped mobile cells use the selected-period label");
  assert.equal(await page.locator(".inventory-reports details[open]").count(), 0, "Supporting stock evidence starts collapsed");
  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `Stock report fits ${viewport.width}px`);
    if (viewport.width === 390) {
      const refresh = await page.getByRole("button", { name: "Refresh", exact: true }).boundingBox();
      const download = await page.getByRole("button", { name: "Export loaded report window", exact: true }).boundingBox();
      assert.ok(Math.abs(refresh.y - download.y) < 2, "Stock phone actions share one row with the full app styles");
    }
    await page.screenshot({ path: join(artifacts, `stock-${viewport.width}.png`), fullPage: false });
  }
  await usageChart.getByRole("button").filter({ hasText: stockUsage.partNumbers.topUsedId }).click();
  await usageChart.getByRole("button", {name: "View workorders"}).click();
  const usageEvidence = page.getByRole("grid", { name: "Recorded usage workorders", exact: true });
  await usageEvidence.getByRole("link", { name: evidence.items[0].workorderSerial, exact: true }).waitFor();
  assert.equal(await usageEvidence.getByRole("row").count(), 26, "Contributing usage is paginated rather than silently truncated");
  await page.locator(".stock-usage-evidence").getByRole("button", { name: "Next", exact: true }).click();
  await usageEvidence.getByRole("link", { name: secondEvidence.items[0].workorderSerial, exact: true }).waitFor();
  assert.equal(await usageEvidence.getByRole("row").count(), secondEvidence.items.length + 1);
  await page.getByRole("button", { name: "Close details", exact: true }).click();
  const usageTrend = page.locator(".reports-chart").filter({ has: page.getByRole("heading", { name: "Usage over time", exact: true }) });
  await usageTrend.getByText("View exact values", { exact: true }).click();
  const [trendEvidenceResponse] = await Promise.all([
    page.waitForResponse(response => response.url().includes("/api/office/inventory/reports?") && new URL(response.url()).searchParams.get("evidenceFrom") === "2026-11-10"),
    usageTrend.getByRole("button", { name: "2026-11-10", exact: true }).click(),
  ]);
  const trendEvidence = (await trendEvidenceResponse.json()).evidence;
  assert.ok(trendEvidence.items.length > 0);
  await usageEvidence.getByRole("link", { name: trendEvidence.items[0].workorderSerial, exact: true }).waitFor();
  const usedDates = await usageEvidence.locator('[data-label="Used"]').allTextContents();
  assert.equal(usedDates.length, trendEvidence.items.length);
  assert.ok(usedDates.every(text => text.includes("Nov 10, 2026")), "Trend points show contributing usage in the selected local day");
  await page.getByRole("button", { name: "Close details", exact: true }).click();
  await usageTrend.getByText("View exact values", { exact: true }).click();
  await page.locator(".reports-view .dropdown-select button").click();
  await page.getByRole("option", { name: "Highest parts cost", exact: true }).click();
  await page.getByRole("heading", { name: "Highest parts cost", exact: true }).waitFor();
  const costChart = page.locator(".reports-chart").filter({ has: page.getByRole("heading", { name: "Highest parts cost", exact: true }) });
  assert.ok((await costChart.innerText()).includes("1,000"), "Cost view uses the recorded inventory cost");
  await page.reload();
  await page.getByRole("heading", { name: "Highest parts cost", exact: true }).waitFor();
  assert.equal(new URL(page.url()).searchParams.get("reportView"), "stock-cost");
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await page.screenshot({ path: join(artifacts, `stock-cost-${width}.png`), fullPage: false });
  }
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  await page.getByRole("dialog", { name: "Filters", exact: true }).getByRole("button", { name: /^USD\b/ }).click();
  const cadChartResponse = page.waitForResponse(response => response.url().includes("/api/office/inventory/reports?") && new URL(response.url()).searchParams.get("section") === "usage" && new URL(response.url()).searchParams.get("currency") === "CAD");
  await page.getByRole("option", { name: "CAD", exact: true }).click();
  assert.equal((await cadChartResponse).status(), 200);
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await costChart.getByText("CAD", { exact: true }).waitFor();
  await page.reload();
  await costChart.getByText("CAD", { exact: true }).waitFor();
  assert.equal(new URL(page.url()).searchParams.get("reportCurrency"), "CAD");
  const stockDownload = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export loaded report window", exact: true }).click();
  const stockFile = await stockDownload;
  assert.equal(stockFile.suggestedFilename(), "inventory-report-loaded-window.csv");
  assert.equal(await stockFile.failure(), null);
  const stockCsv = await readFile(await stockFile.path(), "utf8");
  assert.match(stockCsv, /Stock \(loaded window\)/);
  assert.match(stockCsv, /USD-005/);
  await page.locator(".inventory-reports > details > summary").filter({ hasText: /^Reconciliation/ }).focus();
  await page.keyboard.press("Enter");
  await page.getByRole("grid", { name: "Reconciliation status", exact: true }).waitFor();
  const stockRefresh = page.waitForResponse(response => response.url().includes("/api/office/inventory/reports?") && !new URL(response.url()).searchParams.has("section"));
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  assert.equal((await stockRefresh).status(), 200);
  assert.equal(await digest(f.companyId), beforeUi, "Report filters, stock disclosures, refresh and downloads do not change inventory");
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
        usagePeriod: stockUsage.period,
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
