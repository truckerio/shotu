import assert from "node:assert/strict";
import test from "node:test";
import { servicePresetEditorDefinition, servicePresetEditorValues } from "./service-preset-editor-model.js";

const version = {
  definition: {
    schemaVersion: 1,
    label: " Oil service ",
    instructions: " Replace oil ",
    locationId: null,
    unitType: "Truck",
    variant: " Engine A ",
    labor: { productId: "product-1", quantity: 1.5 },
    parts: [{ id: "line-1", catalogPartId: "part-1", quantity: 3.25, uomCode: "gal" }],
  },
  catalogLabels: {
    labor: { productId: "product-1", name: "Shop labor", uomCode: "hr" },
    parts: [{ id: "line-1", partNumber: "OIL-1" }],
  },
};

test("the admin editor restores catalog labels and serializes only canonical IDs, quantities, and own units", () => {
  const values = servicePresetEditorValues(version);
  assert.equal(values.labor.product.name, "Shop labor");
  assert.equal(values.parts[0].partNumber, "OIL-1");
  assert.deepEqual(servicePresetEditorDefinition(values), {
    ...version.definition,
    label: "Oil service",
    instructions: "Replace oil",
    variant: "Engine A",
  });
});

test("a preset can be saved without optional rows, and invalid catalog quantities do not serialize", () => {
  assert.throws(() => servicePresetEditorDefinition(servicePresetEditorValues()), /preset name/);
  const values = servicePresetEditorValues(version);
  assert.throws(() => servicePresetEditorDefinition({ ...values, labor: { ...values.labor, product: { uomCode: "ea" } } }), /labor product/);
  assert.throws(() => servicePresetEditorDefinition({ ...values, parts: [{ ...values.parts[0], quantity: "1.00001" }] }), /row 1/);
  assert.equal(servicePresetEditorDefinition({ ...values, labor: null, parts: [] }).labor, null);
});
