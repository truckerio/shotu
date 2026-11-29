import { canonicalFinancialHash } from "./customer-financial-calculator.js";
import {
  formatMinorUnits,
  multiplyFraction,
  normalizeFinancialDecimal,
  parseFinancialDecimal,
  roundHalfUp,
} from "./financial-money.js";

const COMPLETED_STATUSES = new Set(["mechanic_done", "closed", "odoo_entered"]);
const PART_PRICE_SELECTIONS = new Set(["selling_price", "batch_cost", "internal_cost"]);
const LABOR_PRICE_SELECTIONS = new Set(["selling_price", "internal_cost"]);

function incomplete(message) {
  const error = new Error(message);
  error.code = "CUSTOMER_DOCUMENT_SELLING_PRICE_REQUIRED";
  error.priceDiagnostic = message;
  throw error;
}

function decimal(value) {
  return parseFinancialDecimal(value, { maximumIntegerDigits: 15 });
}

function quantityUnits(value) {
  return roundHalfUp(decimal(value), 3);
}

function total(quantity, unitPrice) {
  return formatMinorUnits(roundHalfUp(multiplyFraction(decimal(quantity), decimal(unitPrice)), 4), 4);
}

function identity(catalogPartId, unit) {
  return `${catalogPartId}:${unit}`;
}

export function isQuotedCatalogLaborLine(line) {
  return line.type === "labor" && line.source?.kind === "inventory_part" && ["hr", "ea"].includes(line.unit);
}

function currentNoStockRows(form, snapshots) {
  const byLineId = new Map(snapshots.map((snapshot) => [snapshot.id, snapshot]));
  return (Array.isArray(form.parts) ? form.parts : [])
    .filter((part) => part?.noStockLineId)
    .map((part) => {
      const snapshot = byLineId.get(part.noStockLineId);
      const unit = part.uomCode || "ea";
      const price = snapshot?.catalog_part_id === part.catalogPartId && snapshot.uom_code === unit ? snapshot : null;
      return {
        ...price,
        id: part.noStockLineId,
        quoteLineId: part.quoteLineId,
        catalog_part_id: part.catalogPartId,
        uom_code: unit,
        description: part.repairOrder || part.partNo,
        quantity: String(part.qty),
        sourceKind: "no_stock_line",
        status: "recorded",
      };
    });
}

function selectedPart(row) {
  if (!row.price_snapshot_id || !PART_PRICE_SELECTIONS.has(row.selection)
    || (row.sourceKind === "no_stock_line" && row.selection === "batch_cost")
    || Number(row.price_quantity) !== Number(row.quantity) || row.unit_price == null
    || row.total_price == null || !row.currency) {
    incomplete(`Select a current price for the added part ${row.description || row.part_number || row.catalog_part_id}.`);
  }
  return {
    usageId: row.id,
    sourceKind: row.sourceKind,
    status: row.status,
    catalogPartId: row.catalog_part_id,
    description: row.repair_order || row.description || row.part_number || "Part",
    quantity: row.quantity,
    unit: row.uom_code || "ea",
    priceSnapshotId: row.price_snapshot_id,
    sellingPolicyVersionId: row.selling_policy_version_id,
    selection: row.selection,
    unitPrice: String(row.unit_price),
    totalPrice: String(row.total_price),
    currency: row.currency,
    manualOverride: row.manual_override === true,
  };
}

function quotedPart(line, quote, quantity) {
  return {
    usageId: line.id,
    quoteLineId: line.id,
    sourceKind: "quotation_actual",
    status: "recorded",
    catalogPartId: line.source.id,
    description: line.description,
    quantity,
    unit: line.unit,
    priceSnapshotId: quote.revisionId,
    selection: line.priceBasis === "customer_override" ? "customer_override" : "selling_price",
    unitPrice: line.unitPrice,
    totalPrice: total(quantity, line.unitPrice),
    currency: quote.snapshot.totals.currency,
    manualOverride: false,
    ...(isQuotedCatalogLaborLine(line) ? { lineType: "labor" } : {}),
  };
}

function partQuantities(quotedByIdentity, actualByIdentity, workorderStatus) {
  const quantities = new Map();
  for (const [key, lines] of quotedByIdentity) {
    const actual = actualByIdentity.get(key) || 0n;
    const expected = lines.reduce((sum, line) => sum + quantityUnits(line.quantity), 0n);
    if (actual < expected && !COMPLETED_STATUSES.has(workorderStatus)) {
      incomplete("Allocate the missing quoted parts before billing this Workorder.");
    }
    if (actual === 0n) continue;
    if (actual === expected) {
      for (const line of lines) quantities.set(line.id, line.quantity);
      continue;
    }
    if (new Set(lines.map((line) => normalizeFinancialDecimal(line.unitPrice))).size > 1) {
      incomplete("The recorded quantity changed for a part quoted at different prices. Review its price allocation.");
    }
    // Preserve existing line IDs and use quote order when one price covers several lines.
    let remaining = actual;
    for (const [index, line] of lines.entries()) {
      const quoted = quantityUnits(line.quantity);
      const quantity = index === lines.length - 1 || quoted > remaining ? remaining : quoted;
      if (quantity > 0n) quantities.set(line.id, normalizeFinancialDecimal(formatMinorUnits(quantity, 3)));
      remaining -= quantity;
    }
  }
  return quantities;
}

function actualLabor(form, line, quote, snapshot) {
  const hours = String(form.laborHours || "").trim();
  if (Number(hours) <= 0) return null;
  const productId = form.laborProduct?.productId;
  const uomCode = form.laborProduct?.uomCode || "hr";
  if (line && line.source.id === productId && line.unit === uomCode) {
    const quantity = Number(hours) === Number(line.quantity) ? line.quantity : normalizeFinancialDecimal(hours);
    return {
      id: quote.revisionId,
      productId,
      description: line.description,
      hours: quantity,
      uomCode,
      unitPrice: line.unitPrice,
      totalPrice: total(quantity, line.unitPrice),
      currency: quote.snapshot.totals.currency,
      selection: line.priceBasis === "customer_override" ? "customer_override" : "selling_price",
      manualOverride: false,
    };
  }
  if (!snapshot?.id || !LABOR_PRICE_SELECTIONS.has(snapshot.selection)
    || Number(hours) !== Number(snapshot.hours) || snapshot.labor_product_id !== productId
    || (snapshot.uom_code || snapshot.product_uom_code || "hr") !== uomCode
    || snapshot.unit_price == null || snapshot.total_price == null || !snapshot.currency) {
    incomplete("Select a current price for the added or changed labor.");
  }
  return {
    id: snapshot.id,
    productId,
    description: snapshot.product_description || snapshot.product_name || "Labor",
    hours: String(snapshot.hours),
    uomCode,
    unitPrice: String(snapshot.unit_price),
    totalPrice: String(snapshot.total_price),
    currency: snapshot.currency,
    selection: snapshot.selection,
    manualOverride: snapshot.manual_override === true,
  };
}

export function quotationActuals(workorder, serialized, aggregate, laborSnapshot = null, noStockSnapshots = []) {
  const form = workorder.form_data || {};
  const quote = form.customerQuote;
  if (quote?.version !== 1) return null;
  const lines = quote.snapshot.lines || [];
  const partLines = lines.filter((line) => line.type === "part");
  const catalogLaborLines = new Map(lines.filter(isQuotedCatalogLaborLine).map((line) => [line.id, line]));
  const quotedCatalogLabor = new Map();
  const noStockRows = currentNoStockRows(form, noStockSnapshots).filter((row) => {
    const line = catalogLaborLines.get(row.quoteLineId);
    if (!line || line.source.id !== row.catalog_part_id || line.unit !== row.uom_code) return true;
    const quantity = Number(row.quantity) === Number(line.quantity) ? line.quantity : normalizeFinancialDecimal(row.quantity);
    quotedCatalogLabor.set(line.id, quantity);
    return false;
  });
  const actualRows = [
    ...serialized.map((row) => ({ ...row, quantity: "1", sourceKind: "serialized_usage" })),
    ...aggregate.map((row) => ({ ...row, quantity: String(row.effective_quantity), sourceKind: "aggregate_usage" })),
    ...noStockRows,
  ];
  const quotedByIdentity = Map.groupBy(partLines, (line) => identity(line.source.id, line.unit));
  const actualByIdentity = new Map();
  for (const row of actualRows) {
    const key = identity(row.catalog_part_id, row.uom_code || "ea");
    actualByIdentity.set(key, (actualByIdentity.get(key) || 0n) + quantityUnits(row.quantity));
  }
  const quantities = partQuantities(quotedByIdentity, actualByIdentity, workorder.status);
  const parts = lines.flatMap((line) => {
    const quantity = quantities.get(line.id) || quotedCatalogLabor.get(line.id);
    return quantity ? [quotedPart(line, quote, quantity)] : [];
  });
  for (const row of actualRows) {
    if (!quotedByIdentity.has(identity(row.catalog_part_id, row.uom_code || "ea"))) parts.push(selectedPart(row));
  }
  const labor = actualLabor(form, lines.find((line) => line.id === "labor" && line.type === "labor" && line.source?.kind !== "inventory_part"), quote, laborSnapshot);
  return {
    parts,
    labor,
    pricingFingerprint: canonicalFinancialHash({ quoteRevisionId: quote.revisionId, parts, labor }),
  };
}
