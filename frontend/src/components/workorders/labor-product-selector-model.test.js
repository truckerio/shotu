import assert from "node:assert/strict";
import test from "node:test";
import {
  createLaborProductPayload,
  laborProductLabel,
  laborProviderPriceLabel,
  laborProductSelectionPatch,
  localLaborProductValue,
  normalizeLaborProductsResponse,
  orderedLaborProducts,
  productMatchesValue,
} from "./labor-product-selector-model.js";

test("normalizes only usable local labor products and capability flags", () => {
  assert.deepEqual(normalizeLaborProductsResponse({
    canCreate: 1,
    canPin: true,
    items: [{ id: "labor-1", name: " Shop labor ", code: " LAB ", uomCode: "ea", pinned: true }, { id: "", name: "Ignore" }],
  }), {
    canCreate: true,
    canPin: true,
    canEditTax: false,
    items: [{ id: "labor-1", name: "Shop labor", code: "LAB", uomCode: "ea", taxCategoryCode: "", version: 0, pinned: true }],
  });
});

test("normalizes and labels Odoo labor selling price without copying it into workorder selection", () => {
  const item = normalizeLaborProductsResponse({ items: [{ id: "labor-1", name: "Shop labor", odooPricing: { selling: { status: "known", amount: "125.0000", currency: "usd" }, internal: { status: "unknown" } } }] }).items[0];
  assert.equal(item.odooPricing.selling.currency, "USD");
  assert.match(laborProviderPriceLabel(item), /Odoo selling.*125/);
  assert.equal(localLaborProductValue(item).odooPricing, undefined);
  assert.match(laborProviderPriceLabel({ ...item, uomCode: "ea" }), /\/ service$/);
});

test("places pins first without making them mandatory selection rows", () => {
  const ordered = orderedLaborProducts([
    { id: "2", name: "Zulu", code: "", pinned: false },
    { id: "3", name: "Beta", code: "", pinned: true },
    { id: "1", name: "Alpha", code: "", pinned: true },
  ]);
  assert.deepEqual(ordered.map((item) => item.id), ["1", "3", "2"]);
});

test("local selection preserves the product id while legacy values remain displayable", () => {
  const value = localLaborProductValue({ id: "labor-1", name: "Shop labor", code: "LAB" });
  assert.deepEqual(value, { productId: "labor-1", externalId: "", name: "Shop labor", code: "LAB", uomCode: "hr" });
  assert.equal(productMatchesValue({ id: "labor-1" }, value), true);
  assert.equal(productMatchesValue({ id: "labor-2" }, { externalId: "old" }), false);
  assert.equal(laborProductLabel({ externalId: "old", name: "Legacy labor", code: "L-1" }), "[L-1] Legacy labor");
  assert.equal(laborProductLabel(null), "Labor hours");
});

test("create payload trims optional values and rejects missing local context", () => {
  assert.deepEqual(createLaborProductPayload({ locationId: " loc-1 ", name: " Shop labor ", code: " LAB " }), {
    locationId: "loc-1", name: "Shop labor", code: "LAB", uomCode: "hr",
  });
  assert.equal(createLaborProductPayload({ locationId: "loc-1", name: "Inspection", uomCode: "ea" }).uomCode, "ea");
  assert.equal(createLaborProductPayload({ locationId: "loc-1", name: " " }), null);
});


test("labor description survives creation payload, response, and selected snapshot", () => {
  const payload = createLaborProductPayload({ locationId: "loc-1", name: "Diagnostics", description: "  Inspect wiring and replace sensor  " });
  assert.equal(payload.description, "Inspect wiring and replace sensor");
  const response = normalizeLaborProductsResponse({ items: [{ id: "labor-1", ...payload }] });
  const selected = localLaborProductValue(response.items[0]);
  assert.equal(selected.description, "Inspect wiring and replace sensor");
});


test("labour selection seeds only blank repair text and never overwrites user edits", () => {
  const product = { productId: "labor-1", description: "Inspect wiring" };
  assert.deepEqual(laborProductSelectionPatch({ workPerformed: "" }, product), { laborProduct: product, workPerformed: "Inspect wiring" });
  assert.deepEqual(laborProductSelectionPatch({ workPerformed: "Custom repair  " }, product), { laborProduct: product });
  assert.deepEqual(laborProductSelectionPatch({ workPerformed: "" }, null), { laborProduct: null });
});


test("reselecting labour preserves a cleared Repair order while new selections get their own default", () => {
  const product = { productId: "labor-1", description: "Inspect wiring" };
  const form = { laborProduct: product, workPerformed: "" };
  assert.deepEqual(laborProductSelectionPatch(form, product), { laborProduct: product });
  const next = { productId: "labor-2", description: "Replace sensor" };
  assert.deepEqual(laborProductSelectionPatch(form, next), { laborProduct: next, workPerformed: "Replace sensor" });
});

test("switching hourly labor to a flat service clears quantity and price choices", () => {
  const oldProduct = { productId: "labor-1", uomCode: "hr" };
  const flatProduct = localLaborProductValue({ id: "labor-2", name: "Inspection", uomCode: "ea" });
  assert.deepEqual(laborProductSelectionPatch({
    laborProduct: oldProduct, laborHours: "2.5", laborPriceSelection: "selling_price", laborCustomUnitPrice: "150", workPerformed: "Custom note",
  }, flatProduct), {
    laborProduct: flatProduct, laborHours: "", laborPriceSelection: "", laborCustomUnitPrice: "",
  });
  assert.equal(flatProduct.uomCode, "ea");
});


test("labor creation omits unauthorized classification and preserves an explicit reviewed category", () => {
  const input={locationId:"loc-1",name:"Diagnostics"};
  assert.equal(Object.hasOwn(createLaborProductPayload(input),"taxCategoryCode"),false);
  assert.equal(Object.hasOwn(createLaborProductPayload({...input,taxCategoryCode:undefined}),"taxCategoryCode"),false);
  assert.equal(createLaborProductPayload({...input,taxCategoryCode:null}).taxCategoryCode,null);
  assert.equal(createLaborProductPayload({...input,taxCategoryCode:"ordinary_repair_labor"}).taxCategoryCode,"ordinary_repair_labor");
  const result=normalizeLaborProductsResponse({canEditTax:true,items:[{id:"labor-1",name:"Repair",taxCategoryCode:"ordinary_repair_labor",version:4}]});
  assert.equal(result.canEditTax,true);assert.equal(result.items[0].taxCategoryCode,"ordinary_repair_labor");assert.equal(result.items[0].version,4);
});
