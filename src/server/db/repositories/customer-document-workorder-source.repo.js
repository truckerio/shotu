import { quotationActuals } from '../../modules/customer-documents/quotation-actuals.js';
import { canonicalFinancialHash } from "../../modules/customer-documents/customer-financial-calculator.js";

function sourceError(code, priceDiagnostic) {
  const error = new Error(priceDiagnostic || code);
  error.code = code;
  if (priceDiagnostic) error.priceDiagnostic = priceDiagnostic;
  throw error;
}

function asText(value) {
  return value === null || value === undefined ? null : String(value);
}

/**
 * Reads and locks the complete billable Workorder scope through one transaction client.
 * Workorder mutators lock the Workorder row first, so this row lock serializes the
 * version, usage lifecycle and immutable price-snapshot selection as one source view.
 */
export async function readLockedWorkorderFinancialSource(input, client) {
  if (!client?.query) throw new TypeError("A transaction client is required for Workorder financial sources.");
  const workorder = (await client.query(
    `select wo.id,wo.company_id,wo.location_id,wo.asset_id,wo.status,wo.progress_version,
            wo.concern,wo.diagnosis,wo.work_performed,wo.form_data,wo.mechanic_done_at,
            asset.unit_no,asset.vin,asset.make,asset.model,asset.year,asset.owner_name
       from operational_workorders wo
       left join assets asset on asset.company_id=wo.company_id and asset.id=wo.asset_id
      where wo.company_id=$1 and wo.location_id=$2 and wo.id=$3
      for update of wo`,
    [input.companyId, input.locationId, input.workorderId],
  )).rows[0];
  if (!workorder) sourceError("CUSTOMER_DOCUMENT_WORKORDER_NOT_FOUND");

  const serialized = (await client.query(
    `select usage.id,usage.status,usage.catalog_part_id,usage.uom_code,
            catalog.part_number,catalog.description,catalog.tax_category_code,
            price.id price_snapshot_id,price.selection,price.unit_price,price.quantity price_quantity,
            price.total_price,price.currency,price.selling_policy_version_id,
            price.manual_override,price.base_unit_price
       from workorder_serialized_part_usages usage
       join parts_catalog catalog on catalog.company_id=usage.company_id and catalog.id=usage.catalog_part_id
       left join lateral (
         select snapshot.* from workorder_part_price_snapshots snapshot
          where snapshot.company_id=usage.company_id and snapshot.serialized_usage_id=usage.id
          order by snapshot.created_at desc,snapshot.id desc limit 1
       ) price on true
      where usage.company_id=$1 and usage.workorder_id=$2
        and usage.status in ('issued','reserved','installed_pending_approval','installed')
      order by usage.id
      for share of usage,catalog`,
    [input.companyId, input.workorderId],
  )).rows;

  const aggregate = (await client.query(
    `select usage.id,usage.status,usage.catalog_part_id,usage.uom_code,usage.repair_order,
            usage.quantity+usage.adjustment_total effective_quantity,
            catalog.part_number,catalog.description,catalog.tax_category_code,
            price.id price_snapshot_id,price.selection,price.unit_price,price.quantity price_quantity,
            price.total_price,price.currency,price.selling_policy_version_id,
            price.manual_override,price.base_unit_price
       from workorder_aggregate_part_usages usage
       join parts_catalog catalog on catalog.company_id=usage.company_id and catalog.id=usage.catalog_part_id
       left join lateral (
         select snapshot.* from workorder_part_price_snapshots snapshot
          where snapshot.company_id=usage.company_id and snapshot.aggregate_usage_id=usage.id
          order by snapshot.created_at desc,snapshot.id desc limit 1
       ) price on true
      where usage.company_id=$1 and usage.workorder_id=$2
        and usage.status in ('reserved','installed_pending_approval','consumed')
        and usage.quantity+usage.adjustment_total>0
      order by usage.id
      for share of usage,catalog`,
    [input.companyId, input.workorderId],
  )).rows;

  const noStockSnapshots = (await client.query(
    `select snapshot.*,catalog.part_number,catalog.description,catalog.tax_category_code
       from workorder_part_price_snapshots snapshot
       join parts_catalog catalog
         on catalog.company_id=snapshot.company_id and catalog.id=snapshot.catalog_part_id
      where snapshot.company_id=$1 and snapshot.workorder_id=$2
        and snapshot.no_stock_line_id is not null
      order by snapshot.no_stock_line_id,snapshot.created_at desc,snapshot.id desc`,
    [input.companyId, input.workorderId],
  )).rows;

  const labor = (await client.query(
    `select snapshot.*,product.name product_name,product.description product_description,product.uom_code product_uom_code,
            product.tax_category_code
       from workorder_labor_price_snapshots snapshot
       join local_labor_products product
         on product.company_id=snapshot.company_id and product.id=snapshot.labor_product_id
      where snapshot.company_id=$1 and snapshot.workorder_id=$2
      order by snapshot.created_at desc,snapshot.id desc limit 1
      for share of snapshot,product`,
    [input.companyId, input.workorderId],
  )).rows[0] || null;

  const formData = workorder.form_data || {};

  const missingPrices = [];
  const currentNoStockParts = new Map((Array.isArray(formData.parts) ? formData.parts : [])
    .filter((part) => part?.noStockLineId)
    .map((part) => [part.noStockLineId, part]));
  const seenNoStockLines = new Set();
  const noStock = [];
  for (const snapshot of noStockSnapshots) {
    const part = currentNoStockParts.get(snapshot.no_stock_line_id);
    if (!part) continue;
    if (seenNoStockLines.has(snapshot.no_stock_line_id)) continue;
    seenNoStockLines.add(snapshot.no_stock_line_id);
    if (part.catalogPartId !== snapshot.catalog_part_id
      || (part.uomCode || "ea") !== snapshot.uom_code
      || Number(part.qty) !== Number(snapshot.quantity)) {
      missingPrices.push(`Part ${snapshot.part_number || snapshot.description || "no-stock"} (line ${snapshot.no_stock_line_id})`);
    }
    noStock.push({
      ...snapshot,
      id: snapshot.no_stock_line_id,
      status: "recorded",
      repair_order: part.repairOrder || "",
      quantity: asText(part.qty),
      price_snapshot_id: snapshot.id,
      price_quantity: snapshot.quantity,
      sourceKind: "no_stock_line",
    });
  }
  for (const [id, part] of currentNoStockParts) {
    if (!seenNoStockLines.has(id)) missingPrices.push(`Part ${part.partNo || "no-stock"} (line ${id})`);
  }
  const quoted = quotationActuals(workorder, serialized, aggregate, labor, noStock);
  const expectedLaborHours = Number(formData.laborHours || 0);
  if (expectedLaborHours > 0 && (!labor || Number(labor.hours) !== expectedLaborHours
    || (formData.laborProduct?.productId && labor.labor_product_id !== formData.laborProduct.productId)
    || (labor.uom_code || labor.product_uom_code || "hr") !== (formData.laborProduct?.uomCode || "hr"))) {
    missingPrices.push("Labor");
  }
  const partRows = [
    ...serialized.map((row) => ({ ...row, quantity: "1", sourceKind: "serialized_usage" })),
    ...aggregate.map((row) => ({ ...row, quantity: asText(row.effective_quantity), sourceKind: "aggregate_usage" })),
    ...noStock,
  ];
  for (const row of partRows) {
    if (!row.price_snapshot_id || !["selling_price", "batch_cost", "internal_cost"].includes(row.selection)
      || (row.sourceKind === "no_stock_line" && row.selection === "batch_cost")
      || Number(row.price_quantity) !== Number(row.quantity)) {
      missingPrices.push(`Part ${row.part_number || row.description || "usage"} (usage ${row.id})`);
    }
  }
  if (expectedLaborHours > 0 && labor && !["selling_price", "internal_cost"].includes(labor.selection)) missingPrices.push("Labor");
  if (!quoted) {
  if (missingPrices.length) {
    const guidance = ["closed", "odoo_entered", "cancelled"].includes(workorder.status)
      ? "This closed historical Workorder cannot be repriced through the normal selection flow."
      : "Save the current lines and select a price source for each listed line.";
    sourceError("CUSTOMER_DOCUMENT_SELLING_PRICE_REQUIRED", `${[...new Set(missingPrices)].join("; ")} requires an exact selected-price snapshot. ${guidance}`);
  }
  }
  const currentLabor = expectedLaborHours > 0 ? labor : null;
  const quoteLines = new Map((formData.customerQuote?.snapshot?.lines || []).map((line) => [line.id, line]));
  const frozenTaxEvidence = (line) => line ? ({
    taxCategory: line.taxCategory,
    taxTreatment: line.taxTreatment,
    taxComponents: line.taxComponents || [],
    ...(line.source?.transactionContext ? { transactionContext: line.source.transactionContext } : {}),
    ...(line.source?.taxSetupVersion ? { taxSetupVersion: String(line.source.taxSetupVersion) } : {}),
    ...(line.source?.taxPolicyVersion ? { taxPolicyVersion: String(line.source.taxPolicyVersion) } : {}),
  }) : null;
  const quotedCatalogIds = [...new Set([...quoteLines.values()]
    .filter((line) => line?.source?.kind === "inventory_part" && line.source.id)
    .map((line) => line.source.id))];
  const quotedCatalogCategories = quotedCatalogIds.length ? (await client.query(
    `select id,tracking_mode,tax_category_code from parts_catalog
      where company_id=$1 and id=any($2::uuid[])
      for share`,
    [input.companyId, quotedCatalogIds],
  )).rows : [];
  const quotedLaborCategory = quoted?.labor?.productId ? (await client.query(
    `select id,tax_category_code from local_labor_products
      where company_id=$1 and id=$2
      for share`,
    [input.companyId, quoted.labor.productId],
  )).rows[0] : null;
  const canonicalCatalogById = new Map([
    ...partRows.map((row) => [row.catalog_part_id, { trackingMode: row.sourceKind === "no_stock_line" ? "no_stock" : null,
      taxCategoryCode: row.tax_category_code || null }]),
    ...quotedCatalogCategories.map((row) => [row.id, { trackingMode: row.tracking_mode,
      taxCategoryCode: row.tax_category_code || null }]),
  ]);
  if (quoted) {
    quoted.parts = quoted.parts.map((row) => {
      const frozen = frozenTaxEvidence(quoteLines.get(row.quoteLineId));
      const catalog = canonicalCatalogById.get(row.catalogPartId);
      return { ...row, trackingMode: catalog?.trackingMode || null,
        taxCategoryCode: catalog?.taxCategoryCode || null, frozenTaxEvidence: frozen };
    });
    if (quoted.labor) {
      const frozen = frozenTaxEvidence(quoteLines.get("labor"));
      quoted.labor = { ...quoted.labor,
        taxCategoryCode: quotedLaborCategory?.tax_category_code || labor?.tax_category_code || null,
        frozenTaxEvidence: frozen };
    }
  }

  const pricingEvidence = [
    ...(currentLabor ? [{ kind: "labor", id: currentLabor.id, sourceId: currentLabor.labor_product_id, quantity: asText(currentLabor.hours), unit: currentLabor.uom_code || currentLabor.product_uom_code || "hr", unitPrice: asText(currentLabor.unit_price), total: asText(currentLabor.total_price), currency: currentLabor.currency }] : []),
    ...partRows.map((row) => ({ kind: row.sourceKind, id: row.price_snapshot_id, sourceId: row.id, quantity: row.quantity, unitPrice: asText(row.unit_price), total: asText(row.total_price), currency: row.currency })),
  ];
  const pricingFingerprint = canonicalFinancialHash({ workorderId: workorder.id, pricingEvidence });
  return {
    workorder: {
      id: workorder.id,
      companyId: workorder.company_id,
      locationId: workorder.location_id,
      assetId: workorder.asset_id,
      status: workorder.status,
      progressVersion: Number(workorder.progress_version),
      concern: workorder.concern || "",
      diagnosis: workorder.diagnosis || "",
      workPerformed: workorder.work_performed || "",
      mechanicDoneAt: workorder.mechanic_done_at || null,
      formData,
      asset: {
        unitNo: workorder.unit_no || formData.unitNo || "",
        vin: workorder.vin || formData.vinNo || null,
        make: workorder.make || null,
        model: workorder.model || formData.model || null,
        year: workorder.year || null,
        ownerName: workorder.owner_name || null,
      },
    },
    labor: currentLabor ? {
      id: labor.id,
      productId: labor.labor_product_id,
      description: labor.product_description || labor.product_name || "Labor",
      hours: asText(labor.hours),
      uomCode: labor.uom_code || labor.product_uom_code || "hr",
      unitPrice: asText(labor.unit_price),
      totalPrice: asText(labor.total_price),
      currency: labor.currency,
      rateVersionId: labor.rate_version_id,
      selection: labor.selection,
      sellingPolicyVersionId: labor.selling_policy_version_id || null,
      manualOverride: labor.manual_override === true,
      taxCategoryCode: labor.tax_category_code || null,
      ...(quoted?.labor ? { frozenTaxEvidence: frozenTaxEvidence(quoteLines.get("labor")) } : {}),
    } : null,
    parts: partRows.map((row) => ({
      usageId: row.id,
      sourceKind: row.sourceKind,
      status: row.status,
      catalogPartId: row.catalog_part_id,
      partNumber: row.part_number || null,
      description: row.repair_order || row.description || row.part_number || "Part",
      quantity: row.quantity,
      unit: row.uom_code || "ea",
      priceSnapshotId: row.price_snapshot_id,
      sellingPolicyVersionId: row.selling_policy_version_id,
      selection: row.selection,
      unitPrice: asText(row.unit_price),
      totalPrice: asText(row.total_price),
      currency: row.currency,
      manualOverride: row.manual_override === true,
      taxCategoryCode: row.tax_category_code || null,
      ...(row.quoteLineId ? { frozenTaxEvidence: frozenTaxEvidence(quoteLines.get(row.quoteLineId)) } : {}),
    })),
    pricingFingerprint,
    quoteTaxProfileVersionId: formData.customerQuote?.snapshot?.taxProfileVersionId || null,
    ...(quoted || {}),
  };
}
