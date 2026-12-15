import test from "node:test";
import assert from "node:assert/strict";
import { purchaseHighlights } from "./purchase-highlights.js";
test("ranks receipt evidence without mixing currencies or units and identifies PO creator", () => {
  const rows = [
    {
      purchase_order_id: "a",
      order_number: "PO1",
      catalog_part_id: "p",
      part_number: "Tire",
      supplier_id: "s",
      supplier_name: "Vendor",
      purchaser_id: "u",
      purchaser_name: "Sam",
      usable_quantity: "2",
      uom_code: "ea",
      currency: "USD",
      unit_cost: "3.005",
    },
    {
      purchase_order_id: "b",
      order_number: "PO2",
      catalog_part_id: "q",
      part_number: "Oil",
      supplier_id: "t",
      supplier_name: "Other",
      usable_quantity: "5",
      uom_code: "gal",
      currency: "CAD",
      unit_cost: "2",
    },
  ];
  const facts = purchaseHighlights(rows);
  assert.ok(
    facts.some(
      (x) =>
        x.label === "Largest PO · known value" &&
        x.name === "PO1" &&
        x.value === "6.01" &&
        x.currency === "USD",
    ),
  );
  assert.ok(
    facts.some(
      (x) =>
        x.label === "Most purchased part" &&
        x.name === "Oil" &&
        x.value === "5" &&
        x.unit === "gal",
    ),
  );
  assert.ok(
    facts.some((x) => x.label === "PO creator · PO1" && x.name === "Sam"),
  );
});

test("ties use a stable representative, known amounts round per line and quantity results omit costs", () => {
  const base = {
    purchase_order_id: "po",
    order_number: "PO",
    purchaser_name: "Office",
    usable_quantity: "1",
    unit_cost: "0.005",
    currency: "USD",
    uom_code: "ea",
  };
  const rows = ["B", "A"].map((part_number) => ({ ...base, part_number }));
  assert.deepEqual(purchaseHighlights(rows, { quantityOnly: true }), [
    { label: "Most purchased part (tie)", name: "A", value: "1", unit: "ea" },
  ]);
  assert.equal(purchaseHighlights(rows)[0].value, "0.02");
  assert.deepEqual(
    purchaseHighlights(rows),
    purchaseHighlights([...rows].reverse()),
  );
  assert.deepEqual(purchaseHighlights([{ ...base, unit_cost: null }]), []);
});
