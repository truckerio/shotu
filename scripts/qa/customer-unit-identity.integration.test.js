import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { closePool, query } from "../../src/server/db/pool.js";
import { createOperationalWorkorder } from "../../src/server/db/repositories/operational-workorders.repo.js";

const enabled = process.env.RUN_INSPECTION_MAINTENANCE_INTEGRATION === "1";
if (enabled) {
  const database = new URL(process.env.DATABASE_URL || "");
  assert.match(database.pathname, /^\/inspection_maintenance_test_[a-f0-9]{32}$/, "Use the existing disposable customer-repair database only.");
}
after(async () => { if (enabled) await closePool(); });

async function fixture() {
  const suffix = randomUUID().replaceAll("-", "");
  const actorId = randomUUID(); const companyId = randomUUID(); const locationId = randomUUID();
  await query("insert into user_profiles(id,display_name) values($1,'Customer unit integration')", [actorId]);
  await query("insert into companies(id,slug,name) values($1,$2,'Customer unit integration')", [companyId, `customer-unit-${suffix}`]);
  await query("insert into locations(id,company_id,name) values($1,$2,'Customer unit shop')", [locationId, companyId]);
  return { actorId, companyId, locationId };
}

function input(f, customer, unitNo, extras = {}) {
  return { companyId: f.companyId, locationId: f.locationId, createdByUserId: f.actorId,
    concern: "Customer unit identity test", formData: { customerCompanyName: customer, unitNo, unitType: "Truck", parts: [], ...extras } };
}

test("native creates atomically resolve customer units and reject contradictory strong identity", { skip: !enabled }, async () => {
  const f = await fixture();
  const first = await createOperationalWorkorder(input(f, "Acme Hauling", "G2026", { vinNo: "VIN-ACME-1", licenseNo: "PLATE-ACME-1", model: "Cascadia" }));
  await query("update operational_workorders set status='closed' where id=$1", [first.id]);
  const editedUnit = await createOperationalWorkorder(input(f, "Acme Hauling", "G-2026", { vinNo: "VIN-ACME-1" }));
  await query("update operational_workorders set status='closed' where id=$1", [editedUnit.id]);
  const replay = await createOperationalWorkorder(input(f, "Acme Hauling", "g 2026", { vinNo: "VIN-ACME-1" }));
  await query("update operational_workorders set status='closed' where id=$1", [replay.id]);
  const other = await createOperationalWorkorder(input(f, "Beta Hauling", "G2026", { vinNo: "VIN-BETA-1" }));
  const rows = (await query("select id,asset_id,form_data from operational_workorders where id=any($1::uuid[]) order by created_at,id", [[first.id, editedUnit.id, replay.id, other.id]])).rows;
  assert.equal(rows[0].asset_id, rows[1].asset_id, "strong VIN safely reuses the canonical customer unit with a normalized unit number");
  assert.equal(rows[0].asset_id, rows[2].asset_id, "same customer/type/unit reuses its canonical asset");
  assert.notEqual(rows[0].asset_id, rows[3].asset_id, "same unit number across customers stays separate");
  assert.ok(rows.every((row) => row.form_data.customerAccountId), "issued workorders snapshot the resolved customer");
  const assets = (await query("select customer_account_id,unit_no,model from assets where company_id=$1 order by unit_no,id", [f.companyId])).rows;
  assert.equal(assets.length, 2);
  assert.equal(assets.find((asset) => asset.customer_account_id === rows[0].form_data.customerAccountId).model, "Cascadia", "new canonical assets retain the supplied model");
  const otherLocationId = randomUUID();
  await query("insert into locations(id,company_id,name) values($1,$2,'Other customer-unit shop')", [otherLocationId, f.companyId]);
  const selectedAtOtherShop = await createOperationalWorkorder({ ...input(f, "Different bill-to allowed", "G2026", { vinNo: "VIN-ACME-1" }), locationId: otherLocationId, assetId: rows[0].asset_id });
  assert.equal((await query("select asset_id from operational_workorders where id=$1", [selectedAtOtherShop.id])).rows[0].asset_id, rows[0].asset_id);
  await query("update operational_workorders set status='closed' where id=$1", [selectedAtOtherShop.id]);
  await assert.rejects(createOperationalWorkorder({ ...input(f, "Acme Hauling", "G2026", { unitType: "Trailer", vinNo: "VIN-ACME-1" }), assetId: rows[0].asset_id }), (error) => error.code === "CUSTOMER_UNIT_IDENTITY_CONFLICT");
  await assert.rejects(createOperationalWorkorder({ ...input(f, "Acme Hauling", "G2026", { vinNo: "VIN-WRONG" }), assetId: rows[0].asset_id }), (error) => error.code === "CUSTOMER_UNIT_IDENTITY_CONFLICT");
  await assert.rejects(createOperationalWorkorder({ ...input(f, "Acme Hauling", "G2026", { licenseNo: "PLATE-WRONG" }), assetId: rows[0].asset_id }), (error) => error.code === "CUSTOMER_UNIT_IDENTITY_CONFLICT");
  const foreignCompanyId = randomUUID(); const foreignAssetId = randomUUID();
  await query("insert into companies(id,slug,name) values($1,$2,'Foreign asset company')", [foreignCompanyId, `foreign-${randomUUID().replaceAll('-', '')}`]);
  await query("insert into assets(id,company_id,provider,name,unit_no) values($1,$2,'manual','Foreign asset','FOREIGN-1')", [foreignAssetId, foreignCompanyId]);
  await assert.rejects(createOperationalWorkorder({ ...input(f, "Acme Hauling", "G2026"), assetId: foreignAssetId }), (error) => error.code === "CUSTOMER_UNIT_SELECTION_INVALID");
  await assert.rejects(createOperationalWorkorder(input(f, "Acme Hauling", "G2026", { vinNo: "VIN-WRONG" })), (error) => error.code === "CUSTOMER_UNIT_IDENTITY_CONFLICT");
  await assert.rejects(createOperationalWorkorder(input(f, "Acme Hauling", "G2026", { unitType: "Trailer", vinNo: "VIN-ACME-1" })), (error) => error.code === "CUSTOMER_UNIT_IDENTITY_CONFLICT");
  await assert.rejects(createOperationalWorkorder(input(f, "Gamma Hauling", "G2027", { vinNo: "VIN-ACME-1" })), (error) => error.code === "CUSTOMER_UNIT_IDENTITY_CONFLICT");
  assert.equal((await query("select count(*)::int count from customer_directory_customers where company_id=$1", [f.companyId])).rows[0].count, 3, "failed matches roll back newly typed customers");
  assert.equal((await query("select count(*)::int count from assets where company_id=$1", [f.companyId])).rows[0].count, 2, "failed matches leave no orphan assets");
});

test("automatic strong matches reject contradictory unit number, VIN, and plate without writes", { skip: !enabled }, async () => {
  const f = await fixture();
  const first = await createOperationalWorkorder(input(f, "Conflict Carrier", "101", { vinNo: "VIN-101", licenseNo: "PLATE-101" }));
  await query("update operational_workorders set status='closed' where id=$1", [first.id]);
  const before = (await query("select asset_id from operational_workorders where id=$1", [first.id])).rows[0].asset_id;
  for (const details of [
    { unitNo: "102", vinNo: "VIN-101", licenseNo: "PLATE-101" },
    { unitNo: "102", vinNo: "VIN-101", licenseNo: "PLATE-WRONG" },
    { unitNo: "102", vinNo: "VIN-WRONG", licenseNo: "PLATE-101" },
  ]) {
    await assert.rejects(createOperationalWorkorder(input(f, "Conflict Carrier", details.unitNo, details)),
      error => error.code === "CUSTOMER_UNIT_IDENTITY_CONFLICT" && error.statusCode === 409);
  }
  const assets = (await query("select id,unit_no,vin,license_plate from assets where company_id=$1", [f.companyId])).rows;
  assert.deepEqual(assets, [{ id: before, unit_no: "101", vin: "VIN-101", license_plate: "PLATE-101" }]);
  assert.equal((await query("select count(*)::int n from operational_workorders where company_id=$1", [f.companyId])).rows[0].n, 1);
});

test("incomplete unit intake remains a simple workorder without an invented asset", { skip: !enabled }, async () => {
  const f = await fixture();
  const created = await createOperationalWorkorder(input(f, "No Type Carrier", "UNTYPED-1", { unitType: "" }));
  const row = (await query("select asset_id,form_data from operational_workorders where id=$1", [created.id])).rows[0];
  assert.equal(row.asset_id, null); assert.ok(row.form_data.customerAccountId);
  assert.equal((await query("select count(*)::int count from assets where company_id=$1", [f.companyId])).rows[0].count, 0);
});

test("a closed native customer association reuses its legacy unlinked asset", { skip: !enabled }, async () => {
  const f = await fixture();
  const prior = await createOperationalWorkorder(input(f, "Legacy Carrier", "LEGACY-1", { unitType: "" }));
  const customerId = (await query("select form_data->>'customerAccountId' customer_id from operational_workorders where id=$1", [prior.id])).rows[0].customer_id;
  const assetId = randomUUID();
  await query("insert into assets(id,company_id,location_id,provider,unit_type,name,unit_no,vin) values($1,$2,$3,'manual','Truck','Legacy truck','LEGACY-1','LEGACY-VIN-1')", [assetId, f.companyId, f.locationId]);
  await query("update operational_workorders set asset_id=$2,status='closed' where id=$1", [prior.id, assetId]);
  const created = await createOperationalWorkorder(input(f, "Legacy Carrier", "LEGACY-1", { vinNo: "LEGACY-VIN-1" }));
  assert.equal((await query("select asset_id from operational_workorders where id=$1", [created.id])).rows[0].asset_id, assetId);
  assert.equal((await query("select count(*)::int n from assets where company_id=$1 and unit_no='LEGACY-1'", [f.companyId])).rows[0].n, 1);
  await query("update operational_workorders set status='closed' where id=$1", [created.id]);
  const withoutVin = await createOperationalWorkorder(input(f, "Legacy Carrier", "LEGACY-1"));
  assert.equal((await query("select asset_id from operational_workorders where id=$1", [withoutVin.id])).rows[0].asset_id, assetId, "Confirmed legacy customer/unit matching also works without asking for the VIN again");
  assert.ok(customerId);
});

test('customer unit creation rolls back on a later failure and concurrent creates leave one identity', { skip: !enabled }, async () => {
  const f = await fixture();
  await assert.rejects(createOperationalWorkorder({ ...input(f, 'Rollback Carrier', 'ROLLBACK-1'), mechanicUserIds: [randomUUID()] }));
  assert.equal((await query('select count(*)::int n from assets where company_id=$1', [f.companyId])).rows[0].n, 0, 'A later assignment failure leaves no orphan unit');
  assert.equal((await query('select count(*)::int n from customer_directory_customers where company_id=$1', [f.companyId])).rows[0].n, 0, 'Customer identity rolls back with the failed workorder');
  const results = await Promise.allSettled([
    createOperationalWorkorder(input(f, 'Concurrent Carrier', 'RACE-1', { vinNo: 'RACE-VIN-1' })),
    createOperationalWorkorder(input(f, 'Concurrent Carrier', 'RACE-1', { vinNo: 'RACE-VIN-1' })),
  ]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1, 'Only one active workorder can claim the customer truck');
  assert.equal(results.filter(result => result.status === 'rejected').length, 1);
  assert.equal((await query('select count(*)::int n from assets where company_id=$1', [f.companyId])).rows[0].n, 1);
  assert.equal((await query('select count(*)::int n from customer_directory_customers where company_id=$1', [f.companyId])).rows[0].n, 1);
  assert.equal((await query('select count(*)::int n from operational_workorders where company_id=$1', [f.companyId])).rows[0].n, 1);
});

test('a selected unit with missing VIN or plate cannot snapshot another unit identity', { skip: !enabled }, async () => {
  const f = await fixture();
  const selectedId = randomUUID(), otherId = randomUUID();
  await query(`insert into assets(id,company_id,location_id,provider,unit_type,name,unit_no,vin,license_plate)
    values($1,$3,$4,'manual','Truck','Selected truck','EMPTY-1',null,null),
          ($2,$3,$4,'manual','Truck','Other truck','OTHER-1','OTHER-VIN-1','OTHER-PLATE-1')`, [selectedId, otherId, f.companyId, f.locationId]);
  for (const detail of [{ vinNo: 'OTHER-VIN-1' }, { licenseNo: 'OTHER-PLATE-1' }]) {
    await assert.rejects(createOperationalWorkorder({ ...input(f, 'Selected Carrier', 'EMPTY-1', detail), assetId: selectedId }), error => error.code === 'CUSTOMER_UNIT_IDENTITY_CONFLICT');
  }
  assert.equal((await query('select count(*)::int n from operational_workorders where company_id=$1', [f.companyId])).rows[0].n, 0);
  const created = await createOperationalWorkorder({ ...input(f, 'Selected Carrier', 'EMPTY-1', { vinNo: 'NEW-TO-SHOP' }), assetId: selectedId });
  assert.equal((await query('select asset_id from operational_workorders where id=$1', [created.id])).rows[0].asset_id, selectedId, 'An unclaimed optional VIN does not require an extra registration form');
});
