export function formatReportMoney(currency, value) {
  if (value === null || value === undefined || value === "") return "Unknown";
  const [integer, decimal] = String(value).split(".");
  const formatted = integer.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (decimal === undefined ? "" : `.${decimal}`);
  return `${currency ? `${currency} ` : ""}${formatted}`;
}

export function ReportChart({ chart, onPointAction }) {
  const points = chart.points || [];
  const maximum = Math.max(0, ...points.map((point) => Number(point.value) || 0));
  const title = chart.id?.startsWith("received-purchase-trend:") ? "Purchases over time" : chart.id?.startsWith("received-purchase-suppliers:") ? "By supplier" : chart.title;
  const valueText = (point) => chart.formatValue ? chart.formatValue(point.value) : formatReportMoney(chart.currency, point.value);
  const action = (point) => point.href ? <a href={point.href}>{point.label}</a> : onPointAction ? <button type="button" onClick={() => onPointAction(chart, point)}>{point.label}</button> : point.label;
  const position = (point, index) => ({ x: 64 + index / (points.length - 1) * 552, y: 150 - (maximum ? Number(point.value) / maximum * 130 : 0) });
  const path = points.length > 1 ? points.map((point, index) => { const { x, y } = position(point, index); return `${index ? "L" : "M"}${x},${y}`; }).join(" ") : "";
  return <section className={`reports-chart${points.length === 1 && chart.kind === "line" ? " is-single-period" : ""}`}>
    <header><h3>{title}</h3><span>{chart.currency}</span></header>
    {!points.length ? <p className="reports-empty">No recorded values for this period.</p> : chart.kind === "line" && points.length === 1 ? <div className="reports-single-period"><strong>{valueText(points[0])}</strong><div>{action(points[0])}<span>One period recorded</span></div></div> : <>
      {chart.kind === "line" ? <svg className="reports-line-chart" viewBox="0 0 640 184" role="img" aria-label={`${chart.title} line chart`}>
        {[0, .5, 1].map((ratio) => <g key={ratio}><line x1="64" x2="616" y1={150 - ratio * 130} y2={150 - ratio * 130} stroke="currentColor" className="reports-chart-grid" /><text x="52" y={154 - ratio * 130} textAnchor="end">{(maximum * ratio).toLocaleString(undefined, { maximumFractionDigits: 2, notation: "compact" })}</text></g>)}
        <path d={path} fill="none" stroke="currentColor" strokeWidth="2.5" />
        {points.map((point, index) => { const { x, y } = position(point, index); return <circle key={point.key} cx={x} cy={y} r="4" fill="currentColor" />; })}
        <text x="64" y="178">{points[0].label}</text><text x="616" y="178" textAnchor="end">{points.at(-1).label}</text>
      </svg> : null}
      {chart.kind === "line" ? <details className="reports-point-values"><summary>View exact values</summary><ol aria-label={`${chart.title} exact values`}>{points.map((point) => <li key={point.key}>{action(point)}<strong>{valueText(point)}</strong></li>)}</ol></details> : <ol aria-label={`${chart.title} exact values`}>{points.map((point) => <li key={point.key}><div>{action(point)}<strong>{valueText(point)}</strong></div><span className="reports-bar" aria-hidden="true"><i style={{ "--report-bar": `${maximum ? Math.max(0, Number(point.value) / maximum * 100) : 0}%` }} /></span></li>)}</ol>}
    </>}
  </section>;
}
