import assert from "node:assert/strict";
import test from "node:test";
import { noStockUsedPartDraft } from "../used-parts-model.js";
import {
  catalogAvailabilityText,
  catalogInventoryContextText,
  catalogInventoryIsLow,
  catalogInventoryText,
  catalogPartDetails,
  normalizeCatalogPart,
  normalizeCatalogResponse,
  repairOrderAfterCatalogSelection,
  quantityAfterCatalogSelection,
} from "./catalog-parts-model.js";

test("catalog unit owns quantity interpretation without converting or inventing quantities", () => {
  assert.equal(quantityAfterCatalogSelection("2.5", "gal", "l"), "");
  assert.equal(quantityAfterCatalogSelection("2.5", "gal", "pc"), "");
  assert.equal(quantityAfterCatalogSelection("2.5", "gal", "gal"), "2.5");
  assert.equal(quantityAfterCatalogSelection("", "pc", "pc"), "");
  assert.equal(quantityAfterCatalogSelection("2", "pc", "pc"), "2");
});

test("catalog selection uses the canonical master unit instead of a display preference", () => {
  assert.equal(normalizeCatalogPart({ id: "part", partNumber: "FILTER", uomCode: "pc", canonicalUomCode: "ea" }).uomCode, "ea");
});

test("catalog matches inherit their inventory unit when the catalog row omits it", () => {
  assert.equal(normalizeCatalogPart({
    id: "part-1",
    partNumber: "OIL-1",
    inventory: { available: 4, uomCode: "qt" },
  }).uomCode, "qt");
});

test("no-stock catalog results retain their exact unit through the saved Workorder draft", () => {
  for (const uomCode of ["ea", "hr"]) {
    const part = normalizeCatalogPart({
      id: "22222222-2222-4222-8222-222222222222",
      partNumber: "NOSTOCK001",
      trackingMode: "no_stock",
      uomCode,
      inventory: null,
    });
    const draft = noStockUsedPartDraft(part);
    assert.equal(part.trackingMode, "no_stock");
    assert.equal(part.uomCode, uomCode);
    assert.equal(draft.catalogPartId, part.id);
    assert.equal(draft.trackingMode, "no_stock");
    assert.equal(draft.uomCode, uomCode);
    assert.equal(catalogAvailabilityText(part), "No stock tracking");
    assert.equal(catalogInventoryText(part), "No stock tracking");
    assert.equal(catalogInventoryIsLow(part), false);
    assert.equal(catalogInventoryContextText(part), "");
  }
});

test("normalizes catalog and location inventory without leaking API shape", () => {
  const result = normalizeCatalogResponse({
    catalogAvailable: true,
    items: [{
      catalogPartId: "part-1",
      normalizedPartNumber: "LF14000NN",
      name: "Oil filter",
      unit: "EA",
      trackingMode: "measured_bulk",
      decimalScale: 2,
      version: 7,
      providerManaged: true,
      referenceNumbers: ["ALT-1"],
      inventory: [{ id: "zero", quantityAvailable: 0 }, {
        id: "stock-1",
        locationId: "chino",
        locationName: "Chino",
        quantityAvailable: "6",
        bin: "A-12",
      }],
    }],
  });

  assert.equal(result.items[0].id, "part-1");
  assert.equal(result.items[0].partNumber, "LF14000NN");
  assert.equal(result.items[0].inventory.itemId, "stock-1");
  assert.equal(result.items[0].inventory.available, 6);
  assert.equal(result.items[0].inventory.lowStock, false);
  assert.equal(result.items[0].trackingMode, "measured_bulk");
  assert.equal(result.items[0].decimalScale, 2);
  assert.equal(result.items[0].version, 7);
  assert.equal(result.items[0].providerManaged, true);
  assert.deepEqual(result.items[0].referenceNumbers, ["ALT-1"]);
  assert.equal(catalogInventoryText(result.items[0]), "6 pc available at Chino · Bin A-12");
  assert.equal(catalogAvailabilityText(result.items[0]), "6 pc");
  assert.equal(catalogInventoryContextText(result.items[0]), "A-12");
  assert.equal(catalogInventoryIsLow(result.items[0]), false);
});

test("catalog availability uses replenishment alerts and zero stock as low-stock evidence", () => {
  const alerted = normalizeCatalogPart({
    id: "part-low",
    partNumber: "LOW-1",
    uomCode: "ea",
    inventory: { available: 2, lowStock: true, locationName: "Chino" },
  });
  const empty = normalizeCatalogPart({ id: "part-empty", partNumber: "EMPTY-1", uomCode: "ea" });

  assert.equal(catalogAvailabilityText(alerted), "2 pc");
  assert.equal(catalogInventoryIsLow(alerted), true);
  assert.equal(catalogInventoryIsLow(empty), true);
  assert.equal(catalogInventoryContextText(empty), "");
});

test("distinguishes an empty company catalog from a query with no matches", () => {
  assert.deepEqual(normalizeCatalogResponse({ catalogAvailable: false, items: [] }), {
    catalogAvailable: false,
    items: [],
  });
  assert.deepEqual(normalizeCatalogResponse({ catalogAvailable: true, items: [] }), {
    catalogAvailable: true,
    items: [],
  });
});

test("catalog description fills only a blank repair order", () => {
  const catalogPart = { description: "  Oil filter, full-flow spin-on  " };

  assert.equal(repairOrderAfterCatalogSelection("", catalogPart), "Oil filter, full-flow spin-on");
  assert.equal(repairOrderAfterCatalogSelection("Install and inspect for leaks", catalogPart), "Install and inspect for leaks");
  assert.equal(repairOrderAfterCatalogSelection("", {}), "");
});

test("catalog description autofill respects the used-parts payload limit", () => {
  assert.equal(repairOrderAfterCatalogSelection("", { description: "x".repeat(2100) }).length, 2000);
});

test("master matching uses a neutral catalog fallback instead of operational stock wording", () => {
  const text = (key) => ({
    "parts.ourInventoryPart": "Our inventory part",
    "parts.masterCatalogPart": "Master catalog part",
  })[key];
  assert.equal(catalogPartDetails({}, text), "Our inventory part");
  assert.equal(catalogPartDetails({}, text, "master_match"), "Master catalog part");
});


test("reselecting the same catalog part preserves an explicitly cleared repair order", () => {
  const catalogPart = { id: "part-1", description: "Oil filter" };
  assert.equal(repairOrderAfterCatalogSelection("", catalogPart, "part-1"), "");
  assert.equal(repairOrderAfterCatalogSelection("", catalogPart, "part-2"), "Oil filter");
});
