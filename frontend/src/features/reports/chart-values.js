const singularCounts = new Map([
  ["inspections", "inspection"], ["plans", "plan"], ["orders", "order"],
  ["workorders", "workorder"], ["fills", "fill"], ["jobs", "job"],
]);

export function formatReportQuantity(value, unit) {
  const label = String(value) === "1" ? singularCounts.get(unit) ?? unit : unit;
  return label ? `${value} ${label}` : String(value);
}

export function scaledPoints(points) {
  const decimals = points.map(point => /^(-?\d+)(?:\.(\d+))?$/.exec(String(point.value ?? "")));
  const scale = decimals.reduce((maximum, match) => Math.max(maximum, match?.[2]?.length || 0), 0);
  return {
    scale,
    items: points.map((point, index) => {
      const match = decimals[index];
      const units = match ? BigInt(`${match[1]}${(match[2] || "").padEnd(scale, "0")}`) : null;
      return { id: `supplier:${point.key}`, label: point.label, point, units, value: match ? point.value : null };
    }),
  };
}

export function decimalValue(units, scale) {
  if (!scale) return String(units);
  const digits = String(units).padStart(scale + 1, "0");
  return `${digits.slice(0, -scale)}.${digits.slice(-scale)}`;
}

export function percentage(units, total) {
  if (units * 1000n < total) return "<0.1%";
  if (units < total && units * 1000n > total * 999n) return ">99.9%";
  const tenths = (units * 1000n + total / 2n) / total;
  return `${Number(tenths) / 10}%`;
}

export function categoryComparison(chart, index) {
  if (chart.points.length < 2 || chart.shareComplete === false || chart.points.some(point => point.valueStatus === "partial")) return null;
  const { items } = scaledPoints(chart.points);
  if (items.some(item => item.units == null)) return null;
  const value = items[index].units;
  const rank = 1 + items.filter(item => item.units > value).length;
  const total = items.reduce((sum, item) => sum + item.units, 0n);
  const result = `Rank ${rank} of ${items.length}`;
  // Only mutually exclusive, additive buckets can be interpreted as shares.
  if (!chart.additive || total <= 0n || items.some(item => item.units < 0n)) return result;
  return `${result} · ${value === 0n ? "0%" : percentage(value, total)} of shown total`;
}

export function difference(current, previous) {
  const { items, scale } = scaledPoints([current, previous]);
  if (items.some(item => item.units == null)) return null;
  const change = items[0].units - items[1].units;
  return (change > 0n ? "+" : change < 0n ? "−" : "") + decimalValue(change < 0n ? -change : change, scale);
}
