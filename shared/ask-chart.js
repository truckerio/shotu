// Totals describe separate buckets. Prices and average durations describe levels.
const trendMetrics = new Set([
  "received_unit_cost", "received_min_unit_cost", "received_max_unit_cost",
  "workorder_turnaround_hours",
]);

export function askChartKind(metric, points) {
  const grain = points[0]?.grain;
  if (!["day", "week", "month"].includes(grain) || !points.every(point => point.grain === grain)) return "bar";
  return trendMetrics.has(metric) ? "line" : "column";
}
