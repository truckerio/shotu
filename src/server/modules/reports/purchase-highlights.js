import {
  currencyMinorDigits,
  formatMinorUnits,
  multiplyFraction,
  normalizeFinancialDecimal,
  parseFinancialDecimal,
  roundHalfUp,
} from "../customer-documents/financial-money.js";

const quantityOf = (value) =>
  parseFinancialDecimal(value, { maximumScale: 3, maximumIntegerDigits: 18 });

function lineMinor(quantity, unitCost, currency) {
  const cost = parseFinancialDecimal(unitCost, {
    maximumScale: 4,
    maximumIntegerDigits: 14,
  });
  return roundHalfUp(
    multiplyFraction(quantity, cost),
    currencyMinorDigits(currency),
  );
}

export function receiptAmount(quantity, unitCost, currency) {
  if (unitCost == null || !currency) return null;
  try {
    return formatMinorUnits(
      lineMinor(quantityOf(quantity), unitCost, currency),
      currencyMinorDigits(currency),
    );
  } catch {
    return null;
  }
}

function add(map, key, fact) {
  const previous = map.get(key);
  if (previous) previous.amount += fact.amount;
  else map.set(key, fact);
}

// Rank within each currency or physical unit. A stable representative is
// displayed for ties, with the tie explicitly indicated.
function winners(map, label) {
  const groups = new Map();
  for (const [key, item] of map) {
    const group = item.currency || item.unit;
    const best = groups.get(group);
    if (!best || item.amount > best.amount) groups.set(group, { ...item, key });
    else if (item.amount === best.amount) {
      if (key < best.key) groups.set(group, { ...item, key, tied: true });
      else best.tied = true;
    }
  }
  return [...groups]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, item]) => ({
      label: item.tied ? `${label} (tie)` : label,
      name: item.name,
      ...(item.currency
        ? {
            currency: item.currency,
            value: formatMinorUnits(
              item.amount,
              currencyMinorDigits(item.currency),
            ),
          }
        : {
            unit: item.unit,
            value: normalizeFinancialDecimal(formatMinorUnits(item.amount, 3)),
          }),
      ...(item.creator ? { creator: item.creator } : {}),
    }));
}

// Input is the complete, already authorized and filtered receipt cohort.
export function purchaseHighlights(rows, { quantityOnly = false } = {}) {
  const orders = new Map(),
    parts = new Map(),
    suppliers = new Map();
  for (const row of rows) {
    let quantity;
    try {
      quantity = quantityOf(row.usable_quantity);
    } catch {
      continue;
    }
    if (quantity.numerator <= 0n) continue;
    const unit = row.uom_code;
    if (unit && row.part_number)
      add(parts, `${unit}\0${row.catalog_part_id || row.part_number}`, {
        name: row.part_number,
        amount: roundHalfUp(quantity, 3),
        unit,
      });
    if (quantityOnly || row.unit_cost == null || !row.currency) continue;
    const currency = row.currency.toUpperCase();
    let amount;
    try {
      amount = lineMinor(quantity, row.unit_cost, currency);
    } catch {
      continue;
    }
    if (row.purchase_order_id)
      add(orders, `${currency}\0${row.purchase_order_id}`, {
        name: row.order_number || "Unnumbered PO",
        amount,
        currency,
        creator: row.purchaser_name,
      });
    if (row.supplier_id)
      add(suppliers, `${currency}\0${row.supplier_id}`, {
        name: row.supplier_name || "Unnamed supplier",
        amount,
        currency,
      });
  }
  const order = winners(orders, "Largest PO · known value");
  return [
    ...order.map(({ creator, ...item }) => item),
    ...winners(parts, "Most purchased part"),
    ...winners(suppliers, "Top supplier · known value"),
    ...order.map((item) => ({
      label: `PO creator · ${item.name}`,
      name: item.creator || "Not recorded",
    })),
  ];
}
