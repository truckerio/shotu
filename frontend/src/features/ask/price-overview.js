import { scaledPoints } from "../reports/chart-values.js";

// The API keeps price series separate per part. Rank their existing values
// without combining prices, currencies, units, or comparison periods.
export function priceOverview(report) {
  const { metric, groupBy } = report.definition || {};
  const { charts, tables } = report;
  if (!["received_unit_cost", "received_min_unit_cost", "received_max_unit_cost"].includes(metric)
    || groupBy?.length !== 1 || groupBy[0] !== "part" || report.scope?.comparisonPeriod
    || !charts?.length || charts.length < 2 || tables?.length !== 1
    || charts.some(chart => chart.points?.length !== 1 || !chart.unit)) return null;

  const groups = new Map();
  charts.forEach((chart, index) => {
    const basis = JSON.stringify([chart.currency, chart.unit]);
    if (!groups.has(basis)) groups.set(basis, { ...chart, points: [], id: metric + ":" + basis });
    groups.get(basis).points.push({ ...chart.points[0], sourceChart: index });
  });
  const low = metric === "received_min_unit_cost";
  const ranked = [...groups.values()].map(chart => {
    const items = scaledPoints(chart.points).items;
    items.sort((a, b) => {
      if (a.units === b.units) return 0;
      if (a.units == null) return 1;
      if (b.units == null) return -1;
      return (a.units > b.units ? 1 : -1) * (low ? 1 : -1);
    });
    return { ...chart, title: "By part · " + chart.unit, points: items.map(item => item.point) };
  });
  const metrics = ranked.map(chart => ({
    id: chart.id, label: "Parts priced · " + chart.unit,
    value: chart.points.filter(point => point.value != null).length + " of " + chart.points.length,
  }));
  // Use the same comparable groups for the leaders. Preserve the original
  // table and its source identifiers for rendering, export and drill-down.
  const table = tables[0];
  const rows = table.rows.map(row => ({ ...row, pricePartId: undefined, pricePart: undefined }));
  return { charts: ranked, metrics, insights: { ...report, tables: [{ ...table, rows }] } };
}
