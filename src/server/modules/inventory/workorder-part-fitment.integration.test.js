import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { seedInspectionMaintenanceBase } from "../../../../scripts/qa/inspection-maintenance-fixture.js";
import { seedFitmentWorkorder } from "../../../../scripts/qa/workorder-fitment-fixture.js";
import { closePool, getPool, query } from "../../db/pool.js";
import { handleInventoryApi } from "./inventory.routes.js";
import { handleOfficeApi } from "../../routes/office.routes.js";
import { handlePartsHelperApi } from "../parts-helper/parts-helper.routes.js";
import { closeOperationalWorkorder } from "../../db/repositories/operational-workorders.repo.js";
import { listLocalInventoryStock } from "../../db/repositories/local-inventory.repo.js";

const enabled = process.env.RUN_POSTGRES_INTEGRATION === "1";
after(async () => { if (enabled) await closePool(); });

test("Office close captures only actual installed fitment and Office can confirm without hiding other parts", { skip: !enabled }, async () => {
  const { companyId, locationId, assetId, officeId, officeContext, mechanicContext, otherTenantContext } =
    await seedInspectionMaintenanceBase(getPool());
  const matchTruckId = randomUUID(), trailerId = randomUUID(), installedPartId = randomUUID(), reservedPartId = randomUUID();
  await query(`update assets set unit_type='Truck',make='Freightliner',model='Cascadia',year=2023,
    raw_provider_data='{"engineModel":"DD15"}' where id=$1`, [assetId]);
  await query(
    `insert into assets(id,company_id,location_id,unit_type,make,model,year,raw_provider_data)
     values($1,$3,$4,'Truck','Freightliner','Cascadia',2023,'{"engineName":"Detroit DD15"}'),
           ($2,$3,$4,'Trailer','Utility','3000R',2023,'{"axleModel":"A1"}')`,
    [matchTruckId, trailerId, companyId, locationId],
  );
  await query(
    `insert into parts_catalog(id,company_id,part_number,normalized_part_number,description,manufacturer,uom_code,tracking_mode)
     values($1,$3,'VALVE-FIT-A','VALVEFITA','Fitment valve','','ea','quantity'),
           ($2,$3,'VALVE-FIT-B','VALVEFITB','Fitment valve','Meritor','ea','quantity')`,
    [installedPartId, reservedPartId, companyId],
  );
  const { workorderId, installedAllocationId } = await seedFitmentWorkorder({
    companyId, locationId, assetId, actorId: officeId, installedPartId, reservedPartId,
  });
  const request = async (handler, path, method = "GET", body, requestContext = officeContext) => {
    const res = {};
    const handled = await handler({ method }, res, new URL(path, "http://localhost"), {
      requestContext, readBody: async () => body,
      sendJson: (target, status, payload) => Object.assign(target, { status, payload }),
    });
    assert.equal(handled, true);
    return res;
  };
  const catalog = (truckId) => request(handlePartsHelperApi,
    `/api/parts-helper/catalog?purpose=workorder_assignment&q=Fitment+valve&locationId=${locationId}&assetId=${truckId}`);
  const path = `/api/office/workorders/${workorderId}/part-fitment`;
  const checkedPart = (response) => response.payload.items.find(({ id }) => id === installedPartId);
  assert.equal(checkedPart(await catalog(matchTruckId)).previouslyUsed, undefined);
  assert.equal((await request(handleOfficeApi, path, "POST", { catalogPartId: installedPartId })).status, 409);
  await closeOperationalWorkorder(workorderId, officeId);
  const used = await catalog(matchTruckId);
  assert.deepEqual(new Set(used.payload.items.map(({ id }) => id)), new Set([installedPartId, reservedPartId]));
  assert.equal(checkedPart(used).previouslyUsed, true);
  assert.equal(checkedPart(used).confirmedFit, undefined);
  assert.equal(used.payload.items.find(({ id }) => id === reservedPartId).previouslyUsed, undefined);
  assert.equal(checkedPart(await catalog(trailerId)).previouslyUsed, undefined);
  const trailerWorkorder = await seedFitmentWorkorder({
    companyId, locationId, assetId: trailerId, actorId: officeId,
    installedPartId: reservedPartId, reservedPartId: installedPartId,
  });
  await closeOperationalWorkorder(trailerWorkorder.workorderId, officeId);
  const trailerSearch = await catalog(trailerId);
  assert.equal(checkedPart(trailerSearch).previouslyUsed, undefined);
  assert.equal(trailerSearch.payload.items.find(({ id }) => id === reservedPartId).previouslyUsed, true);
  assert.equal((await catalog(matchTruckId)).payload.items.find(({ id }) => id === reservedPartId).previouslyUsed, undefined);
  const key = (await query("select configuration_key from workorder_part_fitment where workorder_id=$1", [workorderId])).rows[0].configuration_key;
  const trailerKey = (await query("select configuration_key from fleet_part_configurations where asset_id=$1", [trailerId])).rows[0].configuration_key;
  const history = (partId, configurationKey, context) => request(handleInventoryApi,
    `/api/office/inventory/parts/${partId}/compatibility-history?configurationKey=${configurationKey}`, "GET", undefined, context);
  const truckHistory = (context) => history(installedPartId, key, context);
  const installedHistory = await truckHistory();
  assert.deepEqual(installedHistory.payload.workorders.map(({ orderId, confirmed }) => [orderId, confirmed]), [[workorderId, false]]);
  assert.deepEqual((await history(reservedPartId, trailerKey)).payload.workorders.map(({ orderId, confirmed }) => [orderId, confirmed]),
    [[trailerWorkorder.workorderId, false]]);
  assert.deepEqual((await history(installedPartId, trailerKey)).payload.workorders, []);
  assert.deepEqual((await history(reservedPartId, key)).payload.workorders, []);
  assert.equal((await truckHistory(otherTenantContext)).status, 404);
  assert.deepEqual((await truckHistory({ ...officeContext, locationIds: new Set([randomUUID()]) })).payload.workorders, []);
  const restrictedLocationId = randomUUID();
  await query("insert into locations(id,company_id,name) values($1,$2,'Restricted history shop')", [restrictedLocationId, companyId]);
  const restrictedAllocations = [];
  for (let index = 0; index < 20; index++) {
    const newer = await seedFitmentWorkorder({
      companyId, locationId: restrictedLocationId, assetId, actorId: officeId, installedPartId, reservedPartId,
    });
    await closeOperationalWorkorder(newer.workorderId, officeId);
    restrictedAllocations.push(newer.installedAllocationId);
  }
  assert.deepEqual((await truckHistory()).payload.workorders.map(({ orderId }) => orderId), [workorderId]);
  await query("update part_allocations set status='returned' where id=any($1::uuid[])", [restrictedAllocations]);
  const review = await request(handleOfficeApi, path);
  assert.deepEqual(review.payload.parts.map(({ catalogPartId }) => catalogPartId), [installedPartId]);
  assert.equal(review.payload.canConfirm, true);
  await assert.rejects(request(handleOfficeApi, path, "POST", { catalogPartId: installedPartId }, mechanicContext), { statusCode: 404 });
  await assert.rejects(request(handleOfficeApi, path, "GET", undefined, otherTenantContext), { statusCode: 404 });
  assert.equal((await request(handleOfficeApi, path, "POST", { catalogPartId: reservedPartId })).status, 409);

  const confirmed = await Promise.all([1, 2].map(() => request(handleOfficeApi, path, "POST", { catalogPartId: installedPartId })));
  assert.ok(confirmed.every((reply) => reply.payload.parts[0].confirmed));
  assert.equal(checkedPart(await catalog(matchTruckId)).confirmedFit, true);
  assert.equal((await truckHistory()).payload.workorders[0].confirmed, true);
  const filter = () => listLocalInventoryStock({ companyIds: [companyId], isAdmin: true, configurationKey: key });
  assert.deepEqual((await filter()).map(({ catalogPartId }) => catalogPartId), [installedPartId]);
  assert.equal(Number((await query("select version from parts_catalog where id=$1", [installedPartId])).rows[0].version), 2);

  // Later asset edits must not rewrite a completed workorder's snapshot.
  await query("update assets set model='Different setup' where id=$1", [assetId]);
  assert.equal(checkedPart(await catalog(matchTruckId)).previouslyUsed, true);
  assert.equal(checkedPart(await catalog(assetId)).previouslyUsed, undefined);
  await query("update part_allocations set status='returned' where id=$1", [installedAllocationId]);
  assert.equal(checkedPart(await catalog(matchTruckId)).previouslyUsed, undefined);
  assert.equal(checkedPart(await catalog(matchTruckId)).confirmedFit, undefined);
  assert.equal((await filter()).length, 0);
  assert.equal((await request(handleOfficeApi, path, "POST", { catalogPartId: installedPartId })).status, 409);
  assert.deepEqual((await truckHistory()).payload.workorders, []);
  const staleEditor = await request(handleInventoryApi, `/api/office/inventory/parts/${installedPartId}`, "PATCH", {
    expectedVersion: 2, description: "Fitment valve", partNumber: "VALVE-FIT-A", manufacturer: "",
    category: "", barcode: "", uomCode: "ea", trackingMode: "quantity", referenceNumbers: [],
    compatibilityBaseKeys: [key], compatibilityKeys: [key, trailerKey],
  }, { ...officeContext, actor: { ...officeContext.actor, role: "admin" }, companyRoles: new Map([[companyId, "admin"]]) });
  assert.equal(staleEditor.status, 409);
  assert.equal(checkedPart(await catalog(matchTruckId)).confirmedFit, undefined);

  // A new completion can restore usage history, but needs a new fit decision.
  await query("update assets set model='Cascadia' where id=$1", [assetId]);
  await query("update operational_workorders set status='mechanic_done' where id=$1", [workorderId]);
  await query("update part_allocations set status='installed' where id=$1", [installedAllocationId]);
  await closeOperationalWorkorder(workorderId, officeId);
  assert.equal(checkedPart(await catalog(matchTruckId)).previouslyUsed, true);
  assert.equal(checkedPart(await catalog(matchTruckId)).confirmedFit, undefined);
  assert.equal((await request(handleOfficeApi, path, "POST", { catalogPartId: installedPartId })).payload.parts[0].confirmed, true);

  const catalogPath = `/api/office/inventory/parts/${installedPartId}`;
  const adminContext = { ...officeContext, actor: { ...officeContext.actor, role: "admin" }, companyRoles: new Map([[companyId, "admin"]]) };
  const identity = { description: "Fitment valve", partNumber: "VALVE-FIT-A", category: "", barcode: "",
    uomCode: "ea", trackingMode: "quantity", referenceNumbers: [] };
  const enriched = await request(handleInventoryApi, catalogPath, "PATCH", {
    ...identity, expectedVersion: 3, manufacturer: "Bendix",
  }, adminContext);
  assert.equal(enriched.status, 200);
  assert.equal(checkedPart(await catalog(matchTruckId)).confirmedFit, true);
  const changed = await request(handleInventoryApi, catalogPath, "PATCH", {
    ...identity, expectedVersion: 4, manufacturer: "Other maker",
  }, adminContext);
  assert.equal(changed.status, 200);
  assert.equal(checkedPart(await catalog(matchTruckId)).previouslyUsed, undefined);
  assert.equal(checkedPart(await catalog(matchTruckId)).confirmedFit, undefined);
  assert.equal((await request(handleOfficeApi, path, "POST", { catalogPartId: installedPartId })).status, 409);

  // Bulk can be consumed for accounting when Work done did not confirm installation.
  const bulkId = randomUUID();
  await query(
    `insert into parts_catalog(id,company_id,part_number,normalized_part_number,manufacturer,uom_code,tracking_mode)
     values($1,$2,'FLUID-FIT','FLUIDFIT','Bendix','gal','measured_bulk')`, [bulkId, companyId],
  );
  const bulk = (await query(
    `insert into workorder_aggregate_part_usages(company_id,workorder_id,location_id,catalog_part_id,
       quantity,uom_code,tracking_mode,status,created_by_user_id,idempotency_key,request_hash,pending_at,consumed_at)
     values($1,$2,$3,$4,1,'gal','measured_bulk','consumed',$5,$6,$7,now(),now())
     returning id,pending_at`, [companyId, workorderId, locationId, bulkId, officeId, randomUUID(), "a".repeat(64)],
  )).rows[0];
  const installedBulk = () => query(
    "select 1 from workorder_installed_catalog_parts where company_id=$1 and workorder_id=$2 and catalog_part_id=$3",
    [companyId, workorderId, bulkId],
  );
  assert.equal((await installedBulk()).rowCount, 0);
  await query(
    `insert into workorder_aggregate_part_usage_events(company_id,usage_id,event_type,quantity_delta,actor_id,details,created_at)
     select $1,id,'installed_pending_approval',0,$3,'{"installationConfirmed":true}',pending_at
     from workorder_aggregate_part_usages where id=$2`, [companyId, bulk.id, officeId],
  );
  assert.equal((await installedBulk()).rowCount, 1);
});
