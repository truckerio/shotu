import { AuthError, invalidRequest, resourceNotFound } from "../../auth/errors.js";
import { readCreatePricing } from "../../db/repositories/workorder-create-pricing.repo.js";
import { getUserWorkorderDraft } from "../workorders/workorder-drafts.service.js";
import { readLockedWorkorderFinancialSource } from "../../db/repositories/customer-document-workorder-source.repo.js";
import { createWorkorderSchema } from "../workorders/workorder.schemas.js";
import { effectiveCompanyRole } from "../../auth/company-role.js";
import { canonicalFinancialHash } from "./customer-financial-calculator.js";

const TAXED = new Set(["exclusive", "inclusive"]);
const TAX_CATEGORIES = new Set(["replacement_part", "ordinary_repair_labor", "fabrication_labor", "core_charge", "shop_supply", "fee", "other_review"]);
const CATEGORY_RULE = {
  replacement_part: ["part", "replacement_part"],
  ordinary_repair_labor: ["labor", "ordinary_repair"],
  fabrication_labor: ["labor", "fabrication"],
  core_charge: ["part", "core_charge"],
  shop_supply: ["part", "shop_supply"],
  fee: ["part", "fee"],
};
const MANUAL_POLICY_CATEGORY = {
  replacement_part: "part",
  ordinary_repair_labor: "labor",
  fabrication_labor: "labor",
  core_charge: "core_charge",
  shop_supply: "shop_supply",
  fee: "fee",
};
const LABOR_TAX_CATEGORIES = new Set(["ordinary_repair_labor", "fabrication_labor"]);

function catalogLineType(taxCategoryCode, isNoStock, legacyLineType) {
  if (!taxCategoryCode) return legacyLineType;
  if (LABOR_TAX_CATEGORIES.has(taxCategoryCode)) {
    if (!isNoStock) conflict("CUSTOMER_DOCUMENT_TAX_NOT_CONFIGURED", "A stocked physical part cannot use a labor tax category.");
    return "labor";
  }
  return "part";
}

function conflict(code, message) {
  throw new AuthError(409, code, message);
}

function taxCategoryGuidance({ label, owner } = {}) {
  const item = String(label || (owner === "labor_product" ? "this labor product" : "this item")).trim();
  return owner === "labor_product"
    ? `Set the tax category for ${item} in the labor product picker before billing.`
    : `Set the tax category for ${item} in Inventory before billing.`;
}

function taxEvidence(profile, taxCategoryCode, frozen = null, legacyLineType = null, guidance = null) {
  if (frozen) return {
    taxCategory: frozen.taxCategory,
    taxTreatment: frozen.taxTreatment,
    taxComponents: frozen.taxComponents || [],
  };
  const locationTax = profile.automaticTax || profile.manualTax;
  if (taxCategoryCode === "other_review" || (locationTax && !TAX_CATEGORIES.has(taxCategoryCode))) {
    conflict("CUSTOMER_DOCUMENT_TAX_NOT_CONFIGURED", taxCategoryGuidance(guidance));
  }
  const resolvedCategory = taxCategoryCode || legacyLineType;
  let treatment = profile.lineTaxPolicy?.[MANUAL_POLICY_CATEGORY[taxCategoryCode] || legacyLineType];
  if (locationTax && (locationTax.state !== "ready" || locationTax.defaultTransactionContext !== "ordinary_retail_repair")) {
    conflict("CUSTOMER_DOCUMENT_TAX_NOT_CONFIGURED", "Finish this location’s tax setup in Settings → Taxes.");
  }
  if (profile.automaticTax) {
    const auto = profile.automaticTax;
    const [lineType, kind] = CATEGORY_RULE[taxCategoryCode] || [];
    const rule = auto.repairRules?.[lineType]?.[kind];
    treatment = rule === "taxable" ? "exclusive" : rule === "non_taxable" ? "out_of_scope" : null;
  }
  if (!treatment || treatment === "not_configured") {
    conflict("CUSTOMER_DOCUMENT_TAX_NOT_CONFIGURED", `${taxCategoryGuidance(guidance)} Then finish this location’s tax setup in Settings → Taxes.`);
  }
  return {
    taxCategory: resolvedCategory,
    taxTreatment: treatment,
    taxComponents: TAXED.has(treatment) ? profile.taxComponents || [] : [],
  };
}

function sourceTaxEvidence(profile, taxCategoryCode, frozen = null) {
  if (frozen) return {
    taxCategoryCode: TAX_CATEGORIES.has(frozen.taxCategory) ? frozen.taxCategory : null,
    ...(frozen.transactionContext ? { transactionContext: frozen.transactionContext } : {}),
    ...(frozen.taxSetupVersion ? { taxSetupVersion: String(frozen.taxSetupVersion) } : {}),
    ...(frozen.taxPolicyVersion ? { taxPolicyVersion: String(frozen.taxPolicyVersion) } : {}),
  };
  if (!profile.automaticTax && !profile.manualTax) return {
    taxCategoryCode: taxCategoryCode || null,
    taxPolicyVersion: String(profile.taxProfileVersionId),
  };
  if (profile.manualTax) return {
    taxCategoryCode,
    transactionContext: profile.manualTax.defaultTransactionContext,
    taxSetupVersion: String(profile.manualTax.setupVersion),
    taxPolicyVersion: String(profile.taxProfileVersionId),
  };
  return {
    taxCategoryCode,
    transactionContext: profile.automaticTax.defaultTransactionContext,
    taxSetupVersion: String(profile.automaticTax.setupVersion),
    taxPolicyVersion: String(profile.automaticTax.policyVersion),
  };
}

function taxAwareFingerprint(pricingFingerprint, lines) {
  return canonicalFinancialHash({ pricingFingerprint, taxEvidence: lines.map((line) => ({
    id: line.id, taxCategory: line.taxCategory, taxCategoryCode: line.source.taxCategoryCode || null, taxTreatment: line.taxTreatment,
    taxComponents: line.taxComponents, transactionContext: line.source.transactionContext || null,
    taxSetupVersion: line.source.taxSetupVersion || null, taxPolicyVersion: line.source.taxPolicyVersion || null,
  })) });
}

function adjustmentMaps(adjustments) {
  return {
    discounts: new Map(adjustments.lineDiscounts.map((entry) => [entry.lineId, entry.discount])),
    overrides: new Map(adjustments.overrideReasons.map((entry) => [entry.lineId, entry.reason])),
  };
}

function percentageWithinOfficePolicy(discount, policy) {
  if (!discount) return true;
  if (discount.kind !== "percentage") return false;
  return Number(discount.value) <= Number(policy.maxOfficePercentage || 0);
}

function applyAdjustments(lines, adjustments, context, profile, companyId, readOnlyFinancialSource = false) {
  const role = effectiveCompanyRole(context, companyId);
  if (!role || !["office", "admin"].includes(role)) throw resourceNotFound("Customer document source");
  const { discounts, overrides } = adjustmentMaps(adjustments);
  const lineIds = new Set(lines.map((line) => line.id));
  for (const id of [...discounts.keys(), ...overrides.keys()]) {
    if (!lineIds.has(id)) throw invalidRequest(`Financial adjustment references unknown line ${id}.`);
  }
  if (role !== "admin") {
    for (const discount of [...discounts.values(), adjustments.documentDiscount]) {
      if (!percentageWithinOfficePolicy(discount, profile.discountPolicy || {})) {
        throw new AuthError(403, "CUSTOMER_DOCUMENT_DISCOUNT_POLICY_DENIED", "This discount requires Admin approval.");
      }
    }
  }
  const adjusted = lines.map((line) => {
    const overrideReason = overrides.get(line.id) || null;
    if (line.manualOverride && !readOnlyFinancialSource && !overrideReason) {
      throw invalidRequest(`A reason is required for the customer price override on ${line.description}.`);
    }
    if (line.manualOverride && !readOnlyFinancialSource && role !== "admin") {
      throw new AuthError(403, "CUSTOMER_DOCUMENT_PRICE_OVERRIDE_DENIED", "Customer price overrides require Admin approval.");
    }
    if (!line.manualOverride && overrideReason) throw invalidRequest(`Line ${line.id} is not a customer price override.`);
    const { manualOverride: _manualOverride, ...safeLine } = line;
    return {
      ...safeLine,
      priceBasis: line.manualOverride ? "customer_override" : line.priceBasis || "selling_price",
      lineDiscount: discounts.get(line.id) || null,
      source: { ...line.source, overrideReason, discountReason: discounts.get(line.id)?.reason || null },
    };
  });
  return { lines: adjusted, documentDiscount: adjustments.documentDiscount };
}

function sourceProjection({ source, formData, concern, pricingFingerprint, lines, documentDiscount, profile, documentType = "estimate", basis = "estimated", repairDescription = null, unit = null }) {
  const customerName = formData.customerCompanyName || formData.companyName || null;
  const unitLabel = formData.unitNo || formData.vinNo || "Customer unit";
  return {
    document: {
      id: null, revisionId: null, type: documentType, number: null, revision: null,
      state: "draft_projection", issuedAt: null, expiresAt: null,
    },
    shop: profile.shopIdentity,
    customer: { name: customerName, company: customerName, address: null, email: null, phone: null },
    unit: unit || {
      id: source.assetId || null,
      label: unitLabel,
      vin: formData.vinNo || null,
      make: null,
      model: formData.model || null,
      year: null,
    },
    concern: concern || formData.mechanicConcern || "",
    repairDescription: repairDescription ?? (formData.workPerformed || [formData.servicePresetApplication?.label,formData.servicePresetApplication?.instructions].filter(Boolean).join("\n")),
    terms: profile.documentTerms?.estimate || "",
    authorizationText: profile.authorizationText,
    warrantyText: profile.documentTerms?.warranty || "",
    footer: profile.documentTerms?.footer || "",
    profileVersionId: profile.id,
    templateVersion: "customer-document-v1",
    taxProfileVersionId: profile.taxProfileVersionId,
    relatedDocuments: [],
    response: { status: "pending", respondedAt: null, customerName: null },
    financial: {
      taxRounding:profile.automaticTax?.jurisdiction === "NY" ? "per_rate" : "per_line",
      currency: profile.defaultCurrency,
      basis,
      lines,
      documentDiscount,
    },
    sourceEvidence: { kind: source.kind, id: source.id, version: source.version, pricingFingerprint },
    discountEvidence: {
      documentDiscount,
      ...(lines.some(line => line.lineDiscount) ? {
        lineDiscounts: lines.filter(line => line.lineDiscount)
          .map(line => ({ lineId: line.id, discount: line.lineDiscount })),
      } : {}),
    },
  };
}

function draftCreateInput(draft) {
  const result = createWorkorderSchema.safeParse({
    ...draft.payload,
    companyId: draft.companyId,
    locationId: draft.locationId,
    createdByUserId: undefined,
  });
  if (!result.success) throw invalidRequest(result.error.issues[0]?.message || "Complete the required Workorder fields.");
  return result.data;
}

async function draftFinancialSource(context, source, adjustments, profile, dependencies) {
  const draft = await (dependencies.getDraft || getUserWorkorderDraft)(context, source.id);
  if (!draft || draft.status !== "active") conflict("CUSTOMER_DOCUMENT_DRAFT_NOT_ISSUABLE", "This draft is no longer active.");
  if (draft.version !== source.expectedVersion) conflict("CUSTOMER_DOCUMENT_SOURCE_CHANGED", "This draft changed. Refresh the Estimate preview.");
  const input = draftCreateInput(draft);
  const pricing = await (dependencies.readCreatePricing || readCreatePricing)(input);
  const lines = [];
  const pricedParts = new Map(pricing.parts.map((row) => [row.partIndex, row]));
  for (const [index, part] of (input.formData.parts || []).entries()) {
    if (!(part?.partNo || Number(part?.qty) > 0 || part?.repairOrder)) continue;
    if (!part.catalogPartId || (part.purchaseRequested && input.pricing?.mode !== "quotation")) {
      conflict("CUSTOMER_DOCUMENT_SELLING_PRICE_REQUIRED", "Every Estimate part requires an exact inventory source and selected price.");
    }
    const priced = pricedParts.get(index);
    if (priced?.status !== "known" || !["selling_price", "batch_cost", "internal_cost"].includes(priced.price?.selection)
      || (priced.trackingMode === "no_stock" && priced.price.selection === "batch_cost")) {
      conflict("CUSTOMER_DOCUMENT_SELLING_PRICE_REQUIRED", "Every Estimate part requires a valid selected price.");
    }
    if (priced.price.currency !== profile.defaultCurrency) conflict("CUSTOMER_DOCUMENT_CURRENCY_MISMATCH", "Estimate prices must use the profile currency.");
    const lineType = catalogLineType(priced.taxCategoryCode, priced.trackingMode === "no_stock",
      priced.trackingMode === "no_stock" && priced.price.uomCode === "hr" ? "labor" : "part");
    lines.push({
      id: part.quoteLineId || `part:${index}`,
      type: lineType,
      description: part.repairOrder || part.partNo || "Part",
      quantity: String(part.qty),
      unit: part.uomCode || "ea",
      unitPrice: String(priced.price.unitPrice),
      sourceTotal: priced.price.totalPrice,
      priceBasis: priced.price.selection,
      manualOverride: priced.price.manualOverride === true,
      discountEligible: true,
      ...taxEvidence(profile, priced.taxCategoryCode, null, lineType, {
        label: part.partNo || part.repairOrder || part.catalogPartId,
        owner: "inventory",
      }),
      source: {
        kind: "inventory_part",
        ...sourceTaxEvidence(profile, priced.taxCategoryCode),
        id: part.catalogPartId,
        priceVersionId: priced.price.sellingPolicyVersionId || priced.price.configuredPriceVersionId || priced.price.receiptLineId || null,
        pricingFingerprint: pricing.fingerprint,
        ...(priced.price.allocations?.length ? {
          receiptLineIds: [...new Set(priced.price.allocations.map((allocation) => allocation.receiptLineId).filter(Boolean))],
          costLayerIds: [...new Set(priced.price.allocations.map((allocation) => allocation.costLayerId).filter(Boolean))],
        } : {}),
      },
    });
  }
  if (Number(input.formData.laborHours) > 0) {
    if (pricing.labor?.status !== "known" || !["selling_price", "internal_cost"].includes(pricing.labor.price?.selection)) {
      conflict("CUSTOMER_DOCUMENT_SELLING_PRICE_REQUIRED", "Estimate labor requires a valid selected rate.");
    }
    if (pricing.labor.price.currency !== profile.defaultCurrency) conflict("CUSTOMER_DOCUMENT_CURRENCY_MISMATCH", "Estimate prices must use the profile currency.");
    lines.unshift({
      id: "labor",
      type: "labor",
      description: input.formData.laborProduct?.description || input.formData.laborProduct?.name || "Labor",
      quantity: String(input.formData.laborHours),
      unit: input.formData.laborProduct?.uomCode === "ea" ? "ea" : "hr",
      unitPrice: String(pricing.labor.price.unitPrice),
      sourceTotal: pricing.labor.price.totalPrice,
      priceBasis: pricing.labor.price.selection,
      manualOverride: pricing.labor.price.manualOverride === true,
      discountEligible: true,
      ...taxEvidence(profile, pricing.labor.taxCategoryCode, null, "labor", {
        label: input.formData.laborProduct?.name || input.formData.laborProduct?.description || input.formData.laborProduct?.code || input.formData.laborProduct?.productId,
        owner: "labor_product",
      }),
      source: {
        ...sourceTaxEvidence(profile, pricing.labor.taxCategoryCode),
        kind: pricing.labor.price.configuredPriceVersionId ? "inventory_internal_price" : pricing.labor.price.sellingPolicyVersionId ? "inventory_selling_policy" : "labor_rate",
        id: input.formData.laborProduct?.productId || "labor",
        priceVersionId: pricing.labor.price.rateVersionId || pricing.labor.price.sellingPolicyVersionId || pricing.labor.price.configuredPriceVersionId || null,
        pricingFingerprint: pricing.fingerprint,
      },
    });
  }
  if (!lines.length) conflict("CUSTOMER_DOCUMENT_EMPTY_ESTIMATE", "Add priced labor or parts before previewing an Estimate.");
  const adjusted = applyAdjustments(lines, adjustments, context, profile, draft.companyId);
  const sourceFingerprint = taxAwareFingerprint(pricing.fingerprint, adjusted.lines);
  return sourceProjection({
    source: { kind: "draft", id: draft.id, version: draft.version, assetId: input.assetId },
    formData: input.formData,
    concern: input.concern,
    pricingFingerprint: sourceFingerprint,
    ...adjusted,
    profile,
  });
}

async function workorderFinancialSource(context, source, adjustments, profile, dependencies) {
  const read = dependencies.readWorkorderFinancialSource || readLockedWorkorderFinancialSource;
  if (!dependencies.client) conflict("CUSTOMER_DOCUMENT_WORKORDER_SOURCE_UNAVAILABLE", "Workorder financial sources require a transaction-bound read.");
  let actual;
  try {
    actual = await read({ companyId: dependencies.companyId, locationId: dependencies.locationId, workorderId: source.id }, dependencies.client);
  } catch (error) {
    if (error?.code === "CUSTOMER_DOCUMENT_WORKORDER_NOT_FOUND") throw resourceNotFound("Workorder");
    if (error?.code === "CUSTOMER_DOCUMENT_SELLING_PRICE_REQUIRED") {
      conflict(error.code, error.priceDiagnostic || "Every Workorder labor and part line must have an exact selected-price snapshot.");
    }
    throw error;
  }
  const { workorder } = actual;
  const formData = workorder.formData || {};
  const retainQuotedTax = actual.quoteTaxProfileVersionId != null && profile.taxProfileVersionId != null
    && String(actual.quoteTaxProfileVersionId) === String(profile.taxProfileVersionId);
  const lines = actual.parts.map((row) => {
    if (row.currency !== profile.defaultCurrency) conflict("CUSTOMER_DOCUMENT_CURRENCY_MISMATCH", "Workorder prices must use the profile currency.");
    const legacyLineType = row.lineType === "labor" || (row.sourceKind === "no_stock_line" && row.unit === "hr") ? "labor" : "part";
    const frozenTaxEvidence = retainQuotedTax ? row.frozenTaxEvidence : null;
    const lineType = frozenTaxEvidence ? legacyLineType
      : catalogLineType(row.taxCategoryCode, row.trackingMode === "no_stock" || row.sourceKind === "no_stock_line", legacyLineType);
    return {
      id: row.quoteLineId || `part-usage:${row.usageId}`,
      type: lineType,
      description: row.description,
      quantity: row.quantity,
      unit: row.unit,
      unitPrice: row.unitPrice,
      sourceTotal: row.totalPrice,
      priceBasis: row.selection || "selling_price",
      manualOverride: row.manualOverride,
      discountEligible: true,
      ...taxEvidence(profile, row.taxCategoryCode, frozenTaxEvidence, lineType, {
        label: row.partNumber || row.description || row.catalogPartId || row.usageId,
        owner: "inventory",
      }),
      source: { ...sourceTaxEvidence(profile, row.taxCategoryCode, frozenTaxEvidence), kind: `workorder_${row.sourceKind}`, id: row.usageId, priceVersionId: row.priceSnapshotId, pricingFingerprint: actual.pricingFingerprint },
    };
  });
  if (actual.labor) {
    if (actual.labor.currency !== profile.defaultCurrency) conflict("CUSTOMER_DOCUMENT_CURRENCY_MISMATCH", "Workorder prices must use the profile currency.");
    const frozenTaxEvidence = retainQuotedTax ? actual.labor.frozenTaxEvidence : null;
    lines.unshift({
      id: "labor", type: "labor",
      description: actual.labor.description,
      quantity: actual.labor.hours, unit: actual.labor.uomCode || "hr", unitPrice: actual.labor.unitPrice,
      sourceTotal: actual.labor.totalPrice,
      priceBasis: actual.labor.selection || "selling_price",
      manualOverride: actual.labor.manualOverride, discountEligible: true,
      ...taxEvidence(profile, actual.labor.taxCategoryCode, frozenTaxEvidence, "labor", {
        label: actual.labor.description || actual.labor.productId,
        owner: "labor_product",
      }),
      source: { ...sourceTaxEvidence(profile, actual.labor.taxCategoryCode, frozenTaxEvidence), kind: "workorder_labor", id: actual.labor.productId, priceVersionId: actual.labor.id, pricingFingerprint: actual.pricingFingerprint },
    });
  }
  if (!lines.length) conflict("CUSTOMER_DOCUMENT_EMPTY_ESTIMATE", "Add priced labor or parts before previewing an Estimate.");
  // Only the staff summary sets this internal flag to inspect immutable selected
  // prices. Preview and issue still authorize every newly proposed override.
  const adjusted = applyAdjustments(lines, adjustments, context, profile, dependencies.companyId || workorder.companyId, dependencies.readOnlyFinancialSource === true);
  const sourceFingerprint = taxAwareFingerprint(actual.pricingFingerprint, adjusted.lines);
  return sourceProjection({
    source: { kind: "workorder", id: workorder.id, version: workorder.progressVersion, assetId: workorder.assetId },
    formData,
    concern: workorder.concern,
    repairDescription: workorder.workPerformed || workorder.diagnosis || "",
    unit: {
      id: workorder.assetId || null,
      label: workorder.asset?.unitNo || "Customer unit",
      vin: workorder.asset?.vin || null,
      make: workorder.asset?.make || null,
      model: workorder.asset?.model || null,
      year: workorder.asset?.year || null,
    },
    pricingFingerprint: sourceFingerprint,
    documentType: dependencies.documentType || "estimate",
    basis: dependencies.documentType === "invoice" ? "actual" : "estimated",
    ...adjusted,
    profile,
  });
}

export function buildCustomerDocumentSource(context, source, adjustments, profile, dependencies = {}) {
  if (source.kind === "draft") return draftFinancialSource(context, source, adjustments, profile, dependencies);
  return workorderFinancialSource(context, source, adjustments, profile, dependencies);
}
