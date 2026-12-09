import assert from "node:assert/strict";
import test from "node:test";
import { handleVehiclesApi } from "./vehicles.routes.js";

const input = { companyId: "11111111-1111-4111-8111-111111111111", locationId: "22222222-2222-4222-8222-222222222222", unitType: "Truck", unitNo: "LOCAL-1" };
for (const query of ["limit=101", "page=0", "type=Forklift", "repair=broken", "sort=unsafe", `q=${"x".repeat(121)}`]) {
  test(`directory maps invalid query to HTTP 400: ${query.slice(0, 20)}`, async () => {
    const h = harness();
    await assert.rejects(
      handleVehiclesApi({ method: "GET" }, {}, new URL(`http://x/api/vehicles/directory?${query}`), h.helpers),
      (error) => error.statusCode === 400 && error.code === "INVALID_UNITS_DIRECTORY_QUERY",
    );
  });
}
function harness(body = input, role = "office") { const sent = []; return { sent, helpers: { requestContext: { actor: { id: "actor-1", role }, companyIds: new Set([input.companyId]), locationIds: new Set([input.locationId]) }, readBody: async () => body, sendJson: (_res, status, value) => sent.push({ status, value }) } }; }

test("manual vehicle route validates input and returns a canonical asset", async () => {
  const h = harness();
  let received;
  const handled = await handleVehiclesApi({ method: "POST" }, {}, new URL("http://x/api/vehicles/manual"), h.helpers, { createManual: async (_context, value) => (received = value, { id: "asset-1" }) });
  assert.equal(handled, true);
  assert.equal(received.unitNo, "LOCAL-1");
  assert.deepEqual(h.sent[0], { status: 201, value: { vehicle: { id: "asset-1" } } });
});

test("manual vehicle route rejects non-canonical unit types before delegation", async () => {
  const h = harness({ ...input, unitType: "Other" });
  await assert.rejects(handleVehiclesApi({ method: "POST" }, {}, new URL("http://x/api/vehicles/manual"), h.helpers, { createManual: async () => assert.fail("must not delegate") }), /Invalid enum value|Invalid option/i);
});

test("directory returns the stable identity page and passes validated query fields", async () => {
  const h = harness();
  let received;
  await handleVehiclesApi({ method: "GET" }, {}, new URL("http://x/api/vehicles/directory?q=TRK&type=Truck&limit=30&cursor=next"), h.helpers, {
    directory: async (context, raw) => (received = { context, raw }, { items: [{ id: "asset-1", companyId: input.companyId, unitNo: "TRK-1", unitType: "Truck" }], nextCursor: "later" }),
  });
  assert.deepEqual(received.raw, { q: "TRK", type: "Truck", limit: "30", cursor: "next" });
  assert.equal(received.context.actor.role, "office");
  assert.deepEqual(h.sent[0], { status: 200, value: { items: [{ id: "asset-1", companyId: input.companyId, unitNo: "TRK-1", unitType: "Truck" }], nextCursor: "later" } });
});

test("directory forwards tag, repair, and sort filters as explicit query fields", async () => {
  const h = harness();
  let received;
  await handleVehiclesApi({ method: "GET" }, {}, new URL("http://x/api/vehicles/directory?type=Truck&companyTag=SPG%20Transportation%20Inc&routeTag=Long%20Haul&repair=under_repair&sort=repair_first"), h.helpers, {
    directory: async (_context, raw) => (received = raw, { items: [], total: 0, page: 1, pageCount: 0, nextCursor: null }),
  });
  assert.deepEqual(received, { type: "Truck", companyTag: "SPG Transportation Inc", routeTag: "Long Haul", repair: "under_repair", sort: "repair_first" });
});

test("directory filter facets use the dedicated scoped route", async () => {
  const h = harness();
  let received;
  await handleVehiclesApi({ method: "GET" }, {}, new URL("http://x/api/vehicles/directory/filters?type=Trailer"), h.helpers, {
    directoryFacets: async (context, raw) => (received = { context, raw }, { companyTags: [{ name: "Fleet Trailers", count: 10 }], routeTags: [] }),
  });
  assert.equal(received.context.actor.role, "office");
  assert.deepEqual(received.raw, { type: "Trailer" });
  assert.deepEqual(h.sent[0], { status: 200, value: { companyTags: [{ name: "Fleet Trailers", count: 10 }], routeTags: [] } });
});

test("directory forwards optional exact pages without changing the cursor response contract", async () => {
  const h = harness();
  let received;
  await handleVehiclesApi({ method: "GET" }, {}, new URL("http://x/api/vehicles/directory?type=Trailer&limit=25&page=3"), h.helpers, {
    directory: async (_context, raw) => (received = raw, { items: [], total: 75, page: 3, pageCount: 3, nextCursor: null }),
  });
  assert.deepEqual(received, { type: "Trailer", limit: "25", page: "3" });
  assert.deepEqual(h.sent[0].value, { items: [], total: 75, page: 3, pageCount: 3, nextCursor: null });
});

test("directory does not fall through to the generic vehicle id route", async () => {
  const h = harness();
  await handleVehiclesApi({ method: "GET" }, {}, new URL("http://x/api/vehicles/directory"), h.helpers, {
    directory: async () => ({ items: [], nextCursor: null }),
  });
  assert.deepEqual(h.sent[0], { status: 200, value: { items: [], nextCursor: null } });
});

test("directory rejects unauthorized roles at the route boundary", async () => {
  const h = harness(input, "mechanic");
  await assert.rejects(
    handleVehiclesApi({ method: "GET" }, {}, new URL("http://x/api/vehicles/directory"), h.helpers),
    (error) => error.statusCode === 403,
  );
});

test("directory rejects an invalid cursor before a database query", async () => {
  const h = harness();
  await assert.rejects(
    handleVehiclesApi({ method: "GET" }, {}, new URL("http://x/api/vehicles/directory?cursor=bad"), h.helpers, {
      directoryDependencies: { repositoryDependencies: { query: async () => assert.fail("must not query") } },
    }),
    (error) => error.statusCode === 400 && error.code === "INVALID_UNITS_DIRECTORY_CURSOR",
  );
});

test("unit maintenance routes through authorized inspection service without generic vehicle lookup", async () => {
  const h = harness(); let received;
  assert.equal(await handleVehiclesApi({ method: "GET" }, {}, new URL("http://x/api/vehicles/asset-1/maintenance"), h.helpers, {
    unitMaintenance: async (context, id) => (received = { context, id }, { items: [], mileage: { state: "unknown" }, canManage: false }),
  }), true);
  assert.equal(received.id, "asset-1");
  assert.equal(received.context, h.helpers.requestContext);
  assert.equal(h.sent[0].value.mileage.state, "unknown");
});

test("unit maintenance authorization failures are retained", async () => {
  const h = harness();
  await assert.rejects(handleVehiclesApi({ method: "GET" }, {}, new URL("http://x/api/vehicles/hidden/maintenance"), h.helpers, {
    unitMaintenance: async () => { throw Object.assign(new Error("Not found"), { statusCode: 404 }); },
  }), error => error.statusCode === 404);
  assert.equal(h.sent.length, 0);
});

test("live-location returns a supported capability result without invoking a provider for manual assets", async () => {
  const h = harness();
  let received;
  const handled = await handleVehiclesApi(
    { method: "POST" },
    {},
    new URL("http://x/api/vehicles/asset-1/live-location"),
    h.helpers,
    { refreshLocation: async (id, companyIds) => (received = { id, companyIds },
      { id, provider: "manual", lastLocation: { latitude: 34.02, longitude: -117.69 } }) },
  );
  assert.equal(handled, true);
  assert.deepEqual(received, { id: "asset-1", companyIds: [input.companyId] });
  assert.deepEqual(h.sent[0], {
    status: 200,
    value: {
      vehicle: { id: "asset-1", provider: "manual", lastLocation: { latitude: 34.02, longitude: -117.69 } },
    },
  });
});

test("live-location keeps a scoped missing vehicle as a 404", async () => {
  const h = harness();
  await assert.rejects(
    handleVehiclesApi(
      { method: "POST" },
      {},
      new URL("http://x/api/vehicles/hidden/live-location"),
      h.helpers,
      { refreshLocation: async () => { throw Object.assign(new Error("Vehicle not found."), { statusCode: 404 }); } },
    ),
    (error) => error.statusCode === 404,
  );
  assert.equal(h.sent.length, 0);
});

test("exact unit detail validates identifiers and hides out-of-location rows",async()=>{
  const h=harness();
  const unitId="44444444-4444-4444-8444-444444444444";
  const path=companyId=>new URL(`http://x/api/units/${unitId}?companyId=${companyId}`);
  await assert.rejects(handleVehiclesApi({method:"GET"},{},path("bad"),h.helpers),{statusCode:400});
  await assert.rejects(handleVehiclesApi({method:"GET"},{},path(input.companyId),h.helpers,{
    unitDependencies:{read:async scope=>{
      assert.deepEqual(scope,{companyId:input.companyId,unitId,admin:false,locationIds:[input.locationId]});
      return {id:unitId,companyId:input.companyId,locationId:"33333333-3333-4333-8333-333333333333"};
    }},
  }),{statusCode:404});
  assert.equal(await handleVehiclesApi({method:"GET"},{},path(input.companyId),h.helpers,{
    unitDependencies:{read:async()=>({id:unitId,companyId:input.companyId,locationId:input.locationId,unitNo:"TRUCK-1"})},
  }),true);
  assert.equal(h.sent[0].value.unit.unitNo,"TRUCK-1");
});
