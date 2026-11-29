import test from "node:test";
import assert from "node:assert/strict";
import { handleServicePresetsApi } from "./service-presets.routes.js";

const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const otherCompanyId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const actorId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const locationId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const versionId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const productId = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const partId = "11111111-1111-4111-8111-111111111111";
const lineId = "22222222-2222-4222-8222-222222222222";
const templateId = "33333333-3333-4333-8333-333333333333";
const adminPath = "/api/admin/service-presets";
const publishedPath = "/api/service-presets";
const definition = {
  schemaVersion: 1, label: "Service", instructions: "Inspect components.", unitType: "Truck",
  variant: "Engine A", locationId, labor: { productId, quantity: 1.5 },
  parts: [{ id: lineId, catalogPartId: partId, quantity: 2.5, uomCode: "gal" }],
};
const draft = { id: versionId, templateId, versionNumber: 1, optimisticVersion: 1, state: "draft", definition };
const published = { ...draft, state: "published", optimisticVersion: 2 };
const location = { id: locationId, company_id: companyId, active: true };
const catalog = { id: partId, part_number: "PT-2", uom_code: "gal", decimal_scale: 3, tracking_mode: "measured_bulk", repair_template: "Install part." };

function context(role, overrides = {}) {
  return {
    actor: { id: actorId, role: "admin" },
    sessionMode: "standard",
    companyIds: new Set([companyId]),
    companyRoles: new Map([[companyId, role]]),
    locationIds: new Set([locationId]),
    ...overrides,
  };
}

async function call(method, path, input, requestContext, dependencies = {}) {
  let response;
  const handled = await handleServicePresetsApi({ method }, {}, new URL(path, "http://localhost"), {
    readBody: async () => input,
    sendJson: (_res, status, body) => { response = { status, body }; },
    requestContext,
  }, {
    getLocation: async () => location,
    readPublishLocation: async () => location,
    listPublished: async () => [published],
    readPublished: async () => published,
    findLabor: async () => ({ id: productId, name: "Service labor", uomCode: "hr", odooPricing: { internal: "42" } }),
    loadParts: async () => [catalog],
    ...dependencies,
  });
  return { handled, ...response };
}

test("admin management validates strict commands and respects the effective company role", async () => {
  const create = async (command) => {
    assert.deepEqual(command, { companyId, actorId, definition });
    return draft;
  };
  assert.deepEqual(await call("POST", adminPath, { companyId, definition }, context("admin"), { create }), {
    handled: true, status: 201, body: { version: draft },
  });
  assert.deepEqual(await call("GET", `${adminPath}?companyId=${companyId}`, null, context("admin"), {
    listAdmin: async (input) => { assert.deepEqual(input, { companyId }); return [draft]; },
  }), { handled: true, status: 200, body: { items: [draft] } });
  await assert.rejects(call("POST", adminPath, { companyId, definition }, context("office"), { create }), { statusCode: 403 });
  await assert.rejects(call("POST", adminPath, { companyId: otherCompanyId, definition }, context("admin"), { create }), { statusCode: 404 });
  await assert.rejects(call("POST", adminPath, { companyId, definition }, context("admin", { sessionMode: "kiosk" }), { create }), { statusCode: 403 });
  await assert.rejects(call("POST", adminPath, { companyId, definition: { ...definition, unitPrice: 5 } }, context("admin"), { create }), { statusCode: 400 });
});

test("draft save, publish, revision and archive carry the expected version to the service", async () => {
  const editPath = `${adminPath}/${versionId}`;
  const expected = { actorId, companyId, versionId, expectedVersion: 1 };
  const input = { companyId, expectedVersion: 1 };
  const saved = { ...draft, optimisticVersion: 2 };
  const revision = { ...draft, versionNumber: 2 };
  const archived = { ...published, state: "archived" };
  const dependencies = {
    save: async (command) => { assert.deepEqual(command, { ...expected, definition }); return saved; },
    publish: async (command, validate) => {
      assert.deepEqual(command, { ...expected, definition });
      await validate(definition);
      return published;
    },
    revise: async (command) => { assert.deepEqual(command, expected); return revision; },
    archive: async (command) => { assert.deepEqual(command, expected); return archived; },
  };
  const admin = context("admin");
  assert.equal((await call("PATCH", editPath, { ...input, definition }, admin, dependencies)).body.version, saved);
  assert.equal((await call("POST", `${editPath}/publish`, { ...input, definition }, admin, dependencies)).body.version, published);
  assert.deepEqual(await call("POST", `${editPath}/revisions`, input, admin, dependencies), {
    handled: true, status: 201, body: { version: revision },
  });
  assert.equal((await call("POST", `${editPath}/archive`, input, admin, dependencies)).body.version, archived);
  await assert.rejects(call("PATCH", editPath, { companyId, definition }, admin, dependencies), { statusCode: 400 });
});

test("selection and resolve return canonical local catalog and labor for the authorized scope", async () => {
  const path = `${publishedPath}?locationId=${locationId}&unitType=Truck`;
  assert.deepEqual(await call("GET", path, null, context("office"), {
    listPublished: async (input) => {
      assert.deepEqual(input, { companyId, locationId, unitType: "Truck" });
      return [published];
    },
  }), { handled: true, status: 200, body: { items: [published] } });

  const resolvePath = `${publishedPath}/${versionId}/resolve`;
  const result = await call("POST", resolvePath, { locationId, unitType: "Truck", variant: "engine a" }, context("office"), {
    findLabor: async (scope) => {
      assert.deepEqual(scope, { productId, companyId, locationId });
      return { id: productId, name: "Service labor", uomCode: "hr", odooPricing: { internal: "42" } };
    },
    loadParts: async (scope) => {
      assert.deepEqual(scope, { companyId, catalogPartIds: [partId] });
      return [catalog];
    },
  });
  assert.deepEqual(result.body, {
    versionId, templateId, versionNumber: 1, label: "Service", instructions: "Inspect components.",
    labor: { product: { productId, externalId: "", code: "", name: "Service labor", uomCode: "hr" }, quantity: 1.5 },
    parts: [{ catalogPartId: partId, partNo: "PT-2", qty: 2.5, uomCode: "gal",
      trackingMode: "measured_bulk", repairOrder: "Install part.", presetLineId: lineId }],
  });
  await assert.rejects(call("GET", path, null, {}, {}), { statusCode: 401 });
  await assert.rejects(call("GET", path, null, context("mechanic")), { statusCode: 403 });
  await assert.rejects(call("GET", path, null, context("office", { locationIds: new Set() })), { statusCode: 403 });
  await assert.rejects(call("GET", path, null, context("admin"), {
    getLocation: async () => ({ ...location, company_id: otherCompanyId }),
  }), { statusCode: 404 });
  await assert.rejects(call("GET", path, null, context("office"), {
    getLocation: async () => ({ ...location, active: false }),
  }), { statusCode: 404 });
});

test("resolve rejects a stale master, missing products, and scope mismatches before returning lines", async () => {
  const path = `${publishedPath}/${versionId}/resolve`;
  const input = { locationId, unitType: "Truck", variant: "Engine A" };
  const office = context("office");
  await assert.rejects(call("POST", path, { ...input, variant: "Engine B" }, office), { statusCode: 422 });
  await assert.rejects(call("POST", path, { ...input, unitType: "Trailer" }, office), { statusCode: 422 });
  await assert.rejects(call("POST", path, input, office, {
    readPublished: async () => ({ ...published, definition: { ...definition, locationId: otherCompanyId } }),
  }), { statusCode: 404 });
  await assert.rejects(call("POST", path, input, office, { readPublished: async () => null }), { statusCode: 404 });
  for (const returned of [[], [{ ...catalog, uom_code: "qt" }], [{ ...catalog, decimal_scale: 0 }]]) {
    await assert.rejects(call("POST", path, input, office, { loadParts: async () => returned }), { statusCode: 422 });
  }
  await assert.rejects(call("POST", path, input, office, { findLabor: async () => null }), { statusCode: 422 });
  await assert.rejects(call("POST", path, input, office, {
    findLabor: async () => ({ id: productId, name: "Each labor", uomCode: "ea" }),
  }), { statusCode: 422 });
  await assert.rejects(call("POST", path, { ...input, unitId: "spoof" }, office), { statusCode: 400 });
});

test("preset drafts have at most 18 rows with unique stable IDs and valid part quantities", async () => {
  const create = () => assert.fail("Invalid draft reached persistence");
  const admin = context("admin");
  for (const parts of [Array(19).fill(definition.parts[0]), Array(2).fill(definition.parts[0]),
    [{ ...definition.parts[0], uomCode: "ea" }], [{ ...definition.parts[0], quantity: true }]]) {
    await assert.rejects(call("POST", adminPath, { companyId, definition: { ...definition, parts } }, admin, { create }), { statusCode: 400 });
  }
});

test("the existing default company can manage presets without bypassing company authorization", async () => {
  const legacyCompanyId = "00000000-0000-0000-0000-000000000001";
  const admin = context("admin", {
    companyIds: new Set([legacyCompanyId]),
    companyRoles: new Map([[legacyCompanyId, "admin"]]),
  });
  const dependencies = {
    listAdmin: async (input) => { assert.deepEqual(input, { companyId: legacyCompanyId }); return []; },
    create: async (input) => { assert.equal(input.companyId, legacyCompanyId); return draft; },
  };
  assert.equal((await call("GET", `${adminPath}?companyId=${legacyCompanyId}`, null, admin, dependencies)).status, 200);
  assert.equal((await call("POST", adminPath, { companyId: legacyCompanyId, definition: { ...definition, locationId: null } }, admin, dependencies)).status, 201);
  await assert.rejects(call("GET", `${adminPath}?companyId=${legacyCompanyId}`, null, context("admin"), dependencies), { statusCode: 404 });
  await assert.rejects(call("GET", `${adminPath}?companyId=not-a-company`, null, admin, dependencies), { statusCode: 400 });
});
