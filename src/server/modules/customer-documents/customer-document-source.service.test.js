import assert from "node:assert/strict";
import test from "node:test";
import { buildCustomerDocumentSource } from "./customer-document-source.service.js";
import { buildCustomerDocumentProjection } from "./customer-document-projection.js";
import { readCreatePricing } from "../../db/repositories/workorder-create-pricing.repo.js";

const companyId = "11111111-1111-4111-8111-111111111111";
const locationId = "22222222-2222-4222-8222-222222222222";
const draftId = "33333333-3333-4333-8333-333333333333";
const partId = "44444444-4444-4444-8444-444444444444";
const productId = "55555555-5555-4555-8555-555555555555";

const context = (role = "office") => ({ actor: { id: "actor", role }, companyIds: new Set([companyId]), companyRoles: new Map([[companyId, role]]), locationIds: new Set([locationId]) });
const profile = {
  id: "66666666-6666-4666-8666-666666666666",
  defaultCurrency: "USD",
  taxProfileVersionId: "77777777-7777-4777-8777-777777777777",
  taxComponents: [{ name: "Sales tax", rate: "10", compound: false }],
  lineTaxPolicy: { labor: "exclusive", part: "exclusive", shop_supply: "exclusive", fee: "exclusive", core_charge: "exclusive", credit: "out_of_scope" },
  discountPolicy: { maxOfficePercentage: "5", reasonRequired: true },
  shopIdentity: { legalName: "Trusted Repair" },
  documentTerms: { estimate: "Terms", warranty: "Warranty", footer: "Footer" },
  authorizationText: "Authorize",
};

function draft() {
  return {
    id: draftId, companyId, locationId, status: "active", version: 3,
    payload: {
      companyId, locationId, concern: "Repair brakes", inventoryUnitSelections: [], inventoryPositionSelections: [],
      pricing: { parts: [{ partIndex: 0, selection: "selling_price" }], labor: { selection: "selling_price" } },
      formData: {
        customerCompanyName: "Customer Co", unitNo: "T-42", laborHours: "2",
        laborProduct: { productId, name: "Repair labor", uomCode: "hr" },
        parts: [{ catalogPartId: partId, partNo: "BRAKE", qty: "1", uomCode: "pc", repairOrder: "Brake chamber" }],
      },
    },
  };
}

function pricing(overrides = {}) {
  return {
    fingerprint: "a".repeat(64),
    parts: [{ partIndex: 0, status: "known", taxCategoryCode: "replacement_part", price: {
      selection: "selling_price", unitPrice: "80.0000", totalPrice: "80.0000", currency: "USD",
      sellingPolicyVersionId: "88888888-8888-4888-8888-888888888888",
    } }],
    labor: { status: "known", taxCategoryCode: "ordinary_repair_labor", price: {
      selection: "selling_price", unitPrice: "100.0000", totalPrice: "200.0000", currency: "USD",
      rateVersionId: "99999999-9999-4999-8999-999999999999",
    } },
    ...overrides,
  };
}

test("quote prices two hourly catalog rows as labor using canonical catalog evidence", async () => {
  const saved = draft();
  saved.payload.pricing = { mode: "quotation" };
  const legacyPhysicalId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const flatNoStockId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  saved.payload.formData = {
    repairTaxConfirmed: true, laborTaxKind: "ordinary_repair", partsTaxKind: "replacement_parts",
    parts: [
      { catalogPartId: partId, partNo: "PTR001", quoteLineId: "diagnosis", qty: "1.5", uomCode: "hr" },
      { catalogPartId: partId, partNo: "PTR001", quoteLineId: "installation", qty: "2", uomCode: "hr" },
      { catalogPartId: legacyPhysicalId, partNo: "LEGACY", qty: "1", uomCode: "hr", trackingMode: "no_stock" },
      { catalogPartId: flatNoStockId, partNo: "FEE", qty: "1", uomCode: "ea", trackingMode: "no_stock" },
    ],
  };
  const catalog = [
    { id: partId, tracking_mode: "no_stock", uom_code: "hr", tax_category_code: "ordinary_repair_labor" },
    { id: legacyPhysicalId, tracking_mode: "quantity", uom_code: "hr", tax_category_code: "replacement_part" },
    { id: flatNoStockId, tracking_mode: "no_stock", uom_code: "ea", tax_category_code: "fee" },
  ];
  const client = { async query(sql, parameters) {
    if (sql.includes("from parts_catalog")) return { rows: catalog };
    if (sql.includes("from inventory_part_selling_policy_versions")) {
      const value = parameters[2] === partId ? "100" : "20";
      return { rows: [{ id: "fixed-rate", method: "fixed", value, currency: "USD" }] };
    }
    if (sql.includes("from inventory_part_price_versions")) return { rows: [] };
    assert.fail(`Unexpected pricing read: ${sql}`);
  } };
  const auto = { ...profile, automaticTax: { state: "ready", policyVersion: "fixture-v1", setupVersion: 1,
    defaultTransactionContext: "ordinary_retail_repair", repairRules: {
    labor: { ordinary_repair: "non_taxable" }, part: { replacement_part: "taxable", fee: "taxable" },
  } } };
  const manual = { ...profile, lineTaxPolicy: { ...profile.lineTaxPolicy, labor: "exempt" } };
  for (const currentProfile of [auto, manual]) {
    const source = await buildCustomerDocumentSource(context(), { kind: "draft", id: draftId, expectedVersion: 3 },
      { lineDiscounts: [], documentDiscount: null, overrideReasons: [] }, currentProfile,
      { getDraft: async () => saved, readCreatePricing: (input) => readCreatePricing(input, client) });
    const { projection } = buildCustomerDocumentProjection(source);
    assert.deepEqual(projection.lines.map((line) => [line.id, line.type]), [
      ["diagnosis", "labor"], ["installation", "labor"], ["part:2", "part"], ["part:3", "part"],
    ]);
    assert.equal(projection.totals.subtotal, "390.00");
    assert.equal(projection.totals.tax, "4.00");
    assert.equal(projection.totals.total, "394.00");
    assert.equal(projection.lines[0].source.kind, "inventory_part");
    assert.equal(projection.lines[0].source.priceVersionId, "fixed-rate");
    if (currentProfile.automaticTax) {
      assert.equal(projection.lines[0].source.transactionContext, "ordinary_retail_repair");
    }
  }
});

test("draft adapter derives customer lines and lineage only from the saved source and pricing reader", async () => {
  let pricingInput;
  const output = await buildCustomerDocumentSource(
    context(), { kind: "draft", id: draftId, expectedVersion: 3 },
    { lineDiscounts: [], documentDiscount: null, overrideReasons: [] }, profile,
    { getDraft: async () => draft(), readCreatePricing: async (input) => (pricingInput = input, pricing()) },
  );
  assert.equal(pricingInput.pricing.parts[0].selection, "selling_price");
  assert.deepEqual(output.financial.lines.map((line) => line.id), ["labor", "part:0"]);
  assert.equal(output.financial.lines[1].unitPrice, "80.0000");
  assert.equal(output.financial.lines[1].source.priceVersionId, "88888888-8888-4888-8888-888888888888");
  assert.equal(output.response.status, "pending");
  assert.match(output.sourceEvidence.pricingFingerprint, /^[0-9a-f]{64}$/);
  assert.notEqual(output.sourceEvidence.pricingFingerprint, "a".repeat(64));
});

test("line-discount intent survives the immutable projection for Estimate replacement", async () => {
  const lineDiscounts = [{ lineId: "part:0", discount: { kind: "percentage", value: "5", reason: "Fleet parts discount" } }];
  const output = await buildCustomerDocumentSource(
    context(), { kind: "draft", id: draftId, expectedVersion: 3 },
    { lineDiscounts, documentDiscount: null, overrideReasons: [] }, profile,
    { getDraft: async () => draft(), readCreatePricing: async () => pricing() },
  );
  assert.deepEqual(output.discountEvidence.lineDiscounts, lineDiscounts);
  const { projection } = buildCustomerDocumentProjection(output);
  assert.deepEqual(projection.discountEvidence.lineDiscounts, lineDiscounts);
  assert.equal(projection.lines.find(line => line.id === "part:0").lineDiscount, "4.00");
});

test("draft adapter rejects unknown pricing and discounts above published Office authority", async () => {
  await assert.rejects(
    buildCustomerDocumentSource(context(), { kind: "draft", id: draftId, expectedVersion: 3 },
      { lineDiscounts: [], documentDiscount: null, overrideReasons: [] }, profile,
      { getDraft: async () => draft(), readCreatePricing: async () => pricing({
        parts: [{ partIndex: 0, status: "known", price: { selection: "unknown", unitPrice: "20", currency: "USD" } }],
      }) }),
    (error) => error.code === "CUSTOMER_DOCUMENT_SELLING_PRICE_REQUIRED",
  );
  await assert.rejects(
    buildCustomerDocumentSource(context(), { kind: "draft", id: draftId, expectedVersion: 3 },
      { lineDiscounts: [], documentDiscount: { kind: "percentage", value: "6", reason: "Courtesy" }, overrideReasons: [] }, profile,
      { getDraft: async () => draft(), readCreatePricing: async () => pricing() }),
    (error) => error.code === "CUSTOMER_DOCUMENT_DISCOUNT_POLICY_DENIED",
  );
});

test("draft labor keeps Inventory selling-policy provenance when no local labor rate exists", async () => {
  const current = pricing();
  current.labor.price.rateVersionId = null;
  current.labor.price.sellingPolicyVersionId = "88888888-8888-4888-8888-888888888888";
  const output = await buildCustomerDocumentSource(
    context(), { kind: "draft", id: draftId, expectedVersion: 3 },
    { lineDiscounts: [], documentDiscount: null, overrideReasons: [] }, profile,
    { getDraft: async () => draft(), readCreatePricing: async () => current },
  );
  assert.equal(output.financial.lines[0].source.kind, "inventory_selling_policy");
  assert.equal(output.financial.lines[0].source.priceVersionId, current.labor.price.sellingPolicyVersionId);
  assert.equal(output.financial.lines[0].source.pricingFingerprint, current.fingerprint);
});

test("flat service draft customer line uses service quantity and ea unit", async () => {
  const saved = draft();
  saved.payload.formData.laborProduct.uomCode = "ea";
  const output = await buildCustomerDocumentSource(context(), { kind: "draft", id: draftId, expectedVersion: 3 },
    { lineDiscounts: [], documentDiscount: null, overrideReasons: [] }, profile,
    { getDraft: async () => saved, readCreatePricing: async () => pricing() });
  assert.equal(output.financial.lines[0].unit, "ea");
  assert.equal(output.financial.lines[0].quantity, "2");
  assert.equal(output.financial.lines[0].unitPrice, "100.0000");
});

test("draft adapter requires Admin and a reason for a manual customer price override", async () => {
  const overridden = pricing();
  overridden.parts[0].price.manualOverride = true;
  await assert.rejects(
    buildCustomerDocumentSource(context("admin"), { kind: "draft", id: draftId, expectedVersion: 3 },
      { lineDiscounts: [], documentDiscount: null, overrideReasons: [] }, profile,
      { getDraft: async () => draft(), readCreatePricing: async () => overridden }),
    /reason is required/i,
  );
  const output = await buildCustomerDocumentSource(
    context("admin"), { kind: "draft", id: draftId, expectedVersion: 3 },
    { lineDiscounts: [], documentDiscount: null, overrideReasons: [{ lineId: "part:0", reason: "Approved customer agreement" }] }, profile,
    { getDraft: async () => draft(), readCreatePricing: async () => overridden },
  );
  assert.equal(output.financial.lines[1].priceBasis, "customer_override");
  assert.equal(output.financial.lines[1].source.overrideReason, "Approved customer agreement");
});

test("Workorder sources fail closed without a transaction-bound actuals reader", async () => {
  await assert.rejects(buildCustomerDocumentSource(
    context(), { kind: "workorder", id: draftId, expectedVersion: 3 },
    { lineDiscounts: [], documentDiscount: null, overrideReasons: [] }, profile,
    { getWorkorder: async () => assert.fail("unsafe Workorder read must not run") },
  ), (error) => error.code === "CUSTOMER_DOCUMENT_WORKORDER_SOURCE_UNAVAILABLE");
});

test("Workorder source exposes actionable selected-price diagnostics", async () => {
  const diagnostic = "Part P-1 needs a selected price. Select a price on the open Workorder.";
  await assert.rejects(buildCustomerDocumentSource(
    context(), { kind: "workorder", id: draftId, expectedVersion: 3 },
    { lineDiscounts: [], documentDiscount: null, overrideReasons: [] }, profile,
    { client: { query() {} }, companyId, readWorkorderFinancialSource: async () => {
      const error = new Error(diagnostic); error.code = "CUSTOMER_DOCUMENT_SELLING_PRICE_REQUIRED"; error.priceDiagnostic = diagnostic; throw error;
    } },
  ), (error) => error.code === "CUSTOMER_DOCUMENT_SELLING_PRICE_REQUIRED" && error.message === diagnostic);
});

test("primary admin cannot approve manual customer overrides in an office company", async () => {
  const mixed = { ...context("office"), sessionMode: "standard", actor: { id: "actor", role: "admin" },
    companyIds: new Set([companyId, "admin-company"]), companyRoles: new Map([[companyId, "office"], ["admin-company", "admin"]]) };
  await assert.rejects(buildCustomerDocumentSource(
    mixed, { kind: "draft", id: draftId, expectedVersion: 3 },
    { lineDiscounts: [], documentDiscount: null, overrideReasons: [{ lineId: "part:0", reason: "approved elsewhere" }] }, profile,
    { getDraft: async () => draft(), readCreatePricing: async () => {
      const value = pricing(); value.parts[0].price.manualOverride = true; return value;
    } },
  ), (error) => error.code === "CUSTOMER_DOCUMENT_PRICE_OVERRIDE_DENIED");
});

test("Office can read already-selected manual Workorder prices for summary without gaining override authority", async () => {
  const source = { kind: "workorder", id: draftId, expectedVersion: 3 };
  const adjustments = { lineDiscounts: [], documentDiscount: null, overrideReasons: [] };
  const dependencies = {
    client: { query() {} }, companyId, readOnlyFinancialSource: true,
    readWorkorderFinancialSource: async () => ({
      workorder: { id: draftId, companyId, progressVersion: 3, formData: { customerCompanyName: "Customer" }, asset: { unitNo: "G2026" } },
      labor: { id: "price", productId: "labor", description: "Labor", hours: "3", uomCode: "hr", unitPrice: "100", totalPrice: "300", currency: "USD", selection: "selling_price", manualOverride: true, taxCategoryCode: "ordinary_repair_labor" },
      parts: [], pricingFingerprint: "a".repeat(64),
    }),
  };
  const value = await buildCustomerDocumentSource(context(), source, adjustments, profile, dependencies);
  assert.equal(value.financial.lines[0].unitPrice, "100");
  assert.equal(value.financial.lines[0].priceBasis, "customer_override");
  await assert.rejects(buildCustomerDocumentSource(context(), source, adjustments, profile, { ...dependencies, readOnlyFinancialSource: false }), /reason is required/);
});

test("automatic repair rules use the saved canonical category and fail closed on unknown category", async () => {
  const automaticProfile = { ...profile, automaticTax: { state: "ready", policyVersion: "policy-v1", setupVersion: 1,
    defaultTransactionContext: "ordinary_retail_repair", repairRules: {
    part: { replacement_part: "taxable" }, labor: { ordinary_repair: "non_taxable", fabrication: "taxable" },
  } } };
  const source = { kind: "draft", id: draftId, expectedVersion: 3 };
  const adjustments = { lineDiscounts: [], documentDiscount: null, overrideReasons: [] };
  const saved = draft();
  const currentPricing = pricing();
  const dependencies = { getDraft: async () => saved, readCreatePricing: async () => currentPricing };
  let result = await buildCustomerDocumentSource(context(), source, adjustments, automaticProfile, dependencies);
  assert.equal(result.financial.lines[0].taxTreatment, "out_of_scope");
  assert.equal(result.financial.lines[1].taxTreatment, "exclusive");
  const projection = buildCustomerDocumentProjection(result).projection;
  assert.equal(projection.lines[0].source.transactionContext, "ordinary_retail_repair");
  assert.equal(projection.lines[0].source.taxPolicyVersion, "policy-v1");
  const ordinaryFingerprint = result.sourceEvidence.pricingFingerprint;
  currentPricing.labor.taxCategoryCode = "fabrication_labor";
  result = await buildCustomerDocumentSource(context(), source, adjustments, automaticProfile, dependencies);
  assert.equal(result.financial.lines[0].taxTreatment, "exclusive");
  assert.notEqual(result.sourceEvidence.pricingFingerprint, ordinaryFingerprint);
  currentPricing.labor.taxCategoryCode = null;
  await assert.rejects(buildCustomerDocumentSource(context(), source, adjustments, automaticProfile, dependencies),
    (error) => error.code === "CUSTOMER_DOCUMENT_TAX_NOT_CONFIGURED");
});

test("automatic tax uses canonical saved categories and location context, ignoring job tax selectors", async () => {
  const automaticProfile = { ...profile, automaticTax: {
    state: "ready", policyVersion: "policy-v2", setupVersion: 12,
    defaultTransactionContext: "ordinary_retail_repair",
    repairRules: {
      part: { replacement_part: "taxable", fee: "non_taxable" },
      labor: { ordinary_repair: "non_taxable", fabrication: "taxable" },
    },
  } };
  const saved = draft();
  saved.payload.formData.repairTaxConfirmed = false;
  saved.payload.formData.partsTaxKind = "needs_review";
  saved.payload.formData.laborTaxKind = "fabrication";
  const canonicalPricing = pricing();
  canonicalPricing.parts[0].taxCategoryCode = "replacement_part";
  canonicalPricing.labor.taxCategoryCode = "ordinary_repair_labor";
  const result = await buildCustomerDocumentSource(
    context(), { kind: "draft", id: draftId, expectedVersion: 3 },
    { lineDiscounts: [], documentDiscount: null, overrideReasons: [] }, automaticProfile,
    { getDraft: async () => saved, readCreatePricing: async () => canonicalPricing },
  );
  assert.deepEqual(result.financial.lines.map((line) => [line.taxCategory, line.taxTreatment]), [
    ["ordinary_repair_labor", "out_of_scope"], ["replacement_part", "exclusive"],
  ]);
  for (const line of result.financial.lines) {
    assert.equal(line.source.transactionContext, "ordinary_retail_repair");
    assert.equal(line.source.taxSetupVersion, "12");
    assert.equal(line.source.taxPolicyVersion, "policy-v2");
    assert.equal(line.source.repairTaxConfirmed, undefined);
    assert.equal(line.source.laborTaxKind, undefined);
    assert.equal(line.source.partsTaxKind, undefined);
  }
});

test("automatic tax blocks review context and unset saved categories instead of guessing", async () => {
  const saved = draft();
  const canonicalPricing = pricing();
  canonicalPricing.parts[0].taxCategoryCode = "replacement_part";
  canonicalPricing.labor.taxCategoryCode = "ordinary_repair_labor";
  const automaticProfile = { ...profile, automaticTax: {
    state: "ready", policyVersion: "policy-v2", setupVersion: 12,
    defaultTransactionContext: "review_required",
    repairRules: { part: { replacement_part: "taxable" }, labor: { ordinary_repair: "non_taxable" } },
  } };
  const build = (currentProfile = automaticProfile) => buildCustomerDocumentSource(
    context(), { kind: "draft", id: draftId, expectedVersion: 3 },
    { lineDiscounts: [], documentDiscount: null, overrideReasons: [] }, currentProfile,
    { getDraft: async () => saved, readCreatePricing: async () => canonicalPricing },
  );
  await assert.rejects(build(), (error) => {
    assert.equal(error.code, "CUSTOMER_DOCUMENT_TAX_NOT_CONFIGURED");
    assert.match(error.message, /Finish this location’s tax setup in Settings → Taxes\./);
    return true;
  });
  automaticProfile.automaticTax.defaultTransactionContext = "ordinary_retail_repair";
  canonicalPricing.parts[0].taxCategoryCode = null;
  await assert.rejects(build(), (error) => {
    assert.equal(error.code, "CUSTOMER_DOCUMENT_TAX_NOT_CONFIGURED");
    assert.match(error.message, /BRAKE/);
    assert.match(error.message, /in Inventory before billing/);
    return true;
  });
  canonicalPricing.parts[0].taxCategoryCode = "other_review";
  await assert.rejects(build(), (error) => error.code === "CUSTOMER_DOCUMENT_TAX_NOT_CONFIGURED");
});

test("unset legacy labor category points to the existing labor product picker", async () => {
  const saved = draft();
  const canonicalPricing = pricing();
  canonicalPricing.parts[0].taxCategoryCode = "replacement_part";
  canonicalPricing.labor.taxCategoryCode = null;
  const automaticProfile = { ...profile, automaticTax: {
    state: "ready", policyVersion: "policy-v2", setupVersion: 12,
    defaultTransactionContext: "ordinary_retail_repair",
    repairRules: { part: { replacement_part: "taxable" }, labor: { ordinary_repair: "non_taxable" } },
  } };
  await assert.rejects(buildCustomerDocumentSource(
    context(), { kind: "draft", id: draftId, expectedVersion: 3 },
    { lineDiscounts: [], documentDiscount: null, overrideReasons: [] }, automaticProfile,
    { getDraft: async () => saved, readCreatePricing: async () => canonicalPricing },
  ), (error) => {
    assert.equal(error.code, "CUSTOMER_DOCUMENT_TAX_NOT_CONFIGURED");
    assert.match(error.message, /Repair labor/);
    assert.match(error.message, /labor product picker before billing/);
    return true;
  });
});

test("manual profiles map saved categories to their corresponding line tax policies", async () => {
  const saved = draft();
  saved.payload.formData.laborHours = "";
  saved.payload.formData.laborProduct = null;
  const canonicalPricing = pricing({ labor: { status: "incomplete", price: null } });
  canonicalPricing.parts[0].taxCategoryCode = "fee";
  const manualProfile = { ...profile, lineTaxPolicy: { ...profile.lineTaxPolicy, fee: "exempt", part: "exclusive" } };
  const result = await buildCustomerDocumentSource(
    context(), { kind: "draft", id: draftId, expectedVersion: 3 },
    { lineDiscounts: [], documentDiscount: null, overrideReasons: [] }, manualProfile,
    { getDraft: async () => saved, readCreatePricing: async () => canonicalPricing },
  );
  assert.equal(result.financial.lines[0].taxCategory, "fee");
  assert.equal(result.financial.lines[0].taxTreatment, "exempt");
});

test("manual location bindings require saved ordinary-repair context and preserve it in financial evidence", async () => {
  const saved = draft();
  saved.payload.formData.laborHours = "";
  saved.payload.formData.laborProduct = null;
  const canonicalPricing = pricing({ labor: { status: "incomplete", price: null } });
  canonicalPricing.parts[0].taxCategoryCode = "fee";
  const manualProfile = { ...profile,
    manualTax: { state: "ready", defaultTransactionContext: "ordinary_retail_repair", setupVersion: 7 },
    lineTaxPolicy: { ...profile.lineTaxPolicy, fee: "exempt" },
  };
  const build = (currentProfile = manualProfile) => buildCustomerDocumentSource(
    context(), { kind: "draft", id: draftId, expectedVersion: 3 },
    { lineDiscounts: [], documentDiscount: null, overrideReasons: [] }, currentProfile,
    { getDraft: async () => saved, readCreatePricing: async () => canonicalPricing },
  );
  const result = await build();
  assert.equal(result.financial.lines[0].taxTreatment, "exempt");
  assert.equal(result.financial.lines[0].source.transactionContext, "ordinary_retail_repair");
  assert.equal(result.financial.lines[0].source.taxSetupVersion, "7");
  assert.equal(result.financial.lines[0].source.taxPolicyVersion, profile.taxProfileVersionId);
  await assert.rejects(build({ ...manualProfile, manualTax: {
    ...manualProfile.manualTax, defaultTransactionContext: "review_required",
  } }), (error) => error.code === "CUSTOMER_DOCUMENT_TAX_NOT_CONFIGURED");
});

test("manual profiles without a location binding retain explicit line-tax-policy compatibility", async () => {
  const saved = draft();
  saved.payload.formData.laborHours = "";
  saved.payload.formData.laborProduct = null;
  const canonicalPricing = pricing({ labor: { status: "incomplete", price: null } });
  canonicalPricing.parts[0].taxCategoryCode = null;
  const result = await buildCustomerDocumentSource(
    context(), { kind: "draft", id: draftId, expectedVersion: 3 },
    { lineDiscounts: [], documentDiscount: null, overrideReasons: [] }, profile,
    { getDraft: async () => saved, readCreatePricing: async () => canonicalPricing },
  );
  assert.equal(result.financial.lines[0].taxCategory, "part");
  assert.equal(result.financial.lines[0].taxTreatment, "exclusive");
  assert.equal(result.financial.lines[0].source.transactionContext, undefined);
});

test("flat no-stock services with a saved labor category project as labor and stocked parts cannot evade part tax", async () => {
  const saved = draft();
  saved.payload.formData.laborHours = "";
  saved.payload.formData.laborProduct = null;
  saved.payload.formData.parts[0].uomCode = "ea";
  const canonicalPricing = pricing({ labor: { status: "incomplete", price: null } });
  canonicalPricing.parts[0].trackingMode = "no_stock";
  canonicalPricing.parts[0].taxCategoryCode = "ordinary_repair_labor";
  canonicalPricing.parts[0].price.uomCode = "ea";
  const automaticProfile = { ...profile, automaticTax: {
    state: "ready", policyVersion: "policy-v2", setupVersion: 12,
    defaultTransactionContext: "ordinary_retail_repair",
    repairRules: { labor: { ordinary_repair: "non_taxable" } },
  } };
  const build = () => buildCustomerDocumentSource(
    context(), { kind: "draft", id: draftId, expectedVersion: 3 },
    { lineDiscounts: [], documentDiscount: null, overrideReasons: [] }, automaticProfile,
    { getDraft: async () => saved, readCreatePricing: async () => canonicalPricing },
  );
  const result = await build();
  assert.equal(result.financial.lines[0].type, "labor");
  assert.equal(result.financial.lines[0].source.taxCategoryCode, "ordinary_repair_labor");
  canonicalPricing.parts[0].trackingMode = "quantity";
  await assert.rejects(build(), (error) => error.code === "CUSTOMER_DOCUMENT_TAX_NOT_CONFIGURED");
});

test("quoted Workorder rows retain frozen estimate tax evidence when current rules change", async () => {
  const changedProfile = { ...profile, automaticTax: {
    state: "ready", policyVersion: "current-policy", setupVersion: 99,
    defaultTransactionContext: "ordinary_retail_repair",
    repairRules: { part: { replacement_part: "non_taxable" }, labor: { ordinary_repair: "taxable" } },
  } };
  const dependencies = { client: {}, companyId, documentType: "invoice", readWorkorderFinancialSource: async () => ({
    quoteTaxProfileVersionId: profile.taxProfileVersionId,
    workorder: { id: draftId, companyId, progressVersion: 4, formData: {} },
    parts: [{
      usageId: "quoted-part", quoteLineId: "part:0", sourceKind: "quotation_actual", currency: "USD",
      description: "Quoted part", quantity: "1", unit: "ea", unitPrice: "80", totalPrice: "80",
      frozenTaxEvidence: {
        taxCategory: "replacement_part", taxTreatment: "exclusive", taxComponents: profile.taxComponents,
        transactionContext: "ordinary_retail_repair", taxSetupVersion: "12", taxPolicyVersion: "issued-policy",
      },
    }],
    labor: null,
    pricingFingerprint: "b".repeat(64),
  }) };
  const result = await buildCustomerDocumentSource(
    context(), { kind: "workorder", id: draftId },
    { lineDiscounts: [], documentDiscount: null, overrideReasons: [] }, changedProfile, dependencies,
  );
  assert.equal(result.financial.lines[0].taxTreatment, "exclusive");
  assert.equal(result.financial.lines[0].source.taxPolicyVersion, "issued-policy");
  assert.equal(result.financial.lines[0].source.taxSetupVersion, "12");
  assert.equal(result.financial.lines[0].source.taxCategoryCode, "replacement_part");
  assert.equal(buildCustomerDocumentProjection(result).projection.lines[0].taxCategory, "replacement_part");
});

test("quoted Workorder rows retain frozen tax evidence when a manual location now requires review", async () => {
  const changedProfile = { ...profile, manualTax: {
    state: "ready", setupVersion: 99, defaultTransactionContext: "review_required",
  } };
  const dependencies = { client: {}, companyId, documentType: "invoice", readWorkorderFinancialSource: async () => ({
    quoteTaxProfileVersionId: profile.taxProfileVersionId,
    workorder: { id: draftId, companyId, progressVersion: 4, formData: {} },
    parts: [{
      usageId: "quoted-part", quoteLineId: "part:0", sourceKind: "quotation_actual", currency: "USD",
      description: "Quoted part", quantity: "1", unit: "ea", unitPrice: "80", totalPrice: "80",
      frozenTaxEvidence: {
        taxCategory: "replacement_part", taxTreatment: "exclusive", taxComponents: profile.taxComponents,
        transactionContext: "ordinary_retail_repair", taxSetupVersion: "12", taxPolicyVersion: "issued-policy",
      },
    }],
    labor: null,
    pricingFingerprint: "b".repeat(64),
  }) };
  const result = await buildCustomerDocumentSource(
    context(), { kind: "workorder", id: draftId },
    { lineDiscounts: [], documentDiscount: null, overrideReasons: [] }, changedProfile, dependencies,
  );
  assert.equal(result.financial.lines[0].taxTreatment, "exclusive");
  assert.equal(result.financial.lines[0].source.transactionContext, "ordinary_retail_repair");
  assert.equal(result.financial.lines[0].source.taxSetupVersion, "12");
  assert.equal(result.financial.lines[0].source.taxPolicyVersion, "issued-policy");
});

test("quoted Workorder prices recalculate tax from current canonical evidence after the tax profile changes", async () => {
  const currentProfile = { ...profile,
    taxProfileVersionId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    automaticTax: {
      state: "ready", policyVersion: "current-policy", setupVersion: 21,
      defaultTransactionContext: "ordinary_retail_repair",
      repairRules: { part: { replacement_part: "taxable" } },
    },
  };
  const dependencies = { client: {}, companyId, documentType: "estimate", readWorkorderFinancialSource: async () => ({
    quoteTaxProfileVersionId: profile.taxProfileVersionId,
    workorder: { id: draftId, companyId, progressVersion: 4, formData: {} },
    parts: [{
      usageId: "quoted-part", quoteLineId: "part:0", sourceKind: "quotation_actual", currency: "USD",
      description: "Quoted part", quantity: "1", unit: "ea", unitPrice: "80", totalPrice: "80",
      taxCategoryCode: "replacement_part",
      frozenTaxEvidence: {
        taxCategory: "replacement_part", taxTreatment: "out_of_scope", taxComponents: [],
        transactionContext: "ordinary_retail_repair", taxSetupVersion: "12", taxPolicyVersion: "issued-policy",
      },
    }],
    labor: null,
    pricingFingerprint: "b".repeat(64),
  }) };
  const result = await buildCustomerDocumentSource(
    context(), { kind: "workorder", id: draftId },
    { lineDiscounts: [], documentDiscount: null, overrideReasons: [] }, currentProfile, dependencies,
  );
  assert.equal(result.financial.lines[0].unitPrice, "80");
  assert.equal(result.financial.lines[0].taxTreatment, "exclusive");
  assert.equal(result.financial.lines[0].source.transactionContext, "ordinary_retail_repair");
  assert.equal(result.financial.lines[0].source.taxSetupVersion, "21");
  assert.equal(result.financial.lines[0].source.taxPolicyVersion, "current-policy");
});

test("automatic workorder parts require saved location context and a canonical category", async () => {
  const auto = { ...profile, automaticTax: { state: "ready", setupVersion: 1, policyVersion: "policy-v1",
    defaultTransactionContext: "ordinary_retail_repair", repairRules: {
    part: { replacement_part: "taxable" }, labor: { ordinary_repair: "non_taxable" },
  } } };
  const adjustments = { lineDiscounts: [], documentDiscount: null, overrideReasons: [] };
  const formData = { partsTaxKind: "replacement_parts", repairTaxConfirmed: true };
  const dependencies = { client: {}, companyId, readWorkorderFinancialSource: async () => ({
    workorder: { id: draftId, companyId, progressVersion: 3, formData },
    parts: [{ usageId: "usage", currency: "USD", description: "Part", quantity: "1", unit: "ea", unitPrice: "10", totalPrice: "10", sourceKind: "aggregate_usage", taxCategoryCode: "replacement_part" }],
    labor: null, pricingFingerprint: "a".repeat(64),
  }) };
  const result = await buildCustomerDocumentSource(context(), { kind: "workorder", id: draftId }, adjustments, auto, dependencies);
  assert.equal(result.financial.lines[0].taxTreatment, "exclusive");
  auto.automaticTax.defaultTransactionContext = "review_required";
  await assert.rejects(buildCustomerDocumentSource(context(), { kind: "workorder", id: draftId }, adjustments, auto, dependencies),
    (error) => error.code === "CUSTOMER_DOCUMENT_TAX_NOT_CONFIGURED");
  auto.automaticTax.defaultTransactionContext = "ordinary_retail_repair";
  const next = await dependencies.readWorkorderFinancialSource();
  next.parts[0].taxCategoryCode = null;
  dependencies.readWorkorderFinancialSource = async () => next;
  await assert.rejects(buildCustomerDocumentSource(context(), { kind: "workorder", id: draftId }, adjustments, auto, dependencies),
    (error) => error.code === "CUSTOMER_DOCUMENT_TAX_NOT_CONFIGURED");
});
