import assert from "node:assert/strict";
import test from "node:test";
import {
  CREATE_WORKORDER_FIELD_IDS,
  createWorkorderSummaryErrors,
  validateCreateWorkorder,
} from "./create-workorder-validation.js";

test("create validation reports every required workorder field", () => {
  assert.deepEqual(Object.keys(validateCreateWorkorder({})), [
    "locationId",
    "unitNo",
    "customerCompanyName",
    "mechanicConcern",
  ]);
});

test("create validation accepts trimmed required values", () => {
  assert.deepEqual(validateCreateWorkorder({
    locationId: "location-1",
    unitNo: " G2021 ",
    customerCompanyName: " Long Haul ",
    mechanicConcern: " Inspect brakes ",
  }), {});
});

test("mechanic create permits both fleet and customer intake", () => {
  const form = {
    locationId: "location-1",
    unitNo: "G2021",
    mechanicConcern: "Inspect brakes",
    customerCompanyName: "   ",
  };
  assert.deepEqual(validateCreateWorkorder(form, { actorRole: "mechanic" }), {});
  assert.deepEqual(validateCreateWorkorder({ ...form, customerCompanyName: "Fleet customer" }, { actorRole: "mechanic" }), {});
  for (const actorRole of ["office", "admin"]) {
    assert.match(validateCreateWorkorder(form, { actorRole }).customerCompanyName, /Enter the company/);
    assert.equal(validateCreateWorkorder({ ...form, customerCompanyName: "Fleet customer" }, { actorRole }).customerCompanyName, undefined);
  }
});

test("create validation rejects invalid part quantities and accepts measured units", () => {
  const required = {
    locationId: "location-1",
    unitNo: "G2021",
    customerCompanyName: "Long Haul",
    mechanicConcern: "Inspect brakes",
  };
  assert.match(validateCreateWorkorder({
    ...required,
    parts: [{ partNo: "FILTER", qty: "1.5", uomCode: "ea" }],
  }).parts, /valid quantity and unit/i);
  assert.equal(validateCreateWorkorder({
    ...required,
    parts: [{ partNo: "OIL", qty: "1.5", uomCode: "gal" }],
  }).parts, undefined);
});

test("create validation summary targets the rendered controls", () => {
  const errors = validateCreateWorkorder({});
  const summary = createWorkorderSummaryErrors(errors);

  assert.deepEqual(
    Object.fromEntries(summary.map((error) => [error.key, error.id])),
    Object.fromEntries(Object.keys(errors).map((key) => [key, CREATE_WORKORDER_FIELD_IDS[key]])),
  );
});

test("parts validation targets the compact editor anchor", () => {
  assert.equal(CREATE_WORKORDER_FIELD_IDS.parts, "create-known-parts-editor");
});

test("quotation validates catalog quantities without requiring stock while inventory mode requires it", () => {
  const form = {
    locationId: "repair-location-1",
    unitNo: "T-1",
    customerCompanyName: "A fleet",
    mechanicConcern: "Planned maintenance",
    parts: [
      { catalogPartId: "serialized-part", partNo: "TIRE", qty: "2", uomCode: "ea", trackingMode: "serialized", serializationRequired: true },
      { catalogPartId: "bulk-part", partNo: "OIL", qty: "3.5", uomCode: "gal", trackingMode: "measured_bulk" },
    ],
  };
  assert.deepEqual(validateCreateWorkorder(form, { actorRole: "office" }), {});
  assert.deepEqual(validateCreateWorkorder(form, { actorRole: "admin" }), {});
  assert.match(validateCreateWorkorder({ ...form, pricingMode: "inventory" }, { actorRole: "office" }).parts, /exact serial/);
  assert.match(validateCreateWorkorder(form, { actorRole: "mechanic" }).parts, /exact serial/);
  assert.match(validateCreateWorkorder({ ...form, parts: [{ ...form.parts[0], qty: "2.5" }] }, { actorRole: "office" }).parts, /valid quantity/);
});
