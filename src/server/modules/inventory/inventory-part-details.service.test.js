import assert from "node:assert/strict";
import test from "node:test";
import { createInventoryPart, updateInventoryPart } from "./inventory-part-details.service.js";

const officeContext = { actor: { id: "11111111-1111-4111-8111-111111111111", role: "office" }, companyIds: new Set(["22222222-2222-4222-8222-222222222222"]) };
const context = { ...officeContext, actor: { ...officeContext.actor, role: "admin" } };
const input = { expectedVersion: 2, description: "Air valve", partNumber: "A-1", manufacturer: "Bendix", category: "Air", barcode: "123", uomCode: "ea", taxCategoryCode: "replacement_part", referenceNumbers: [" BW-1 "] };

test("part edit forwards only authenticated company and normalized strict input", async () => {
  let received;
  const part = await updateInventoryPart("33333333-3333-4333-8333-333333333333", input, context, { updatePart: async (value) => { received = value; return { kind: "updated", part: { version: 3 } }; } });
  assert.equal(part.version, 3);
  assert.deepEqual(received.companyIds, ["22222222-2222-4222-8222-222222222222"]);
  assert.equal(received.uomCode, "ea");
  assert.equal(received.taxCategoryCode, "replacement_part");
  assert.deepEqual(received.referenceNumbers, ["BW-1"]);
});

test("catalog tax category accepts reviewed values or an explicit unset and rejects unknown values", async () => {
  for (const taxCategoryCode of ["replacement_part", "ordinary_repair_labor", "fabrication_labor", "core_charge", "shop_supply", "fee", "other_review", null]) {
    let received;
    await updateInventoryPart("33333333-3333-4333-8333-333333333333", { ...input, taxCategoryCode,
      ...(["ordinary_repair_labor", "fabrication_labor"].includes(taxCategoryCode) ? { trackingMode: "no_stock" } : {}) }, context, {
      updatePart: async (value) => { received = value; return { kind: "updated", part: { version: 3 } }; },
    });
    assert.equal(received.taxCategoryCode, taxCategoryCode);
  }
  await assert.rejects(() => updateInventoryPart("33333333-3333-4333-8333-333333333333", {
    ...input, taxCategoryCode: "taxable",
  }, context, { updatePart: async () => assert.fail("invalid category reached repository") }));
  let omitted;
  const { taxCategoryCode: _taxCategoryCode, ...legacyInput } = input;
  await updateInventoryPart("33333333-3333-4333-8333-333333333333", legacyInput, context, {
    updatePart: async (value) => { omitted = value; return { kind: "updated", part: { version: 3 } }; },
  });
  assert.equal(omitted.taxCategoryCode, undefined);
});

test("part edit maps stale, identity, provider, unit and hidden tenant failures", async () => {
  for (const [kind, code, status] of [["stale", "INVENTORY_PART_STALE", 409], ["identity_conflict", "INVENTORY_PART_IDENTITY_CONFLICT", 409], ["provider_managed", "INVENTORY_PART_FIELD_PROVIDER_MANAGED", 422], ["uom_locked", "INVENTORY_PART_UOM_LOCKED", 422], ["uom_incompatible", "INVENTORY_PART_UOM_INCOMPATIBLE", 422], ["not_found", "inventory_not_found", 404]]) {
    await assert.rejects(() => updateInventoryPart("33333333-3333-4333-8333-333333333333", input, context, { updatePart: async () => ({ kind }) }), (error) => error.code === code && error.statusCode === status);
  }
});

test("part edit rejects incomplete and excessive references", async () => {
  await assert.rejects(() => updateInventoryPart("33333333-3333-4333-8333-333333333333", { ...input, description: "" }, context));
  await assert.rejects(() => updateInventoryPart("33333333-3333-4333-8333-333333333333", { ...input, referenceNumbers: Array(21).fill("x") }, context));
});

test("part edit rejects unknown unit codes before repository access", async () => {
  let called = false;
  await assert.rejects(() => updateInventoryPart("33333333-3333-4333-8333-333333333333", { ...input, uomCode: "unknown" }, context, { updatePart: async () => { called = true; } }));
  assert.equal(called, false);
});

test("catalog tracking accepts no-stock entries and requires it for time units", async () => {
  let createInput;
  const dependencies = {
    findLocation: async () => ({ company_id: "22222222-2222-4222-8222-222222222222" }),
    createPart: async (value) => { createInput = value; return { kind: "created", part: { id: "part-1" } }; },
  };
  const createContext = { ...context, locationIds: new Set(["44444444-4444-4444-8444-444444444444"]), companyRoles: new Map([["22222222-2222-4222-8222-222222222222", "admin"]]) };
  await createInventoryPart({
    locationId: "44444444-4444-4444-8444-444444444444", description: "Diagnostic labor", partNumber: "LABOR-1",
    uomCode: "hr", trackingMode: "no_stock", taxCategoryCode: "ordinary_repair_labor",
  }, createContext, dependencies);
  assert.equal(createInput.trackingMode, "no_stock");
  assert.equal(createInput.taxCategoryCode, "ordinary_repair_labor");
  await assert.rejects(() => createInventoryPart({
    locationId: "44444444-4444-4444-8444-444444444444", description: "Invalid labor", partNumber: "LABOR-2",
    uomCode: "hr", trackingMode: "quantity",
  }, createContext, { ...dependencies, createPart: async () => assert.fail("invalid time tracking reached repository") }));
  await assert.rejects(() => updateInventoryPart("33333333-3333-4333-8333-333333333333", {
    ...input, uomCode: "hr", trackingMode: "serialized",
  }, context, { updatePart: async () => assert.fail("invalid time tracking reached repository") }));
  await assert.rejects(() => updateInventoryPart("33333333-3333-4333-8333-333333333333", {
    ...input, trackingMode: "quantity", taxCategoryCode: "ordinary_repair_labor",
  }, context, { updatePart: async () => assert.fail("stocked labor tax category reached repository") }));
});

test("part creation leaves tax review unset for Office and reserves classification for Admin", async () => {
  const locationId = "44444444-4444-4444-8444-444444444444";
  const office = { ...officeContext, locationIds: new Set([locationId]), companyRoles: new Map([["22222222-2222-4222-8222-222222222222", "office"]]) };
  const dependencies = { findLocation: async () => ({ id: locationId, company_id: "22222222-2222-4222-8222-222222222222" }), createPart: async () => ({ kind: "created", part: { id: "part" } }) };
  assert.equal((await createInventoryPart({ locationId, description: "Unset", partNumber: "UNSET", uomCode: "ea" }, office, dependencies)).id, "part");
  await assert.rejects(createInventoryPart({ locationId, description: "Classified", partNumber: "SET", uomCode: "ea", taxCategoryCode: "replacement_part" }, office, dependencies),
    (error) => error.statusCode === 403 && error.code === "INVENTORY_PART_TAX_CATEGORY_FORBIDDEN");
});

test("catalog tracking maps database time-policy conflicts", async () => {
  await assert.rejects(
    () => updateInventoryPart("33333333-3333-4333-8333-333333333333", { ...input, trackingMode: "no_stock" }, context, { updatePart: async () => ({ kind: "tracking_uom_conflict" }) }),
    (error) => error.code === "INVENTORY_PART_TRACKING_UOM_CONFLICT" && error.statusCode === 422,
  );
});

test("part edit is Admin-only because catalog changes affect every location", async () => {
  let called = false;
  await assert.rejects(
    () => updateInventoryPart("33333333-3333-4333-8333-333333333333", input, officeContext, { updatePart: async () => { called = true; } }),
    (error) => error.code === "INVENTORY_PART_FORBIDDEN" && error.statusCode === 403,
  );
  assert.equal(called, false);
});

test("part create derives company from an authorized location and creates catalog only", async () => {
  let locationScope;
  let createInput;
  const part = await createInventoryPart({
    locationId: "44444444-4444-4444-8444-444444444444", description: "Air valve", partNumber: "A-1", uomCode: "ea", referenceNumbers: ["ODOO-A1"],
  }, { ...officeContext, locationIds: new Set(["44444444-4444-4444-8444-444444444444"]) }, {
    findLocation: async (value) => { locationScope = value; return { company_id: "22222222-2222-4222-8222-222222222222" }; },
    createPart: async (value) => { createInput = value; return { kind: "created", part: { id: "part-1" } }; },
  });
  assert.equal(part.id, "part-1");
  assert.deepEqual(locationScope.companyIds, ["22222222-2222-4222-8222-222222222222"]);
  assert.deepEqual(locationScope.locationIds, ["44444444-4444-4444-8444-444444444444"]);
  assert.equal(createInput.companyId, "22222222-2222-4222-8222-222222222222");
  assert.deepEqual(createInput.referenceNumbers, ["ODOO-A1"]);
});

test("part create hides unauthorized locations and maps identity conflicts", async () => {
  const createInput = { locationId: "44444444-4444-4444-8444-444444444444", description: "Air valve", partNumber: "A-1", uomCode: "ea" };
  await assert.rejects(() => createInventoryPart(createInput, officeContext, { findLocation: async () => null }), (error) => error.code === "inventory_not_found" && error.statusCode === 404);
  await assert.rejects(
    () => createInventoryPart(createInput, { ...officeContext, locationIds: new Set([createInput.locationId]) }, { findLocation: async () => ({ company_id: "22222222-2222-4222-8222-222222222222" }), createPart: async () => ({ kind: "identity_conflict" }) }),
    (error) => error.code === "INVENTORY_PART_IDENTITY_CONFLICT" && error.statusCode === 409,
  );
});
