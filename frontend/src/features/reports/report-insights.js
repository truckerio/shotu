import { scaledPoints, decimalValue } from "./chart-values.js";

// The second label describes what a total actually includes, even for a
// single ungrouped result. Never infer a due date from an activity date.
export const reportMeasures = {
  low_stock: ["Lowest available", "Parts at or below minimum"],
  overdue_invoices: ["Largest overdue balance", "Confirmed overdue invoices"],
  invoice_charges: ["Highest charges", "Issued invoices · latest revisions"],
  payment_collected: ["Most collected", "Payments less refunds and reversals"],
  outstanding_balance: [
    "Largest balance",
    "Currently due on invoices issued in this period",
  ],
  workorder_count: ["Most workorders", "Created in period · current status"],
  workorder_turnaround_hours: [
    "Longest average",
    "Creation to close · closed in period",
  ],
  inspection_count: [
    "Most inspections",
    "Requested in period · current status",
  ],
  inspection_due_count: ["Most due", "Open and due now · by recorded due date"],
  service_plan_count: ["Most plans", "Plans created · current status"],
  stock_on_hand: [
    "Lowest on hand",
    "Current usable stock · held stock excluded",
  ],
  stock_available: ["Lowest available", "Available now · held stock excluded"],
  consumed_quantity: ["Most used", "Recorded usage and standalone fills"],
  consumed_jobs: ["Most jobs", "Distinct jobs within each group"],
  consumed_known_cost: [
    "Highest usage cost",
    "Recorded usage and fill allocations · known costs",
  ],
  fill_events: ["Most fills", "Recorded physical fills"],
  fill_quantity: ["Most filled", "Physical fill quantities by unit"],
  actual_labor_minutes: ["Most labor time", "Recorded minutes by work date"],
  repair_cost_coverage: [
    "Highest complete cost",
    "Closed jobs · cost completeness",
  ],
  repair_total_cost: ["Highest repair cost", "Complete actual repair costs"],
  repair_known_parts_cost: [
    "Highest parts cost",
    "Closed jobs · known parts costs",
  ],
  repair_known_labor_cost: [
    "Highest labor cost",
    "Closed jobs · known internal labor costs",
  ],
  repair_known_vendor_cost: [
    "Highest outside cost",
    "Closed jobs · net outside costs",
  ],
  odoo_service_order_count: [
    "Most orders",
    "Company-wide archive · recorded and completed",
  ],
  odoo_listed_part_quantity: [
    "Most listed",
    "Company-wide archive · listed quantities only",
  ],
  received_value: ["Highest value", "Posted PO receipts · known costs"],
  received_quantity: ["Most received", "Posted PO receipts · usable quantity"],
  direct_received_value: ["Highest value", "Non-PO receipts · known costs"],
  direct_received_quantity: ["Most received", "Non-PO receipts only"],
  received_unit_cost: [
    "Highest average",
    "Weighted unit price · per part and unit",
  ],
  received_min_unit_cost: [
    "Lowest price",
    "Lowest recorded price · per part and unit",
  ],
  received_max_unit_cost: [
    "Highest price",
    "Highest recorded price · per part and unit",
  ],
};

const dimensions = [
  "day",
  "week",
  "month",
  "customer",
  "vehicle",
  "status",
  "supplier",
  "part",
  "partFamily",
  "yard",
];
const sumCounts = (rows, field) =>
  rows.length && rows.every((row) => /^\d+$/.test(row[field]))
    ? rows.reduce((n, row) => n + BigInt(row[field]), 0n).toString()
    : null;
function grouped(rows, key) {
  const groups = new Map();
  for (const row of rows) {
    const id = key(row);
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(row);
  }
  return groups.values();
}

function groupFacts(rows, metric, keys) {
  const first = rows[0],
    facts = [];
  const currency =
      first.currency ||
      (metric === "consumed_known_cost" && first.unit !== "Unknown"
        ? first.unit
        : undefined),
    unit = first.unit;
  const count = (label, name) => facts.push({ label, name });
  const missing = sumCounts(rows, "unknownCount");
  if (metric.startsWith("repair_")) {
    const jobs = sumCounts(rows, "jobs"),
      complete = sumCounts(rows, "completeJobs");
    if (jobs && complete) count("Fully costed jobs", `${complete} of ${jobs}`);
    for (const [field, label] of [
      ["partsAmount", "Known parts"],
      ["laborAmount", "Known labor"],
      ["vendorAmount", "Known outside repairs"],
    ]) {
      if (!rows.some((row) => Object.hasOwn(row, field))) continue;
      const { items, scale } = scaledPoints(
        rows.map((row) => ({ value: row[field] })),
      );
      const values = items.filter((item) => item.units != null);
      if (!values.length) {
        count(label, "Unknown");
        continue;
      }
      const total = values.reduce((sum, item) => sum + item.units, 0n);
      facts.push({
        label,
        name: "",
        currency,
        value:
          (total < 0n ? "-" : "") +
          decimalValue(total < 0n ? -total : total, scale),
      });
    }
  }
  if (metric === "workorder_turnaround_hours") {
    const jobs = sumCounts(rows, "sampleCount");
    if (jobs) count("Closed jobs measured", jobs);
  }
  if (metric === "odoo_service_order_count") {
    for (const [field, label] of [
      ["completedCount", "Verified complete"],
      ["recordedCount", "Recorded only"],
    ]) {
      const n = sumCounts(rows, field);
      if (n) count(label, n);
    }
  }
  if (Number(missing) > 0 && !metric.startsWith("repair_")) {
    count(
      ["payment_collected", "outstanding_balance"].includes(metric)
        ? "Unconfirmed histories"
        : "Incomplete records",
      missing,
    );
  }
  const known = scaledPoints(rows).items.filter((item) => item.units != null);
  if (!known.length || !keys.length) return facts;
  const low =
    metric.startsWith("stock_") || metric === "low_stock" || metric === "received_min_unit_cost";
  const ordered = known.sort((a, b) =>
    a.units === b.units ? 0 : (a.units > b.units ? 1 : -1) * (low ? 1 : -1),
  );
  const best = ordered[0];
  const name = keys.map((key) => best.point[key] || "Unassigned").join(" · ");
  const ties = ordered.filter((item) => item.units === best.units).length;
  const suffix =
    (ties > 1 ? ` · ${ties} tied` : "") +
    (known.length < rows.length || Number(missing) > 0 ? " · known only" : "");
  facts.push({
    label: reportMeasures[metric][0] + suffix,
    name,
    value: best.value,
    currency,
    unit,
  });
  if (
    metric.startsWith("stock_") &&
    keys.length === 1 &&
    keys[0] === "part" &&
    known.length === rows.length
  )
    count(
      "Parts at zero",
      String(known.filter((item) => item.units === 0n).length),
    );
  if (
    metric === "outstanding_balance" &&
    keys.length === 1 &&
    keys[0] === "customer"
  )
    count(
      "Positive balances",
      String(known.filter((item) => item.units > 0n).length),
    );
  if (
    keys.length === 1 &&
    ["day", "week", "month"].includes(keys[0]) &&
    known.length > 1
  ) {
    const last = known.reduce((a, b) =>
      a.point[keys[0]] > b.point[keys[0]] ? a : b,
    );
    if (last !== best)
      facts.push({
        label: "Latest recorded",
        name: last.point[keys[0]],
        value: last.value,
        currency,
        unit,
      });
  }
  return facts;
}

export function reportInsights(report) {
  // A combined repair report repeats the same job and cost coverage in
  // each measure table. Preserve distinct rankings, periods and currencies.
  const repairFacts = new Set();
  const facts = [];
  const tables = (report.tables || []).filter(
    (t) => !t.id?.startsWith("baseline:"),
  );
  for (const table of tables) {
    const metric = table.id?.replace(/^current:/, "");
    if (!Object.hasOwn(reportMeasures, metric) || !table.rows?.length) continue;
    const side = table.id.startsWith("current:") ? "Selected" : "";
    const prefix = tables.length > 1 ? table.title?.split(" · ")[0] : "";
    const meta = (table.overview || []).map((fact) => ({
      ...fact,
      label: [fact.label, side, prefix].filter(Boolean).join(" · "),
    }));
    if (
      report.purchaseHighlights?.length &&
      ["received_value", "received_quantity"].includes(metric)
    )
      continue;
    const keys =
      report.definition?.groupBy ||
      dimensions.filter((key) =>
        table.rows.some((row) => row[key] && row[key] !== "All selected yards"),
      );
    for (const rows of grouped(table.rows, (row) =>
      JSON.stringify([row.currency, row.unit, row.pricePartId]),
    )) {
      const detail = groupFacts(rows, metric, keys);
      const qualifiers = [
        side,
        rows[0].pricePart,
        table.rows.length !== rows.length && (rows[0].unit || rows[0].currency),
      ].filter(Boolean);
      for (const fact of detail) {
        const qualified = { ...fact, label: [fact.label, ...qualifiers].join(" · ") };
        if (metric.startsWith("repair_")) {
          const key = JSON.stringify([rows[0].currency, rows[0].unit, qualified]);
          if (repairFacts.has(key)) continue;
          repairFacts.add(key);
        }
        facts.push(qualified);
      }
    }
    facts.push(...meta);
  }
  return facts;
}

export function priceInsights(charts) {
  const facts = [];
  for (const chart of charts.filter((chart) =>
    chart.id?.startsWith("part-price-history:"),
  )) {
    for (const points of grouped(chart.points || [], (point) =>
      JSON.stringify([point.partNumber, point.uom]),
    )) {
      const known = scaledPoints(points).items.filter(
        (item) => item.units != null,
      );
      if (!known.length) continue;
      const lowest = known.reduce((a, b) => (a.units <= b.units ? a : b));
      const highest = known.reduce((a, b) => (a.units >= b.units ? a : b));
      for (const [label, item] of [
        ["Lowest unit price", lowest],
        ["Highest unit price", highest],
      ]) {
        if (item === lowest && label.startsWith("Highest")) continue;
        const tie = known.some(
          (other) => other !== item && other.units === item.units,
        );
        facts.push({
          label: [
            known.length === 1
              ? "Recorded unit price"
              : label + (tie ? " (tie)" : ""),
            item.point.partNumber,
            item.point.uom,
          ]
            .filter(Boolean)
            .join(" · "),
          name: [item.point.supplierName, item.label]
            .filter(Boolean)
            .join(" · "),
          value: item.value,
          currency: chart.currency,
        });
      }
    }
  }
  return facts;
}
