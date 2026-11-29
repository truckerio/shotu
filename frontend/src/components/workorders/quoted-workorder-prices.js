import { getUnitDefinition } from "../../../../shared/units-of-measure.js";

const UNAVAILABLE = { status: "unavailable" };

export function quotedPriceContext(detail) {
  const quote = detail?.modules?.parts?.data?.quotedPrices ?? detail?.quotedPrices;
  if (!quote && detail?.workorder?.formData?.quotationVersion !== 1) return null;
  if (!quote?.revisionId || typeof quote.currency !== "string" || !/^[A-Z]{3}$/.test(quote.currency)
    || !Array.isArray(quote.lines) || !quote.lines.length) {
    return UNAVAILABLE;
  }
  return quote;
}

function matchesUnit(line, uomCode) {
  const unit = getUnitDefinition(uomCode);
  return unit?.code && getUnitDefinition(line.unit)?.code === unit.code;
}

function displayRates(quote, lines) {
  if (!lines.length || new Set(lines.map((line) => line.lineId)).size !== lines.length
    || lines.some((line) => !/^\d+(?:\.\d+)?$/.test(line.unitPrice) || !Number.isFinite(Number(line.unitPrice)))) {
    return UNAVAILABLE;
  }
  return {
    status: "available",
    currency: quote.currency,
    unit: getUnitDefinition(lines[0].unit).symbol,
    multiple: new Set(lines.map((line) => Number(line.unitPrice))).size > 1,
    lines,
  };
}

export function quotedPartRate(quote, { catalogPartId, uomCode, trackingMode, taxCategoryCode, quoteLineId }) {
  if (!quote) return null;
  if (!quote.lines) return UNAVAILABLE;
  const laborCategory = ["ordinary_repair_labor", "fabrication_labor"].includes(taxCategoryCode);
  const type = trackingMode === "no_stock" && (laborCategory || getUnitDefinition(uomCode)?.code === "hr") ? "labor" : "part";
  const matchesCatalog = (line) => catalogPartId && line.catalogPartId === catalogPartId;
  const matchesPart = (line) => matchesCatalog(line) && line.type === type;
  if (quoteLineId) {
    const lines = quote.lines.filter((line) => line.lineId === quoteLineId);
    return lines.length === 1 && matchesCatalog(lines[0]) && ["part", "labor"].includes(lines[0].type)
      && matchesUnit(lines[0], uomCode)
      ? displayRates(quote, lines)
      : UNAVAILABLE;
  }
  // An added hourly service has no quote-line identity. Its catalog match alone
  // cannot distinguish it from different work quoted for the same service.
  if (type === "labor") return null;
  const candidates = quote.lines.filter(matchesPart);
  if (!candidates.length) return null;
  return displayRates(quote, candidates.filter((line) => matchesUnit(line, uomCode)));
}

export function quotedLaborRate(quote, productId, uomCode) {
  if (!quote || !productId) return null;
  if (!quote.lines) return UNAVAILABLE;
  const candidates = quote.lines.filter((line) => line.lineId === "labor" && line.type === "labor" && line.laborProductId === productId);
  if (!candidates.length) return null;
  return displayRates(quote, candidates.filter((line) => matchesUnit(line, uomCode)));
}
