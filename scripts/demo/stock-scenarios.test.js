import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

const databaseUrl = process.env.DEMO_STOCK_TEST_DATABASE_URL;

function requireDisposableDatabase() {
  const url = new URL(databaseUrl);
  assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(url.hostname));
  assert.match(url.pathname, /^\/demo_ledger_[a-z0-9_]+$/u);
  assert.equal(url.search, "");
  assert.equal(process.env.RAILWAY_ENVIRONMENT_NAME, undefined);
  process.env.DATABASE_URL = databaseUrl;
  process.env.INVENTORY_QR_SIGNING_KEY = "ab".repeat(32);
}

test("demo purchases and stock changes reconcile and recover after discarded checkpoints", { skip: !databaseUrl }, async () => {
  requireDisposableDatabase();
  const { migrate } = await import("../../src/server/db/migrate.js");
  const { closePool, getPool } = await import("../../src/server/db/pool.js");
  const { permissionsForRole } = await import("../../src/server/auth/permissions.js");
  const { reserveAggregateWorkorderUsage, markAggregateUsagesPending, consumeAggregateUsagesForApproval }
    = await import("../../src/server/db/repositories/inventory-aggregate-workorder-usage.repo.js");
  const { appendLaborRateVersion } = await import("../../src/server/db/repositories/workorder-labor-pricing.repo.js");
  const { getInventoryReports } = await import("../../src/server/modules/inventory/inventory-reports.service.js");
  const { runReport } = await import("../../src/server/modules/reports/reports.service.js");
  const { seedDemoPurchases, seedDemoStockFollowups } = await import("./stock-scenarios.js");

  try {
    await migrate();
    const pool = getPool();
    const digest = (key) => createHash("sha256").update(`demo-ledger-test:${key}`).digest("hex");
    const id = (key) => {
      const hash = digest(key);
      return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
    };
    const companyId = id("company");
    const existingCompanyId = id("existing-company");
    const admin = id("admin");
    const manager = id("manager");
    const mechanic = id("mechanic");
    const localLaborProductId = id("labor");
    const locations = {
      chino: { id: id("chino"), positionId: id("chino-position") },
      pomona: { id: id("pomona"), positionId: id("pomona-position") },
    };
    const assets = {
      truck1: { id: id("truck1"), unitNo: "DEMO-T1" },
      truck2: { id: id("truck2"), unitNo: "DEMO-T2" },
      truck3: { id: id("truck3"), unitNo: "DEMO-T3" },
    };
    const parts = {};
    const checkpoints = new Map();
    const f = {
      pool, companyId, locations, parts, assets, localLaborProductId, actorIds: { admin, manager, mechanic }, id,
      key: (name) => `demo-ledger-test:${name}`,
      context: (key) => {
        const role = key === "manager" ? "office" : key;
        return {
          actor: { id: f.actorIds[key], role },
          companyIds: new Set([companyId]),
          companyRoles: new Map([[companyId, role]]),
          locationIds: new Set(Object.values(locations).map((location) => location.id)),
          permissions: permissionsForRole(role),
        };
      },
      async step(name, callback) {
        if (!checkpoints.has(name)) checkpoints.set(name, await callback());
        return checkpoints.get(name);
      },
    };
    await pool.query("insert into companies(id,slug,name) values ($1,'demo-ledger-test','DEMO Ledger Test'),($2,'unrelated-ledger-test','Unrelated Ledger Test')", [companyId, existingCompanyId]);
    await pool.query("insert into user_profiles(id,display_name) values ($1,'DEMO Ledger Admin'),($2,'DEMO Ledger Manager'),($3,'DEMO Ledger Mechanic')", [admin, manager, mechanic]);
    await pool.query("insert into user_company_memberships(user_id,company_id,role) values ($1,$2,'admin'),($3,$2,'office'),($4,$2,'mechanic')", [admin, companyId, manager, mechanic]);
    for (const [key, location] of Object.entries(locations)) {
      await pool.query("insert into locations(id,company_id,name) values ($1,$2,$3)", [location.id, companyId, `DEMO ${key}`]);
      await pool.query(
        `insert into inventory_positions(id,company_id,location_id,code,name,kind,usage,can_store,is_pickable,created_by)
         values ($1,$2,$3,'MAIN','DEMO test bin','bin','storage',true,true,$4)`,
        [location.positionId, companyId, location.id, admin],
      );
    }
    await pool.query(
      "insert into user_location_memberships(user_id,company_id,location_id) values ($1,$2,$3),($4,$2,$3)",
      [manager, companyId, locations.chino.id, mechanic],
    );
    for (const asset of Object.values(assets)) {
      await pool.query(
        "insert into assets(id,company_id,location_id,provider,name,unit_no) values ($1,$2,$3,'manual',$4,$4)",
        [asset.id, companyId, locations.chino.id, asset.unitNo],
      );
    }
    await pool.query(
      "insert into local_labor_products(id,company_id,name,normalized_name,code,normalized_code) values ($1,$2,'DEMO Labor','demo labor','DEMO-LAB','demo-lab')",
      [localLaborProductId, companyId],
    );
    const labor = await appendLaborRateVersion({
      companyId, productId: localLaborProductId, priceKind: "selling_price", expectedVersion: 0,
      amount: "135", currency: "USD", reason: "DEMO labor test", actorId: admin, idempotencyKey: f.key("labor-test"),
      requestHash: digest("labor-test"),
    });
    assert.equal(labor.kind, "saved");
    for (const [key, trackingMode, uomCode] of [
      ["fuelFilter", "quantity", "ea"], ["oilFilter", "quantity", "ea"], ["airFilter", "quantity", "ea"],
      ["oil", "measured_bulk", "gal"], ["tire", "serialized", "ea"], ["brake", "quantity", "ea"],
    ]) {
      const partNumber = `DEMO-${key}`;
      parts[key] = { id: id(key), partNumber, trackingMode, uomCode };
      await pool.query(
        `insert into parts_catalog(id,company_id,normalized_part_number,part_number,description,tracking_mode,uom_code)
         values ($1,$2,$3,$4,$4,$5,$6)`,
        [parts[key].id, companyId, partNumber.toUpperCase().replace("-", ""), partNumber, trackingMode, uomCode],
      );
    }
    await pool.query(
      "insert into parts_catalog(id,company_id,normalized_part_number,part_number,description) values ($1,$2,'EXISTING','EXISTING','Unrelated sentinel')",
      [id("unrelated-part"), existingCompanyId],
    );
    const unrelated = async () => (await pool.query("select row_to_json(part) as row from parts_catalog part where company_id=$1", [existingCompanyId])).rows;

    const unrelatedBefore = await unrelated();
    const initial = await seedDemoPurchases(f);
    checkpoints.clear();
    assert.deepEqual(await seedDemoPurchases(f), initial);
    const report = (await pool.query(
      `select count(*)::int as lines,count(distinct delivery.id)::int as deliveries,
              sum(lines.usable_quantity*receipt.unit_cost)::int as total
         from inventory_purchase_deliveries delivery
         join inventory_purchase_delivery_lines lines on lines.company_id=delivery.company_id and lines.delivery_id=delivery.id
         join inventory_receipt_lines receipt on receipt.company_id=lines.company_id and receipt.id=lines.receipt_line_id
        where delivery.company_id=$1 and delivery.status='posted'`,
      [companyId],
    )).rows[0];
    assert.deepEqual(report, { lines: 9, deliveries: 3, total: 2174 });
    const date = new Date().toISOString().slice(0, 10);
    const definition = {
      version: 1,
      kind: "received_purchase_lines",
      companyId,
      locationIds: [locations.chino.id],
      period: { from: date, to: date, dateBasis: "received_at" },
      timezone: "UTC",
      filters: {},
    };
    const purchases = await runReport(definition, f.context("admin"));
    assert.equal(purchases.rows.length, 9);
    assert.deepEqual(purchases.summaries.map(({ currency, value }) => ({ currency, value })), [
      { currency: "USD", value: "2174.00" },
    ]);
    await assert.rejects(runReport({ ...definition, companyId: existingCompanyId }, f.context("admin")), { statusCode: 404 });
    const orders = (await pool.query(
      "select id,status from inventory_purchase_orders where company_id=$1 order by id", [companyId],
    )).rows;
    assert.equal(orders.length, 3);
    assert.deepEqual(
      Object.fromEntries(orders.map(({ id: orderId, status }) => [orderId, status])),
      { [initial.orderIds[0]]: "received", [initial.orderIds[1]]: "received", [initial.openOrderId]: "ordered" },
    );

    const { readAvailableSerializedUnitsForCreate } = await import("../../src/server/modules/inventory/inventory-unit-workorder.service.js");
    const workorderId = id("existing-demo-service");
    await pool.query(
      `insert into operational_workorders(id,company_id,serial,location_id,created_by_user_id,asset_id,concern,status)
       values ($1,$2,'DEMO-TEST-SERVICE',$3,$4,$5,'DEMO test prior service','in_progress')`,
      [workorderId, companyId, locations.chino.id, admin, assets.truck1.id],
    );
    const purchaseProvider = (await pool.query(
      `select receipt.provider from inventory_serialized_units unit
        join inventory_receipts receipt on receipt.company_id=unit.company_id and receipt.id=unit.receipt_id
       where unit.company_id=$1 and unit.id=$2`, [companyId, initial.tires[0].id],
    )).rows[0];
    assert.equal(purchaseProvider.provider, "local_direct");
    const availablePoTires = await readAvailableSerializedUnitsForCreate({
      locationId: locations.chino.id, catalogPartId: parts.tire.id,
    }, f.context("admin"));
    assert.deepEqual(availablePoTires.units.map(unit => unit.id).sort(), initial.tires.map(unit => unit.id).sort(),
      "Accepted PO tires remain selectable without changing their receipt provider or stock");
    const used = await reserveAggregateWorkorderUsage({
      companyIds: [companyId], locationIds: [locations.chino.id], isAdmin: true,
      actorId: admin, workorderId, catalogPartId: parts.fuelFilter.id,
      sourcePositionId: locations.chino.positionId, quantity: 12, uomCode: "ea",
      repairOrder: "DEMO test aggregate installation",
      idempotencyKey: f.key("test-simulated-service"), requestHash: digest("test-simulated-service"),
    });
    assert.equal(used.kind, "reserved");
    const client = await pool.connect();
    try {
      await client.query("begin");
      await markAggregateUsagesPending(client, { companyId, workorderId, actorId: admin, includeQuantity: true });
      await consumeAggregateUsagesForApproval(client, { companyId, workorderId, actorId: admin });
      await client.query("commit");
    } catch (error) {
      await client.query("rollback");
      throw error;
    } finally {
      client.release();
    }
    const followups = await seedDemoStockFollowups(f);
    checkpoints.clear();
    assert.deepEqual(await seedDemoStockFollowups(f), followups);
    const balances = (await pool.query(
      "select location_id, quantity_on_hand::int as quantity from inventory_items where company_id=$1 and catalog_part_id=$2",
      [companyId, parts.fuelFilter.id],
    )).rows;
    assert.deepEqual(
      Object.fromEntries(balances.map((row) => [row.location_id, row.quantity])),
      { [locations.chino.id]: 3, [locations.pomona.id]: 2 },
    );
    const remaining = (await pool.query(
      `select sum(quantity_on_hand)::int quantity,min(unit_cost)::int cost,max(unit_cost)::int max_cost
         from inventory_aggregate_cost_layers where company_id=$1 and location_id=$2 and catalog_part_id=$3 and quantity_on_hand>0`,
      [companyId, locations.pomona.id, parts.fuelFilter.id],
    )).rows[0];
    assert.deepEqual(remaining, { quantity: 2, cost: 22, max_cost: 22 });
    const tireEvidence = (await pool.query(
      `select unit.status, unit.custody_asset_id,
              (select count(*)::int from inventory_stock_movements movement
                where movement.company_id=unit.company_id and movement.unit_id=unit.id and movement.movement_type='issue') as issues,
              (select count(*)::int from inventory_stock_movements movement
                where movement.company_id=unit.company_id and movement.unit_id=unit.id and movement.movement_type='return') as returns
         from inventory_serialized_units unit where unit.company_id=$1 and unit.id=$2`,
      [companyId, followups.tire.unitId],
    )).rows[0];
    assert.deepEqual(tireEvidence, { status: "installed", custody_asset_id: assets.truck3.id, issues: 2, returns: 1 });
    const usage = await getInventoryReports(new URLSearchParams({
      locationId: locations.chino.id, section: "usage", from: date, to: date, timezone: "UTC", currency: "USD",
    }), f.context("admin"));
    const fuelCost = usage.highestPartsCost.find((row) => row.catalogPartId === parts.fuelFilter.id);
    assert.equal(Number(fuelCost.knownCostTotal), 224);
    assert.equal(usage.coverage.unknownCostUsageCount, 2);
    const tireBalance = (await pool.query(
      "select quantity_on_hand::int as quantity from inventory_items where company_id=$1 and location_id=$2 and catalog_part_id=$3",
      [companyId, locations.chino.id, parts.tire.id],
    )).rows[0];
    assert.equal(tireBalance.quantity, 3);
    assert.deepEqual(await unrelated(), unrelatedBefore);
  } finally {
    await closePool();
  }
});
