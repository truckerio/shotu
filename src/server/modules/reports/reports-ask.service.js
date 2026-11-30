import { resolveReportEntities } from "./purchase-receipts.repo.js";
import { reportAskInputSchema, reportDefinitionSchema } from "./reports.schemas.js";
import { authorizeReportDefinition, runReport, withReportReadTransaction } from "./reports.service.js";
import { interpretReportQuestion } from "./reports-ask.provider.js";

function localToday(now, timezone) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const values = Object.fromEntries(parts.filter((part) => part.type !== "literal").map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function shift(day, amount) {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + amount);
  return date.toISOString().slice(0, 10);
}

function presetPeriod(period, now, timezone) {
  const today = localToday(now, timezone);
  const [year, month] = today.split("-").map(Number);
  if (period.preset === "unchanged") return null;
  if (period.preset === "custom") return { from: period.from, to: period.to, dateBasis: "received_at" };
  if (period.preset === "last_30_days") return { from: shift(today, -29), to: today, dateBasis: "received_at" };
  if (period.preset === "this_year") return { from: `${year}-01-01`, to: today, dateBasis: "received_at" };
  if (period.preset === "this_month") return { from: `${year}-${String(month).padStart(2, "0")}-01`, to: today, dateBasis: "received_at" };
  const lastMonthEnd = shift(`${year}-${String(month).padStart(2, "0")}-01`, -1);
  return { from: `${lastMonthEnd.slice(0, 7)}-01`, to: lastMonthEnd, dateBasis: "received_at" };
}

function clarification(message, choices = []) {
  return { state: "needs_clarification", clarification: { message, choices } };
}

function summary(definition) {
  const labels = {
    received_purchase_lines: "Recorded purchase-order receipts",
    received_purchase_trend: "Received purchase value trend",
    expensive_received_purchases: "Expensive recorded unit costs",
    part_price_history: "Historical recorded part prices",
  };
  return `${labels[definition.kind]} from ${definition.period.from} through ${definition.period.to}.`;
}

function applyEntityChoice(definition, kind, choice) {
  const next = structuredClone(definition);
  if (kind === "supplier") next.filters.supplierId = choice.id;
  else if (kind === "part") next.filters.catalogPartId = choice.id;
  else if (kind === "location") next.locationIds = [choice.id];
  return next;
}

function applyEntities(definition, resolutions) {
  let next = structuredClone(definition);
  const ambiguities = [];
  const byKind = new Map();
  for (const resolution of resolutions) {
    if (resolution.unsupported || resolution.kind === "truck") return clarification("Purchase receipt reports do not support truck-specific questions yet.");
    if (!resolution.choices.length) {
      const label = resolution.kind === "part" ? "part" : resolution.kind === "supplier" ? "supplier" : "shop";
      return clarification(`No matching ${label} was found in your authorized report scope.`);
    }
    const group = byKind.get(resolution.kind) || [];
    group.push(resolution);
    byKind.set(resolution.kind, group);
  }
  const normalized = [];
  for (const [kind, group] of byKind) {
    if (group.length === 1) {
      normalized.push(group[0]);
      continue;
    }
    const exactIds = group.every((resolution) => resolution.choices.length === 1 && !resolution.overflow)
      ? new Set(group.map((resolution) => resolution.choices[0].id))
      : new Set();
    if (exactIds.size === 1) normalized.push(group[0]);
    else {
      const label = kind === "part" ? "part" : kind === "supplier" ? "supplier" : "shop";
      return clarification(`This report supports only one ${label} filter at a time. Refine the question or choose one filter directly.`);
    }
  }
  for (const resolution of normalized) {
    if (resolution.choices.length === 1 && !resolution.overflow) next = applyEntityChoice(next, resolution.kind, resolution.choices[0]);
    else ambiguities.push(resolution);
  }
  if (ambiguities.length > 1) {
    return clarification("More than one requested filter is ambiguous. Refine the question or choose the part, supplier, and shop filters directly.");
  }
  if (ambiguities.length === 1) {
    const resolution = ambiguities[0];
    const label = resolution.kind === "part" ? "part" : resolution.kind === "supplier" ? "supplier" : "shop";
    const choices = resolution.choices.map((choice) => {
      const parsed = reportDefinitionSchema.safeParse(applyEntityChoice(next, resolution.kind, choice));
      return parsed.success ? { kind: resolution.kind, ...choice, definition: parsed.data } : null;
    }).filter(Boolean);
    if (choices.length !== resolution.choices.length) {
      return clarification("Choose the remaining required report filters before resolving this request.");
    }
    return clarification(`Choose one ${label} to run this report.`, choices);
  }
  return { definition: next };
}

function normalizedSort(kind, requested) {
  if (!requested) return kind === "expensive_received_purchases" ? "highest_unit_cost" : kind === "received_purchase_trend" || kind === "part_price_history" ? "oldest" : "newest";
  if (kind === "received_purchase_lines" || kind === "received_purchase_trend") return requested === "highest_unit_cost" ? (kind === "received_purchase_trend" ? "oldest" : "newest") : requested;
  return requested;
}

export async function askReport(input, context, dependencies = {}) {
  const parsed = reportAskInputSchema.parse(input);
  const authorized = await (dependencies.authorizeDefinition || authorizeReportDefinition)(parsed.definition, context, dependencies);
  const interpretation = await (dependencies.interpret || interpretReportQuestion)(
    { question: parsed.question, definition: authorized.definition },
    dependencies,
  );
  if (interpretation.clarification) return clarification("I can refine recorded purchase-order receipts by date, shop, supplier, exact catalog part, recorded unit cost, or trend. Complete spending, cards, bills, tires, and truck-specific reports are not available here yet.");
  const entityResolutions = interpretation.entitySearch.length
    ? await (dependencies.resolveEntities
      ? dependencies.resolveEntities(interpretation.entitySearch, authorized.scope)
      : withReportReadTransaction(dependencies, (client) => resolveReportEntities(client, interpretation.entitySearch, authorized.scope)))
    : [];
  const base = {
    ...authorized.definition,
    kind: interpretation.intent,
    filters: { ...authorized.definition.filters },
    period: presetPeriod(interpretation.period, dependencies.now?.() || new Date(), authorized.definition.timezone) || authorized.definition.period,
    sort: normalizedSort(interpretation.intent, interpretation.sort),
    page: 1,
  };
  if (interpretation.currency) base.filters.currency = interpretation.currency;
  if (interpretation.minUnitPrice) base.filters.minUnitPrice = interpretation.minUnitPrice;
  if (interpretation.intent !== "expensive_received_purchases") delete base.filters.minUnitPrice;
  const resolved = applyEntities(base, entityResolutions);
  if (resolved.state) return resolved;
  if (interpretation.intent === "part_price_history" && !resolved.definition.filters.catalogPartId) return clarification("Choose one exact catalog part for price history.");
  if (interpretation.intent === "part_price_history" && resolved.definition.sort === "highest_unit_cost" && !resolved.definition.filters.currency) return clarification("Choose one currency before sorting historical unit costs by amount.");
  if (interpretation.intent === "expensive_received_purchases") {
    if (!resolved.definition.filters.minUnitPrice) return clarification("Enter a recorded unit-cost threshold for expensive purchases.");
    if (!resolved.definition.filters.currency) return clarification("Choose one currency for the unit-cost threshold.");
  }
  const validated = reportDefinitionSchema.safeParse(resolved.definition);
  if (!validated.success) return clarification("That request needs a narrower supported purchase report and complete filters.");
  const result = await (dependencies.run || runReport)(validated.data, context, dependencies);
  return {
    state: "complete",
    interpretation: { intent: validated.data.kind, display: interpretation.display || (validated.data.kind === "received_purchase_trend" ? "chart" : "table"), summary: summary(validated.data) },
    definition: result.definition,
    result,
  };
}

export const reportAskServiceInternals = { applyEntities, localToday, presetPeriod, shift };
