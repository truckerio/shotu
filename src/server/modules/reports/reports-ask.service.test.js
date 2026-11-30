import test from "node:test";
import assert from "node:assert/strict";
import { askReport, reportAskServiceInternals } from "./reports-ask.service.js";

const companyId = "10000000-0000-4000-8000-000000000001";
const locationId = "20000000-0000-4000-8000-000000000001";
const definition = { version: 1, companyId, locationIds: [locationId], period: { from: "2026-01-01", to: "2026-01-31", dateBasis: "received_at" }, timezone: "America/Los_Angeles", filters: {}, page: 2, pageSize: 50, kind: "received_purchase_lines", sort: "newest" };
const scope = { companyId, locationIds: [locationId], locations: [{ id: locationId, name: "Chino" }] };
const baseInterpretation = { intent: "received_purchase_trend", period: { preset: "last_month" }, entitySearch: [], clarification: null };
const deps = (interpret, extras = {}) => ({ authorizeDefinition: async () => ({ definition, scope }), interpret: async () => interpret, run: async (next) => ({ definition: next, rows: [] }), now: () => new Date("2026-03-01T07:30:00Z"), ...extras });

test("refines a report with timezone calendar dates and preserves authorized scope", async () => {
  const result = await askReport({ question: "trend last month", definition }, { actor: { id: "a" } }, deps(baseInterpretation));
  assert.equal(result.state, "complete");
  assert.deepEqual(result.definition.period, { from: "2026-01-01", to: "2026-01-31", dateBasis: "received_at" });
  assert.deepEqual(result.definition.locationIds, [locationId]);
  assert.equal(result.definition.page, 1);
});

test("does not guess an ambiguous supplier or unsupported truck scope", async () => {
  const supplier = { ...baseInterpretation, entitySearch: [{ kind: "supplier", text: "Fleet" }] };
  const supplierA = "70000000-0000-4000-8000-000000000001";
  const supplierB = "70000000-0000-4000-8000-000000000002";
  const ambiguous = await askReport({ question: "Fleet supplier", definition }, {}, deps(supplier, { resolveEntities: async () => [{ kind: "supplier", text: "Fleet", choices: [{ id: supplierA, label: "Fleet A" }, { id: supplierB, label: "Fleet B" }], overflow: false }] }));
  assert.equal(ambiguous.state, "needs_clarification");
  assert.equal(ambiguous.clarification.choices.length, 2);
  assert.equal(ambiguous.clarification.choices[0].definition.kind, "received_purchase_trend");
  assert.equal(ambiguous.clarification.choices[0].definition.filters.supplierId, supplierA);
  assert.deepEqual(ambiguous.clarification.choices[0].definition.period, { from: "2026-01-01", to: "2026-01-31", dateBasis: "received_at" });
  assert.deepEqual(ambiguous.clarification.choices[0].definition.locationIds, [locationId]);
  assert.equal(ambiguous.clarification.choices[0].definition.companyId, companyId);
  const truck = { ...baseInterpretation, entitySearch: [{ kind: "truck", text: "G2025" }] };
  const unsupported = await askReport({ question: "G2025", definition }, {}, deps(truck, { resolveEntities: async () => [{ kind: "truck", text: "G2025", choices: [], unsupported: true }] }));
  assert.match(unsupported.clarification.message, /do not support truck-specific/);
});

test("part-price ambiguity choices retain other unique filters and produce runnable definitions", async () => {
  const partA = "90000000-0000-4000-8000-000000000001";
  const partB = "90000000-0000-4000-8000-000000000002";
  const supplierId = "70000000-0000-4000-8000-000000000001";
  const interpretation = { ...baseInterpretation, intent: "part_price_history", entitySearch: [{ kind: "part", text: "filter" }, { kind: "supplier", text: "Parts Co" }] };
  const result = await askReport({ question: "filter prices from Parts Co", definition }, {}, deps(interpretation, {
    resolveEntities: async () => [
      { kind: "part", text: "filter", choices: [{ id: partA, label: "Filter A" }, { id: partB, label: "Filter B" }], overflow: false },
      { kind: "supplier", text: "Parts Co", choices: [{ id: supplierId, label: "Parts Co" }], overflow: false },
    ],
  }));
  assert.equal(result.state, "needs_clarification");
  assert.equal(result.clarification.choices.length, 2);
  assert.equal(result.clarification.choices[1].definition.kind, "part_price_history");
  assert.equal(result.clarification.choices[1].definition.filters.catalogPartId, partB);
  assert.equal(result.clarification.choices[1].definition.filters.supplierId, supplierId);
  assert.deepEqual(result.clarification.choices[1].definition.locationIds, [locationId]);
});

test("multiple ambiguities never return a partially runnable definition", async () => {
  const interpretation = { ...baseInterpretation, entitySearch: [{ kind: "part", text: "filter" }, { kind: "supplier", text: "fleet" }] };
  const result = await askReport({ question: "filter from fleet", definition }, {}, deps(interpretation, {
    resolveEntities: async () => [
      { kind: "part", text: "filter", choices: [{ id: "90000000-0000-4000-8000-000000000001", label: "Filter A" }, { id: "90000000-0000-4000-8000-000000000002", label: "Filter B" }], overflow: false },
      { kind: "supplier", text: "fleet", choices: [{ id: "70000000-0000-4000-8000-000000000001", label: "Fleet A" }, { id: "70000000-0000-4000-8000-000000000002", label: "Fleet B" }], overflow: false },
    ],
  }));
  assert.equal(result.state, "needs_clarification");
  assert.deepEqual(result.clarification.choices, []);
  assert.match(result.clarification.message, /More than one/);
});

test("an ambiguity does not expose runnable choices when another required filter is missing", async () => {
  const interpretation = { ...baseInterpretation, intent: "expensive_received_purchases", minUnitPrice: "100", entitySearch: [{ kind: "supplier", text: "fleet" }] };
  const result = await askReport({ question: "expensive fleet purchases", definition }, {}, deps(interpretation, {
    resolveEntities: async () => [{ kind: "supplier", text: "fleet", choices: [
      { id: "70000000-0000-4000-8000-000000000001", label: "Fleet A" },
      { id: "70000000-0000-4000-8000-000000000002", label: "Fleet B" },
    ], overflow: false }],
  }));
  assert.equal(result.state, "needs_clarification");
  assert.deepEqual(result.clarification.choices, []);
  assert.match(result.clarification.message, /remaining required report filters/);
});

test("requires an exact part and currency-qualified expensive threshold", async () => {
  const history = await askReport({ question: "part prices", definition }, {}, deps({ ...baseInterpretation, intent: "part_price_history" }));
  assert.match(history.clarification.message, /exact catalog part/);
  const expensive = await askReport({ question: "expensive", definition }, {}, deps({ ...baseInterpretation, intent: "expensive_received_purchases", minUnitPrice: "100" }));
  assert.match(expensive.clarification.message, /currency/);
});

test("does not display arbitrary provider clarification prose as a financial answer", async () => {
  const result = await askReport({ question: "How much did we spend?", definition }, {}, deps({ ...baseInterpretation, clarification: "You spent $999,999." }));
  assert.equal(result.state, "needs_clarification");
  assert.equal(result.clarification.message.includes("999,999"), false);
  assert.match(result.clarification.message, /Complete spending/);
});

test("distinct uniquely resolved entities of the same scalar kind require clarification", () => {
  const cases = [
    ["supplier", "70000000-0000-4000-8000-000000000001", "70000000-0000-4000-8000-000000000002"],
    ["part", "90000000-0000-4000-8000-000000000001", "90000000-0000-4000-8000-000000000002"],
    ["location", locationId, "20000000-0000-4000-8000-000000000002"],
  ];
  for (const [kind, first, second] of cases) {
    const result = reportAskServiceInternals.applyEntities(definition, [
      { kind, text: "first", choices: [{ id: first, label: "First" }], overflow: false },
      { kind, text: "second", choices: [{ id: second, label: "Second" }], overflow: false },
    ]);
    assert.equal(result.state, "needs_clarification", kind);
    assert.deepEqual(result.clarification.choices, [], kind);
  }
  assert.deepEqual(definition.locationIds, [locationId]);
  assert.deepEqual(definition.filters, {});
});

test("exact duplicate unique resolutions are harmless", () => {
  const supplierId = "70000000-0000-4000-8000-000000000001";
  const result = reportAskServiceInternals.applyEntities(definition, [
    { kind: "supplier", text: "parts", choices: [{ id: supplierId, label: "Parts Co" }], overflow: false },
    { kind: "supplier", text: "parts co", choices: [{ id: supplierId, label: "Parts Co" }], overflow: false },
  ]);
  assert.equal(result.definition.filters.supplierId, supplierId);
});
