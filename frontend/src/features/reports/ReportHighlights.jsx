import { reportInsights, priceInsights } from "./report-insights.js";
import { formatReportQuantity, scaledPoints } from "./chart-values.js";
import { formatReportAmount, formatReportMoney } from "./ReportChart.jsx";

function chartHighlights(chart) {
  if (!chart?.points?.length) return [];
  const known = scaledPoints(chart.points).items.filter(
    (item) => item.units != null,
  );
  if (known.length < 2) return [];
  const peak = known.reduce((a, b) => (a.units >= b.units ? a : b));
  const ties = known.filter((item) => item.units === peak.units).length;
  const grain =
    peak.point.grain ||
    (chart.id?.startsWith("received-purchase-trend:") && chart.grain);
  const incomplete =
    known.length !== chart.points.length ||
    chart.points.some((point) => point.valueStatus === "partial");
  const label =
    (grain ? `Highest ${grain}` : "Highest value") +
    (incomplete ? " · known only" : "");
  const fact = (item, title) => ({
    label: title,
    name: item.label,
    value: item.value,
    currency: chart.currency,
    unit: chart.unit,
  });
  const result = [fact(peak, label + (ties > 1 ? ` · ${ties} tied` : ""))];
  if (grain && !incomplete && peak !== known.at(-1))
    result.push(fact(known.at(-1), "Last recorded"));
  return result;
}

export function ReportHighlights({ chart, purchases = [], report, native }) {
  const detail = report
    ? reportInsights(report)
    : priceInsights(native?.charts || []);
  const formatMoney = report ? formatReportAmount : formatReportMoney;
  const stats = chartHighlights(chart);
  const facts = [...detail];
  if (purchases.length) {
    if (
      !detail.length &&
      stats.length &&
      native?.kind !== "expensive_received_purchases"
    )
      facts.push(stats[0]);
    facts.push(...purchases);
  } else if (!detail.length) facts.push(...stats);
  if (!facts.length) return null;
  return (
    <dl className="report-highlights" aria-label="Report highlights">
      {facts.map(({ label, name, value, currency, unit }, i) => (
        <div key={i}>
          <dt>{label}</dt>
          <dd>
            <span>{name}</span>
            {value != null && (
              <strong>
                {currency
                  ? formatMoney(currency, value)
                  : formatReportQuantity(value, unit)}
              </strong>
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}
