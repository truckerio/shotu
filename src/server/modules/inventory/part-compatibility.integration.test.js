import { importOdooServiceHistory } from "../../integrations/odoo/odoo.admin.repo.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { closePool, query } from "../../db/pool.js";
import { handlePartsHelperApi } from "../parts-helper/parts-helper.routes.js";
import { handleInventoryApi } from "./inventory.routes.js";

const enabled = process.env.RUN_POSTGRES_INTEGRATION === "1";
after(async () => { if (enabled) await closePool(); });

test("truck and trailer compatibility saves through the editor API and guides both search paths", { skip: !enabled }, async () => {
  const companyId = randomUUID(), otherCompanyId = randomUUID(), locationId = randomUUID(), actorId = randomUUID();
  const truck = randomUUID(), differentTruck = randomUUID(), trailer = randomUUID(), foreignTrailer = randomUUID();
  const partId = randomUUID(), otherPartId = randomUUID();
  await query("insert into companies(id,slug,name) values($1,$3,'First'),($2,$4,'Second')",
    [companyId, otherCompanyId, `first-${companyId}`, `second-${otherCompanyId}`]);
  await query("insert into locations(id,company_id,name) values($1,$2,'Shop')", [locationId, companyId]);
  await query("insert into user_profiles(id,display_name) values($1,'Admin')", [actorId]);
  await query(
    `insert into assets(id,company_id,location_id,unit_type,make,model,year,vin,unit_no,raw_provider_data)
     values($1,$5,null,'Truck','Freightliner','Cascadia',2022,'private-vin','private-unit','{"esn":"472-private-engine-serial"}'),
           ($2,$5,$7,'Truck','Freightliner','Cascadia',2022,null,null,'{"engineName":"Detroit DD13"}'),
           ($3,$5,$7,'Trailer','Utility','3000R',2023,null,null,'{"axleModel":"A1"}'),
           ($4,$6,null,'Trailer','Foreign','Model',2023,null,null,'{}')`,
    [truck, differentTruck, trailer, foreignTrailer, companyId, otherCompanyId, locationId],
  );
  await query(
    `insert into parts_catalog(id,company_id,part_number,normalized_part_number,description,manufacturer,uom_code,tracking_mode)
     values($1,$3,'FIT-1','FIT1','Fit valve','Bendix','ea','quantity'),
           ($2,$3,'FIT-2','FIT2','Fit valve','Meritor','ea','quantity')`,
    [partId, otherPartId, companyId],
  );
  const context = { actor: { id: actorId, role: "admin" }, companyIds: new Set([companyId]), locationIds: new Set([locationId]) };
  const request = async (path, { method = "GET", body, requestContext = context, partsHelperDependencies } = {}) => {
    const res = {};
    const url = new URL(path, "http://localhost");
    const handler = path.startsWith("/api/parts-helper/") ? handlePartsHelperApi : handleInventoryApi;
    assert.equal(await handler({ method }, res, url, {
      requestContext, readBody: async () => body, partsHelperDependencies,
      sendJson: (response, status, payload) => Object.assign(response, { status, payload }),
    }), true);
    return res;
  };

  // Ingest through the production Odoo mapper. One vehicle has an explicit mapping;
  // the other resolves via a unique VIN and the vehicle ID on the service order.
  const vin = "1HGBH41JXMN109186";
  await query("update assets set vin=$2 where id=$1", [truck, vin]);
  await query(
    `insert into odoo_vehicles(company_id,external_id,unit_number,vin)
     values($1,'91','Truck 91',$2),($1,'93','Unmatched trailer','')`,
    [companyId, vin],
  );
  await query(
    `insert into odoo_vehicles(company_id,external_id,unit_number,mapping_status,app_asset_id,confirmed_by_user_id,confirmed_at)
     values($1,'92','Trailer 92','mapped',$2,$3,now())`,
    [companyId, trailer, actorId],
  );
  await query("insert into odoo_product_mappings(company_id,external_id,catalog_part_id) values($1,'81',$2)", [companyId, partId]);
  const orders = [
    { id: 101, name: "Truck service", state: "sale", vehicle_id: [91, "Truck 91"], effective_date: "2026-11-01" },
    { id: 102, name: "Trailer service", state: "done", vehicle_id: [92, "Trailer 92"], effective_date: "2026-11-02" },
    { id: 103, name: "Unmapped service", state: "sale", vehicle_id: [93, "Unmatched trailer"], effective_date: "2026-11-03" },
    { id: 104, name: "Cancelled service", state: "cancel", vehicle_id: [91, "Truck 91"], effective_date: "2026-11-04" },
    { id: 105, name: "Returned part", state: "sale", vehicle_id: [91, "Truck 91"], effective_date: "2026-11-05" },
    { id: 106, name: "Undated service", state: "sale", vehicle_id: [91, "Truck 91"] },
    { id: 107, name: "Zero net delivery", state: "sale", vehicle_id: [91, "Truck 91"], effective_date: "2026-11-06" },
  ];
  const lines = orders.map(({ id }) => ({
    id: id * 10, order_id: [id], product_id: [81, "Fit valve"], product_uom_qty: id === 105 ? -1 : 1,
    ...(id === 102 ? { qty_delivered: 1 } : id === 107 ? { qty_delivered: 0 } : {}),
  }));
  const importData = { orders, lines, products: [{ id: 81, name: "Fit valve", type: "product" }] };
  await importOdooServiceHistory(companyId, importData);
  await importOdooServiceHistory(companyId, importData);

  const historyPath = `/api/office/inventory/parts/${partId}/compatibility-history`;
  const history = await request(historyPath);
  assert.equal(history.status, 200);
  const evidence = new Map(history.payload.history.map((order) => [order.reference, order]));
  assert.equal(history.payload.history.length, 5);
  assert.equal(evidence.get("Zero net delivery").eligiblePartLine, false);
  assert.equal(evidence.get("Truck service").vehicleMatch, "exact_vin");
  assert.equal(evidence.get("Truck service").delivered, false);
  assert.equal(evidence.get("Truck service").eligiblePartLine, true);
  assert.match(evidence.get("Truck service").currentConfigurationLabel, /DD15/);
  assert.equal(evidence.get("Trailer service").vehicleMatch, "confirmed_mapping");
  assert.equal(evidence.get("Trailer service").delivered, true);
  // A correction explicitly confirmed in Odoo mapping replaces the import-time mapping.
  await query("update service_history_orders set asset_id=$2 where id=$1", [evidence.get("Trailer service").orderId, differentTruck]);
  const correctedHistory = (await request(historyPath)).payload.history.find(({ reference }) => reference === "Trailer service");
  assert.equal(correctedHistory.currentConfigurationKey, evidence.get("Trailer service").currentConfigurationKey);
  assert.equal(evidence.get("Unmapped service").vehicleUnmapped, true);
  assert.equal(evidence.get("Unmapped service").currentConfigurationKey, null);
  assert.equal(evidence.get("Undated service").completedAt, null);
  assert.doesNotMatch(JSON.stringify(history.payload), new RegExp(vin));
  assert.equal((await request(historyPath, { requestContext: { ...context, companyIds: new Set([otherCompanyId]) } })).status, 404);
  assert.deepEqual((await request(historyPath.replace(partId, otherPartId))).payload.history, []);
  assert.equal((await query("select count(*)::int as count from part_vehicle_compatibility where company_id=$1", [companyId])).rows[0].count, 0);

  const truckHistory = async () => (await request(historyPath)).payload.history.find(({ reference }) => reference === "Truck service");
  await query("insert into odoo_vehicles(company_id,external_id,vin) values($1,'94',$2)", [companyId, vin]);
  assert.equal((await truckHistory()).currentConfigurationKey, null);
  await query("delete from odoo_vehicles where company_id=$1 and external_id='94'", [companyId]);
  await query(
    `insert into odoo_vehicles(company_id,external_id,mapping_status,app_asset_id,confirmed_by_user_id,confirmed_at)
     values($1,'95','mapped',$2,$3,now())`, [companyId, truck, actorId],
  );
  assert.equal((await truckHistory()).currentConfigurationKey, null);
  await query("delete from odoo_vehicles where company_id=$1 and external_id='95'", [companyId]);
  await query(
    `insert into integration_mappings(company_id,provider,entity_type,external_id,internal_id,status)
     values($1,'odoo','vehicle_exclusion',$2,$2,'disabled')`, [companyId, truck],
  );
  assert.equal((await truckHistory()).currentConfigurationKey, null);
  await query(
    `delete from integration_mappings where company_id=$1 and provider='odoo' and entity_type='vehicle_exclusion'`,
    [companyId],
  );
  assert.equal((await truckHistory()).vehicleMatch, "exact_vin");

  const configPath = "/api/office/inventory/compatibility-configurations";
  const options = await request(configPath);
  assert.equal(options.status, 200);
  assert.equal(options.payload.configurations.length, 3);
  assert.doesNotMatch(JSON.stringify(options.payload), /private-|Foreign/);
  assert.deepEqual((await request(`${configPath}?companyId=${otherCompanyId}`)).payload.configurations, []);
  const mechanic = { ...context, actor: { id: actorId, role: "mechanic" } };
  assert.equal((await request(configPath, { requestContext: mechanic })).status, 403);
  const truckKey = options.payload.configurations.find(({ label }) => label.includes("DD15")).id;
  const trailerKey = options.payload.configurations.find(({ label }) => label.includes("3000R")).id;
  assert.equal(evidence.get("Truck service").currentConfigurationKey, truckKey);
  assert.equal(evidence.get("Trailer service").currentConfigurationKey, trailerKey);
  const recentTruckOrders = Array.from({ length: 21 }, (_, index) => ({
    id: 200 + index, name: `Newer truck service ${index}`, state: "sale",
    vehicle_id: [91, "Truck 91"], effective_date: "2026-11-10",
  }));
  await importOdooServiceHistory(companyId, {
    orders: recentTruckOrders,
    lines: recentTruckOrders.map(({ id }) => ({
      id: id * 10, order_id: [id], product_id: [81, "Fit valve"], product_uom_qty: 1,
    })),
    products: importData.products,
  });
  const trailerHistoryPath = `${historyPath}?configurationKey=${trailerKey}`;
  assert.deepEqual((await request(trailerHistoryPath)).payload.history.map(({ reference }) => reference), ["Trailer service"]);
  assert.deepEqual((await request(`${historyPath}?configurationKey=unmatched`)).payload.history.map(({ reference }) => reference), ["Unmapped service"]);
  assert.equal((await request(`${historyPath}?configurationKey=${truckKey}`)).payload.history.length, 20);
  assert.equal((await request(trailerHistoryPath, { requestContext: mechanic })).status, 403);
  assert.equal((await request(trailerHistoryPath, { requestContext: { ...context, companyIds: new Set([otherCompanyId]) } })).status, 404);
  assert.deepEqual((await request(trailerHistoryPath.replace(partId, otherPartId))).payload.history, []);
  assert.equal((await request(`${historyPath}?configurationKey=invalid`)).status, 400);
  const editPath = `/api/office/inventory/parts/${partId}`;
  const body = {
    expectedVersion: 1, description: "Fit valve", partNumber: "FIT-1", manufacturer: "Bendix",
    category: "", barcode: "", uomCode: "ea", trackingMode: "quantity", referenceNumbers: [],
  };
  const foreignKey = (await query("select configuration_key from fleet_part_configurations where asset_id=$1", [foreignTrailer])).rows[0].configuration_key;
  assert.equal((await request(editPath, { method: "PATCH", body: { ...body, compatibilityKeys: [foreignKey] } })).status, 422);
  const updated = await request(editPath, { method: "PATCH", body: { ...body, compatibilityKeys: [truckKey, trailerKey] } });
  assert.equal(updated.status, 200);
  assert.equal(updated.payload.part.compatibility.length, 2);
  assert.equal((await request(editPath, { method: "PATCH", body })).status, 409);

  const stock = "/api/office/inventory/stock";
  for (const key of [truckKey, trailerKey]) {
    const result = await request(`${stock}?configurationKey=${key}&limit=1`);
    assert.equal(result.status, 200);
    assert.deepEqual(result.payload.items.map(({ catalogPartId }) => catalogPartId), [partId]);
    assert.equal(result.payload.total, 1);
  }
  const allStock = await request(stock);
  assert.deepEqual(new Set(allStock.payload.items.map(({ catalogPartId }) => catalogPartId)), new Set([partId, otherPartId]));
  assert.equal(allStock.payload.items.find(({ catalogPartId }) => catalogPartId === partId).compatibility.length, 2);

  const catalog = `/api/parts-helper/catalog?purpose=workorder_assignment&q=Fit+valve&locationId=${locationId}`;
  for (const assetId of [truck, trailer, differentTruck, foreignTrailer, null]) {
    const reply = await request(assetId ? `${catalog}&assetId=${assetId}` : catalog);
    assert.equal(reply.status, 200);
    assert.deepEqual(new Set(reply.payload.items.map(({ id }) => id)), new Set([partId, otherPartId]));
    const fits = reply.payload.items.filter(({ confirmedFit }) => confirmedFit).map(({ id }) => id);
    assert.deepEqual(fits, [truck, trailer].includes(assetId) ? [partId] : []);
    if (fits.length) assert.equal(reply.payload.items[0].id, partId);
  }

  const savedWorkorder = await request(
    `/api/parts-helper/catalog?purpose=workorder_assignment&q=Fit+valve&workorderId=${randomUUID()}&assetId=${differentTruck}`,
    { partsHelperDependencies: { requireWorkorderAccess: async () => ({ companyId, locationId, assetId: truck }) } },
  );
  assert.equal(savedWorkorder.payload.items[0].confirmedFit, true);

  const cleared = await request(editPath, { method: "PATCH", body: { ...body, expectedVersion: 2, compatibilityKeys: [] } });
  assert.equal(cleared.status, 200);
  assert.deepEqual(cleared.payload.part.compatibility, []);
  assert.equal((await request(`${stock}?configurationKey=${truckKey}`)).payload.total, 0);
  await query("update parts_catalog set manufacturer='' where id=$1", [otherPartId]);
  const unnamedPath = editPath.replace(partId, otherPartId);
  const unnamed = { ...body, partNumber: "FIT-2", manufacturer: "" };
  const savedWithoutManufacturer = await request(unnamedPath, { method: "PATCH", body: {
    ...unnamed, compatibilityKeys: [truckKey], compatibilityBaseKeys: [],
  } });
  assert.equal(savedWithoutManufacturer.status, 200);
  assert.deepEqual(savedWithoutManufacturer.payload.part.compatibility.map(({ id }) => id), [truckKey]);
  const duplicate = randomUUID();
  await query(
    `insert into parts_catalog(id,company_id,part_number,normalized_part_number,manufacturer)
     values($1,$2,'FIT-2','FIT2','Meritor')`, [duplicate, companyId],
  );
  assert.equal((await request(`${stock}?configurationKey=${truckKey}`)).payload.items.length, 0);
  const ambiguous = await request(unnamedPath, { method: "PATCH", body: {
    ...unnamed, expectedVersion: 2, compatibilityKeys: [truckKey], compatibilityBaseKeys: [],
  } });
  assert.equal(ambiguous.status, 409);
  await query("delete from parts_catalog where id=$1", [duplicate]);
  const enriched = await request(unnamedPath, { method: "PATCH", body: {
    ...unnamed, expectedVersion: 2, manufacturer: "Meritor",
  } });
  assert.equal(enriched.status, 200);
  assert.deepEqual(enriched.payload.part.compatibility.map(({ id }) => id), [truckKey]);
  const sameNumberOtherManufacturer = randomUUID();
  await query(
    `insert into parts_catalog(id,company_id,part_number,normalized_part_number,manufacturer)
     values($1,$2,'FIT-1','FIT1','Other brand')`, [sameNumberOtherManufacturer, companyId],
  );
  assert.deepEqual((await request(trailerHistoryPath.replace(partId, sameNumberOtherManufacturer))).payload.history, []);
  assert.equal((await request(trailerHistoryPath)).payload.history[0].reference, "Trailer service");
});
