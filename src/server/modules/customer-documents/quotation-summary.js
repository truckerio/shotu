import { formatMinorUnits, isSupportedFinancialCurrency, parseFinancialDecimal, roundHalfUp } from "./financial-money.js";

/** Display the original estimated gross amounts. Actual charges use the separate Workorder financial source. */
export function quotationPricingSummary(formData) {
  const quote = formData?.customerQuote;
  const lines = quote?.snapshot?.lines;
  const currency = quote?.snapshot?.totals?.currency;
  if (quote?.version !== 1 || !quote.revisionId || !Array.isArray(lines)
    || !lines.length || !isSupportedFinancialCurrency(currency)) return null;

  let parts = 0n;
  let labor = 0n;
  try {
    for (const line of lines) {
      const gross = roundHalfUp(parseFinancialDecimal(line?.gross, {
        maximumScale: 4, maximumIntegerDigits: 20,
      }), 4);
      if (line.type === "part") parts += gross;
      else if (line.type === "labor") labor += gross;
      else return null;
    }
  } catch {
    return null;
  }

  return {
    status: "complete",
    basis: "estimated",
    currency,
    partsTotal: formatMinorUnits(parts, 4),
    laborTotal: formatMinorUnits(labor, 4),
    grandTotal: formatMinorUnits(parts + labor, 4),
    missingCount: 0,
    rowCount: lines.length,
  };
}
