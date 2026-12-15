import { purchaseHighlights, receiptAmount } from "./purchase-highlights.js";
import { createHash } from "node:crypto";
import { getPool } from "../../db/pool.js";
import {
  addFraction,
  currencyMinorDigits,
  fraction,
  formatMinorUnits,
  isSupportedFinancialCurrency,
  parseFinancialDecimal,
  roundHalfUp,
} from "../customer-documents/financial-money.js";
import { InventoryError } from "../inventory/inventory.errors.js";
import { readPurchaseReceiptRows, readReportSupplierOptions } from "./purchase-receipts.repo.js";
import { reportDefinitionSchema } from "./reports.schemas.js";
import { authorizeReportScope } from "./reports-scope.js";

export const REPORT_EXPORT_MAX_ROWS = 5000;
const MAX_DAILY_TREND_DAYS = 45;

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
  return JSON.stringify(value);
}

function digest(value) {
  return createHash("sha256").update(canonical(value)).digest("hex");
}

function minor(value, currency) {
  if (value === null) return null;
  return roundHalfUp(parseFinancialDecimal(value, { maximumScale: 12, maximumIntegerDigits: 24 }), currencyMinorDigits(currency));
}

function compareDecimal(left, right) {
  const a = parseFinancialDecimal(left || "0", { maximumScale: 12, maximumIntegerDigits: 24 });
  const b = parseFinancialDecimal(right || "0", { maximumScale: 12, maximumIntegerDigits: 24 });
  const comparison = a.numerator * b.denominator - b.numerator * a.denominator;
  return comparison < 0n ? -1 : comparison > 0n ? 1 : 0;
}

function createLocalFormatter(timezone) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
    timeZoneName: "longOffset",
  });
}

function localTimestamp(iso, formatter) {
  const parts = Object.fromEntries(formatter.formatToParts(new Date(iso)).filter((part) => part.type !== "literal").map((part) => [part.type, part.value]));
  const localDateValue = `${parts.year}-${parts.month}-${parts.day}`;
  const match = /^(?:GMT|UTC)([+-])(\d{1,2})(?::(\d{2}))?$/.exec(parts.timeZoneName || "");
  const offset = match ? `${match[1]}${match[2].padStart(2, "0")}:${match[3] || "00"}` : "+00:00";
  return { localDate: localDateValue, display: `${localDateValue} ${parts.hour}:${parts.minute}:${parts.second} ${offset}` };
}

function href(params) {
  return `/?${new URLSearchParams({ adminView: "inventory", view: "inventory", inventorySection: "reports", ...params })}`;
}

function publicRow(row, localFormatter) {
  const currency = row.currency || null;
  const receivedAt = new Date(row.received_at).toISOString();
  const receivedLocal = localTimestamp(receivedAt, localFormatter);
  const receivedPurchaseValue = receiptAmount(row.usable_quantity, row.unit_cost, currency);
  const heldCostEvidence = receiptAmount(row.held_quantity, row.unit_cost, currency);
  const rejectedCostEvidence = receiptAmount(row.rejected_quantity, row.unit_cost, currency);
  let financialTreatment = receivedPurchaseValue ? "included" : "cost_unknown";
  if (Number(row.rejected_quantity) > 0) financialTreatment = receivedPurchaseValue ? "included_with_rejected_review" : "rejected_unreconciled";
  else if (Number(row.held_quantity) > 0) financialTreatment = receivedPurchaseValue ? "included_with_held_review" : "held_review";
  const evidence = [
    { type: "purchase_order", id: row.purchase_order_id, label: row.order_number, href: href({ inventorySection: "purchases", purchaseOrderId: row.purchase_order_id, taskLocation: row.location_id }) },
    { type: "delivery", id: row.delivery_id, label: row.reference || `Delivery ${String(row.delivery_id).slice(0, 8)}`, href: href({ inventorySection: "inbound", deliveryId: row.delivery_id, taskLocation: row.location_id }) },
  ];
  if (row.invoice_run_id) evidence.push({ type: "invoice", id: row.invoice_run_id, label: "Invoice evidence", href: href({ inventorySection: "inbound", invoiceRun: row.invoice_run_id, taskLocation: row.location_id }) });
  return {
    deliveryLineId: row.delivery_line_id,
    deliveryId: row.delivery_id,
    receiptLineId: row.receipt_line_id || null,
    purchaseOrderId: row.purchase_order_id,
    purchaseLineId: row.purchase_line_id,
    receivedAt,
    receivedLocalDate: receivedLocal.localDate,
    receivedDisplay: receivedLocal.display,
    orderNumber: row.order_number,
    reference: row.reference || "",
    supplier: { id: row.supplier_id, name: row.supplier_name },
    receivingLocation: { id: row.location_id, name: row.location_name },
    purchaser: { id: row.purchaser_id, name: row.purchaser_name || "" },
    part: { catalogPartId: row.catalog_part_id || null, partNumber: row.part_number, manufacturer: row.manufacturer || "", description: row.description || "" },
    uomCode: row.uom_code,
    currency,
    costSource: row.cost_source || "unknown",
    unitCost: row.unit_cost == null ? null : String(row.unit_cost),
    receiptLineTotalEvidence: row.line_total == null ? null : String(row.line_total),
    poCurrency: row.po_currency || null,
    poUnitPrice: row.po_unit_price == null ? null : String(row.po_unit_price),
    usableQuantity: String(row.usable_quantity || "0"),
    heldQuantity: String(row.held_quantity || "0"),
    rejectedQuantity: String(row.rejected_quantity || "0"),
    shortageQuantity: String(row.shortage_quantity || "0"),
    receivedPurchaseValue,
    heldCostEvidence,
    rejectedCostEvidence,
    financialTreatment,
    reason: row.reason || "",
    evidence,
  };
}

function localDate(iso, timezone) {
  return localTimestamp(iso, createLocalFormatter(timezone)).localDate;
}

function daysBetween(from, to) {
  return Math.floor((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
}

function weekKey(day) {
  const value = new Date(`${day}T00:00:00Z`);
  const weekday = value.getUTCDay() || 7;
  value.setUTCDate(value.getUTCDate() - weekday + 1);
  return value.toISOString().slice(0, 10);
}

function periodKey(row, definition) {
  const day = row.receivedLocalDate || localDate(row.receivedAt, definition.timezone);
  const span = daysBetween(definition.period.from, definition.period.to);
  if (span <= MAX_DAILY_TREND_DAYS) return { key: day, label: day, grain: "day" };
  if (span <= 180) {
    const key = weekKey(day);
    return { key, label: `Week of ${key}`, grain: "week" };
  }
  const key = day.slice(0, 7);
  return { key, label: key, grain: "month" };
}

function sumByCurrency(rows, field) {
  const totals = new Map();
  for (const row of rows) {
    if (!row.currency || row[field] === null) continue;
    const value = minor(row[field], row.currency);
    totals.set(row.currency, (totals.get(row.currency) || 0n) + value);
  }
  return [...totals.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([currency, value]) => ({
    id: `${field}:${currency}`,
    label: "Received purchase value",
    currency,
    value: formatMinorUnits(value, currencyMinorDigits(currency)),
  }));
}

function hasUnknownUsableCost(row) {
  return row.receivedPurchaseValue === null && Number(row.usableQuantity) > 0;
}

function coverage(rows) {
  const quantities = new Map();
  for (const row of rows) {
    let current = quantities.get(row.uomCode) || fraction(0n);
    try { current = addFraction(current, parseFinancialDecimal(row.usableQuantity || "0", { maximumScale: 3, maximumIntegerDigits: 18 })); } catch { continue; }
    quantities.set(row.uomCode, current);
  }
  return {
    rowCount: rows.length,
    supplierCount: new Set(rows.map((row) => row.supplier.id)).size,
    usableQuantityByUom: [...quantities.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([uomCode, value]) => ({
      uomCode,
      quantity: formatMinorUnits(roundHalfUp(value, 3), 3).replace(/(?:\.0+|(?<=\.[0-9]*?)0+)$/, "").replace(/\.$/, ""),
    })),
    knownValueRows: rows.filter((row) => row.receivedPurchaseValue !== null).length,
    unknownCostRows: rows.filter(hasUnknownUsableCost).length,
    heldRows: rows.filter((row) => Number(row.heldQuantity) > 0).length,
    rejectedRows: rows.filter((row) => Number(row.rejectedQuantity) > 0).length,
    shortageRows: rows.filter((row) => Number(row.shortageQuantity) > 0).length,
    reviewRows: rows.filter((row) => hasUnknownUsableCost(row) || Number(row.heldQuantity) > 0 || Number(row.rejectedQuantity) > 0 || Number(row.shortageQuantity) > 0).length,
  };
}

function coverageNotices(value) {
  return [
    value.unknownCostRows ? `${value.unknownCostRows} received row${value.unknownCostRows === 1 ? " has" : "s have"} unknown recorded cost.` : "",
    value.heldRows ? `${value.heldRows} row${value.heldRows === 1 ? " has" : "s have"} held quantity shown outside received purchase value.` : "",
    value.rejectedRows ? `${value.rejectedRows} row${value.rejectedRows === 1 ? " has" : "s have"} rejected quantity with unreconciled financial treatment.` : "",
    value.shortageRows ? `${value.shortageRows} shortage row${value.shortageRows === 1 ? " is" : "s are"} excluded from value.` : "",
  ].filter(Boolean);
}

function highestUnitCosts(rows) {
  const facts = [];
  for (const group of Map.groupBy(rows, row => JSON.stringify([row.currency, row.uomCode])).values()) {
    const priced = group.filter(row => row.unitCost != null && row.currency && row.uomCode);
    if (!priced.length) continue;
    const best = priced.reduce((a,b) => compareDecimal(a.unitCost,b.unitCost) >= 0 ? a : b);
    const tied = priced.some(row => row !== best && compareDecimal(row.unitCost,best.unitCost) === 0);
    facts.push({
      label: `Highest unit cost · ${best.uomCode}${tied ? " (tie)" : ""}`,
      name: [best.part.partNumber, best.supplier.name].filter(Boolean).join(" · "),
      currency: best.currency, value: best.unitCost,
    });
  }
  return facts;
}

function sortRows(rows, definition) {
  const result = [...rows];
  if (definition.sort === "oldest") result.sort((a, b) => a.receivedAt.localeCompare(b.receivedAt) || a.deliveryLineId.localeCompare(b.deliveryLineId));
  else if (definition.sort === "highest_unit_cost") result.sort((a, b) => compareDecimal(b.unitCost, a.unitCost) || b.receivedAt.localeCompare(a.receivedAt));
  else result.sort((a, b) => b.receivedAt.localeCompare(a.receivedAt) || b.deliveryLineId.localeCompare(a.deliveryLineId));
  return result;
}

function trend(rows, definition) {
  const groups = new Map();
  for (const row of rows) {
    if (!row.currency || row.receivedPurchaseValue === null) continue;
    const period = periodKey(row, definition);
    const id = `${row.currency}:${period.key}`;
    const current = groups.get(id) || { ...period, currency: row.currency, value: 0n, evidenceIds: [] };
    current.value += minor(row.receivedPurchaseValue, row.currency);
    current.evidenceIds.push(row.deliveryLineId);
    groups.set(id, current);
  }
  return [...groups.values()].sort((a, b) => a.key.localeCompare(b.key) || a.currency.localeCompare(b.currency)).map((entry) => ({
    key: entry.key,
    label: entry.label,
    currency: entry.currency,
    value: formatMinorUnits(entry.value, currencyMinorDigits(entry.currency)),
    evidenceIds: entry.evidenceIds,
    grain: entry.grain,
  }));
}

function dailyTrendPoints(points, rows, { from, to }) {
  const days = new Map();
  const date = new Date(`${from}T00:00:00Z`);
  const dayCount = daysBetween(from, to);
  for (let index = 0; index < dayCount; index += 1) {
    days.set(date.toISOString().slice(0, 10), { receiptLineCount: 0, unknownByCurrency: new Map() });
    date.setUTCDate(date.getUTCDate() + 1);
  }

  const recordedPoints = new Map(points.map((point) => [`${point.currency}:${point.key}`, point]));
  const currencies = new Set(points.map((point) => point.currency));
  for (const row of rows) {
    const day = days.get(row.receivedLocalDate);
    if (!day) continue;
    day.receiptLineCount += 1;
    if (!hasUnknownUsableCost(row)) continue;
    const currency = isSupportedFinancialCurrency(row.currency) ? row.currency : null;
    if (currency) currencies.add(currency);
    day.unknownByCurrency.set(currency, (day.unknownByCurrency.get(currency) || 0) + 1);
  }

  return [...currencies].flatMap((currency) => {
    const zero = formatMinorUnits(0n, currencyMinorDigits(currency));
    return [...days].map(([key, { receiptLineCount, unknownByCurrency }]) => {
      const recorded = recordedPoints.get(`${currency}:${key}`);
      const unknownCostRows = (unknownByCurrency.get(currency) || 0) + (unknownByCurrency.get(null) || 0);
      const value = recorded?.value ?? (unknownCostRows ? null : zero);
      let valueStatus = "known";
      if (!receiptLineCount) valueStatus = "no_receipts";
      else if (unknownCostRows) valueStatus = recorded ? "partial" : "unknown";
      return { key, label: key, currency, value, evidenceIds: recorded?.evidenceIds || [], grain: "day", receiptLineCount, unknownCostRows, valueStatus };
    });
  });
}

function receiptPreview(rows, currency) {
  const deliveries = new Set();
  const suppliers = new Map();
  let receiptLineCount = 0;
  let unknownCostRows = 0;
  for (const row of rows) {
    const unknown = hasUnknownUsableCost(row);
    // An unassigned usable cost makes every currency in this scope incomplete.
    if (row.currency !== currency && !(unknown && !isSupportedFinancialCurrency(row.currency))) continue;
    receiptLineCount += 1;
    if (unknown) unknownCostRows += 1;
    deliveries.add(row.deliveryId);
    suppliers.set(row.supplier.id, row.supplier.name);
  }
  return {
    receiptCount: deliveries.size,
    supplierCount: suppliers.size,
    supplierName: suppliers.size === 1 ? suppliers.values().next().value : null,
    receiptLineCount,
    currencyReceiptLineCount: receiptLineCount,
    unknownCostRows,
    valueStatus: unknownCostRows ? "partial" : "known",
  };
}

function supplierCharts(rows) {
  const bySupplier = Map.groupBy(rows, row => row.supplier.id);
  const groups = new Map();
  for (const row of rows) {
    if (!row.currency || row.receivedPurchaseValue === null) continue;
    const id = `${row.currency}:${row.supplier.id}`;
    const current = groups.get(id) || { key: row.supplier.id, label: row.supplier.name, currency: row.currency, value: 0n, evidenceIds: [] };
    current.value += minor(row.receivedPurchaseValue, row.currency);
    current.evidenceIds.push(row.deliveryLineId);
    groups.set(id, current);
  }
  return [...new Set([...groups.values()].map((entry) => entry.currency))].sort().map((currency) => ({
    id: `received-purchase-suppliers:${currency}`,
    kind: "bar",
    title: `Received purchase value by supplier · ${currency}`,
    xLabel: "Supplier",
    yLabel: `Value (${currency})`,
    currency,
    shareComplete: receiptPreview(rows, currency).unknownCostRows === 0,
    points: [...groups.values()].filter((entry) => entry.currency === currency)
      .sort((left, right) => left.label.localeCompare(right.label))
      .map((entry) => ({
        ...entry,
        ...receiptPreview(bySupplier.get(entry.key), currency),
        value: formatMinorUnits(entry.value, currencyMinorDigits(currency)),
      })),
  }));
}

function receiptValueCharts(rows, definition) {
  const points = trend(rows, definition);
  const { from, to } = definition.period;
  const isDaily = daysBetween(from, to) <= MAX_DAILY_TREND_DAYS;
  const chartPoints = isDaily ? dailyTrendPoints(points, rows, definition.period) : points;
  const byPeriod = Map.groupBy(rows, row => periodKey(row, definition).key);
  const trends = [...new Set(chartPoints.map((point) => point.currency))].map((currency) => ({
    id: `received-purchase-trend:${currency}`,
    kind: "line",
    title: `Received purchase value · ${currency}`,
    xLabel: isDaily ? "Receipt date" : "Receipt period",
    yLabel: `Value (${currency})`,
    currency,
    // Preserve the legacy all-currency daily receiptLineCount and gap statuses.
    points: chartPoints.filter((point) => point.currency === currency).map(point => ({
      ...receiptPreview(byPeriod.get(point.key) || [], currency),
      ...point,
    })),
  }));
  return { points, charts: [...trends, ...supplierCharts(rows)] };
}

function columns() {
  return [
    { id: "receivedAt", label: "Received", type: "date" },
    { id: "part", label: "Part", type: "text" },
    { id: "supplier", label: "Supplier", type: "text" },
    { id: "receivingLocation", label: "Shop", type: "text" },
    { id: "usableQuantity", label: "Usable quantity", type: "quantity" },
    { id: "unitCost", label: "Recorded unit cost", type: "money", currencyField: "currency" },
    { id: "receivedPurchaseValue", label: "Received purchase value", type: "money", currencyField: "currency" },
    { id: "evidence", label: "Evidence", type: "link" },
  ];
}

function title(kind) {
  return ({
    received_purchase_lines: "Received purchases",
    received_purchase_trend: "Received purchase value over time",
    expensive_received_purchases: "Expensive recorded unit costs",
    part_price_history: "Historical recorded part prices",
  })[kind];
}

function priceComparisons(rows) {
  const comparisons = new Map();
  const comparable = rows.filter(row => row.part.catalogPartId && row.uomCode && row.currency);
  const series = Map.groupBy(comparable, row => JSON.stringify([row.part.catalogPartId, row.uomCode, row.currency]));
  for (const group of series.values()) {
    const times = Map.groupBy(sortRows(group, { sort: "oldest" }), row => row.receivedAt);
    let previous = null;
    for (const matches of times.values()) {
      // No sequence can be inferred from IDs for receipts at the same instant.
      const current = matches.length === 1 ? matches[0] : null;
      if (current?.receivedPurchaseValue != null && previous?.receivedPurchaseValue != null) {
        const scaled = value => roundHalfUp(parseFinancialDecimal(value, { maximumScale: 4, maximumIntegerDigits: 14 }), 4);
        comparisons.set(current.deliveryLineId, {
          previousUnitCost: previous.unitCost,
          unitCostChange: formatMinorUnits(scaled(current.unitCost) - scaled(previous.unitCost), 4),
        });
      }
      previous = current;
    }
  }
  return comparisons;
}

function projectKind(rows, definition) {
  if (definition.kind === "received_purchase_trend") {
    const valueCharts = receiptValueCharts(rows, definition);
    const points = valueCharts.points;
    return {
      rows: points,
      charts: valueCharts.charts,
      columns: [
        { id: "label", label: "Period", type: "text" },
        { id: "value", label: "Received purchase value", type: "money", currencyField: "currency" },
      ],
    };
  }
  const sorted = sortRows(rows, definition);
  const comparisons = definition.kind === "part_price_history" ? priceComparisons(rows) : null;
  const charts = definition.kind === "part_price_history"
    ? [...new Set(sorted.filter((row) => row.currency && row.unitCost !== null).map((row) => row.currency))].map((currency) => ({
      id: `part-price-history:${currency}`,
      kind: "line",
      title: `Recorded unit price history · ${currency}`,
      xLabel: "Received date",
      yLabel: `Unit cost (${currency})`,
      currency,
      points: sorted.filter((row) => row.currency === currency && row.unitCost !== null).map((row) => ({
        key: row.deliveryLineId,
        label: row.receivedLocalDate,
        value: row.unitCost,
        supplierName: row.supplier.name,
        quantity: row.usableQuantity,
        uom: row.uomCode,
        partNumber: row.part.partNumber,
        previousUnitCost: null,
        unitCostChange: null,
        ...comparisons.get(row.deliveryLineId),
        evidenceIds: [row.deliveryLineId],
        href: row.evidence.find((item) => item.type === "delivery")?.href || null,
      })),
    })) : receiptValueCharts(sorted, definition).charts;
  return { rows: sorted, charts, columns: columns() };
}

async function readOnly(dependencies, callback) {
  const owned = !dependencies.client;
  const client = dependencies.client || await (dependencies.pool || getPool()).connect();
  try {
    await client.query("begin isolation level repeatable read read only");
    await client.query("set local statement_timeout = '5s'");
    const result = await callback(client);
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback").catch(() => {});
    throw error;
  } finally {
    if (owned) client.release();
  }
}

export async function withReportReadTransaction(dependencies, callback) {
  return readOnly(dependencies, callback);
}

export async function authorizeReportDefinition(definition, context, dependencies = {}) {
  const normalized = reportDefinitionSchema.parse(definition);
  const scope = await readOnly(dependencies, (client) => (dependencies.authorizeScope || authorizeReportScope)(normalized, context, { ...dependencies, client }));
  return { definition: normalized, scope };
}

export async function runReport(definition, context, dependencies = {}) {
  const normalized = reportDefinitionSchema.parse(definition);
  const generatedAt = (dependencies.now?.() || new Date()).toISOString();
  const localFormatter = createLocalFormatter(normalized.timezone);
  const generatedLocal = localTimestamp(generatedAt, localFormatter);
  const raw = await readOnly(dependencies, async (client) => {
    const scope = await (dependencies.authorizeScope || authorizeReportScope)(normalized, context, { ...dependencies, client });
    const dataset = await (dependencies.readRows || readPurchaseReceiptRows)(client, normalized, scope, { maximumRows: REPORT_EXPORT_MAX_ROWS });
    if (dataset.overflow) throw new InventoryError(`This report contains more than ${REPORT_EXPORT_MAX_ROWS.toLocaleString("en-US")} receipt rows. Narrow the dates or filters.`, { code: "REPORT_RESULT_TOO_LARGE", statusCode: 422 });
    const suppliers = await (dependencies.readSupplierOptions || readReportSupplierOptions)(client, normalized, scope);
    return { scope, sourceRows: dataset.rows, suppliers };
  });
  const receiptRows = raw.sourceRows.map((row) => publicRow(row, localFormatter));
  const projected = projectKind(receiptRows, normalized);
  const totals = sumByCurrency(receiptRows, "receivedPurchaseValue");
  const reportCoverage = coverage(receiptRows);
  const latestReceivedAt = receiptRows.reduce((latest, row) => latest > row.receivedAt ? latest : row.receivedAt, "") || null;
  const evidence = [...new Map(receiptRows.flatMap((row) => row.evidence).map((item) => [`${item.type}:${item.id}`, item])).values()];
  const exportDefinition = { ...normalized, page: 1, pageSize: REPORT_EXPORT_MAX_ROWS };
  const hashScope = { company: raw.scope.company, locations: raw.scope.locations };
  const exportHash = digest({ definition: exportDefinition, scope: hashScope, latestReceivedAt, coverage: reportCoverage, summaries: totals, rows: projected.rows, charts: projected.charts, evidence });
  const fullExport = dependencies.fullExport === true;
  const total = projected.rows.length;
  const start = fullExport ? 0 : (normalized.page - 1) * normalized.pageSize;
  const pageRows = fullExport ? projected.rows : projected.rows.slice(start, start + normalized.pageSize);
  const pagination = { page: fullExport ? 1 : normalized.page, pageSize: fullExport ? Math.max(1, total) : normalized.pageSize, total, pageCount: total ? Math.ceil(total / normalized.pageSize) : 0 };
  const notices = coverageNotices(reportCoverage);
  if (normalized.kind === "part_price_history") notices.push("Prices are historical receipt evidence for one catalog part and unit. Package, condition, supplier branch, delivery cost, and current availability are not established.");
  const effectiveScope = { company: raw.scope.company, locations: raw.scope.locations, period: normalized.period, dateBasis: "received_at", timezone: normalized.timezone };
  const result = {
    version: 1,
    definition: normalized,
    title: title(normalized.kind),
    kind: normalized.kind,
    effectiveScope,
    generatedAt,
    sourceFreshness: { asOf: generatedAt, asOfDisplay: generatedLocal.display, latestReceivedAt },
    coverage: { ...reportCoverage, notices },
    purchaseHighlights: [
      ...(normalized.kind === "expensive_received_purchases" ? highestUnitCosts(receiptRows) : []),
      ...purchaseHighlights(raw.sourceRows),
    ],
    summaries: totals.map((summary) => ({ ...summary, status: reportCoverage.unknownCostRows || reportCoverage.heldRows || reportCoverage.rejectedRows ? "partial" : "known" })),
    columns: projected.columns,
    rows: pageRows,
    charts: projected.charts,
    evidence,
    pagination,
    options: { suppliers: raw.suppliers },
    export: { rowCount: total, contentHash: exportHash, maximumRows: REPORT_EXPORT_MAX_ROWS },
    capabilities: { csv: true, pdf: true, xlsx: true },
  };
  result.contentHash = digest({ definition: normalized, exportContentHash: exportHash, rows: pageRows, pagination });
  return result;
}

export const reportServiceInternals = { amount: receiptAmount, canonical, compareDecimal, createLocalFormatter, digest, localDate, localTimestamp, periodKey, publicRow };
