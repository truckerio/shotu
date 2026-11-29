import { z } from "zod";
import { UOM_BY_CODE } from "../../../../shared/units-of-measure.js";
import { WORKORDER_ACCESS_MODES } from "../../../../shared/workorder-modules.js";
import { canViewWorkorderPrices } from "../../../../shared/workorder-pricing-access.js";
import { isSupportedFinancialCurrency } from "../customer-documents/financial-money.js";
import { isQuotedCatalogLaborLine } from "../customer-documents/quotation-actuals.js";

const uuid = z.uuid();
const legacyLaborSources = new Set(["labor_rate", "inventory_internal_price", "inventory_selling_policy"]);

export function canReadQuotedWorkorderPrices(viewerRole, canReadCustomerFinancials, partsAccess) {
  return ["office", "admin"].includes(viewerRole)
    && canViewWorkorderPrices(viewerRole)
    && canReadCustomerFinancials === true
    && [WORKORDER_ACCESS_MODES.READ, WORKORDER_ACCESS_MODES.WRITE, WORKORDER_ACCESS_MODES.REQUIRED].includes(partsAccess);
}

/** A frozen Estimate display projection. It carries no inventory or override provenance. */
export function quotedWorkorderPrices(quote) {
  const revisionId = quote?.revisionId;
  const currency = quote?.snapshot?.totals?.currency;
  const lines = quote?.snapshot?.lines;
  if (quote?.version !== 1 || !uuid.safeParse(revisionId).success || typeof currency !== "string"
    || !/^[A-Z]{3}$/.test(currency) || !isSupportedFinancialCurrency(currency)
    || !Array.isArray(lines) || !lines.length || lines.length > 500) return null;

  const lineIds = new Set();
  const prices = [];
  for (const line of lines) {
    if (!line) return null;
    const { id: lineId, type, unit, quantity, unitPrice, source } = line;
    if (typeof lineId !== "string" || !lineId || lineId !== lineId.trim() || lineId.length > 200 || lineIds.has(lineId)
      || typeof unit !== "string" || !Object.hasOwn(UOM_BY_CODE, unit)
      || typeof quantity !== "string" || !/^\d{1,9}(?:\.\d{1,3})?$/.test(quantity) || Number(quantity) <= 0
      || typeof unitPrice !== "string" || !/^\d{1,10}(?:\.\d{1,4})?$/.test(unitPrice)) return null;

    const price = { lineId, type, quantity, unit, unitPrice };
    if (source?.kind === "inventory_part" && (type === "part" || isQuotedCatalogLaborLine(line))
      && uuid.safeParse(source.id).success) {
      price.catalogPartId = source.id;
    } else if (lineId === "labor" && type === "labor" && ["ea", "hr"].includes(unit)
      && legacyLaborSources.has(source?.kind) && (source.id === "labor" || uuid.safeParse(source.id).success)) {
      price.laborProductId = source.id;
    } else {
      return null;
    }
    lineIds.add(lineId);
    prices.push(price);
  }
  return { revisionId, currency, lines: prices };
}
