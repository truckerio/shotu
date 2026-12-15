import { useId, useRef, useState } from "react";
import { SupplierDoughnut } from "./SupplierDoughnut.jsx";

export function formatReportMoney(currency, value) {
  if (value === null || value === undefined || value === "") return "Unknown";
  const [integer, decimal] = String(value).split(".");
  const formatted = integer.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (decimal === undefined ? "" : `.${decimal}`);
  return `${currency ? `${currency} ` : ""}${formatted}`;
}

const hasValue = point => point.value !== null && point.value !== undefined && point.value !== "" && Number.isFinite(Number(point.value));
const pointValue = (chart, point) => chart.formatValue ? chart.formatValue(point.value) : formatReportMoney(chart.currency, point.value);
const pointNote = point => point.valueStatus === "partial" ? "Known prices only" : point.valueStatus === "no_receipts" ? "No receipts" : "";

function ReportTimeline({ chart, compact = false, onPointAction, selectedDay, interactiveDisabled = false }) {
  const [active, setActive] = useState(null);
  const svgRef = useRef(null);
  const tooltipId = useId();
  const points = chart.points || [];
  const bars = chart.kind === "column" || chart.id?.startsWith("received-purchase-trend:");
  const dayLabels = chart.kind === "column" && points.length > 1 && points.every(point =>
    point.grain === "day" && /^\d{4}-\d{2}-\d{2}$/.test(point.key) && point.key.slice(0, 7) === points[0].key.slice(0, 7));
  const max = Math.max(0, ...points.filter(hasValue).map(point => Number(point.value)));
  const min = Math.min(0, ...points.filter(hasValue).map(point => Number(point.value)));
  const width = compact ? 120 : 640, left = compact ? 4 : 64, right = compact ? 116 : 616;
  const top = compact ? 4 : 20, bottom = compact ? 28 : 150;
  const position = (point, index) => ({ x: bars ? left + (index + .5) / points.length * (right - left) : points.length === 1 ? (left + right) / 2 : left + index / (points.length - 1) * (right - left), y: bottom - (Number(point.value) - min) / (max - min || 1) * (bottom - top) });
  let connected = false;
  const path = points.map((point, index) => {
    if (!hasValue(point)) { connected = false; return ""; }
    const { x, y } = position(point, index), command = connected ? "L" : "M";
    connected = true;
    return `${command}${x},${y}`;
  }).join(" ");
  const selectedIndex = points.findIndex(point => point.key === selectedDay);
  const currentIndex = Math.min(points.length - 1, active ?? (selectedIndex >= 0 ? selectedIndex : 0));
  const current = points[currentIndex];
  const inspect = event => {
    const bounds = svgRef.current.getBoundingClientRect();
    const x = (event.clientX - bounds.left) / bounds.width * width;
    return Math.max(0, Math.min(points.length - 1, bars ? Math.floor((x - left) / (right - left) * points.length) : Math.round((x - left) / (right - left) * (points.length - 1))));
  };
  const activate = index => {
    setActive(index);
    const point = points[index];
    if (point.href) window.location.assign(point.href);
    else onPointAction?.(chart, point);
  };
  const keyboard = event => {
    if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
      event.preventDefault();
      setActive(event.key === "Home" ? 0 : event.key === "End" ? points.length - 1 : Math.max(0, Math.min(points.length - 1, currentIndex + (event.key === "ArrowRight" ? 1 : -1))));
    } else if (["Enter", " "].includes(event.key)) { event.preventDefault(); activate(currentIndex); }
    else if (event.key === "Escape") setActive(null);
  };
  if (!points.length) return <small>No trend data</small>;
  return <div className={`reports-line-interaction${compact ? " reports-sparkline" : ""}`} role="slider" tabIndex={interactiveDisabled ? -1 : 0}
    aria-label={`${chart.title} ${compact ? "compact " : ""}${({ day: "daily", week: "weekly", month: "monthly" })[points[0].grain] || "daily"} values`} aria-valuemin={0} aria-valuemax={points.length - 1} aria-valuenow={currentIndex}
    aria-valuetext={`${current.label}: ${pointValue(chart, current)}${pointNote(current) ? ` · ${pointNote(current)}` : ""}`} aria-disabled={interactiveDisabled || undefined} aria-describedby={active !== null ? tooltipId : undefined}
    onKeyDown={interactiveDisabled ? undefined : keyboard} onFocus={interactiveDisabled ? undefined : () => setActive(currentIndex)} onBlur={() => setActive(null)}
    onPointerMove={interactiveDisabled ? undefined : event => setActive(inspect(event))} onPointerLeave={event => { if (event.currentTarget !== document.activeElement) setActive(null); }}
    onClick={interactiveDisabled ? undefined : event => activate(event.detail ? inspect(event) : currentIndex)}>
    <svg ref={svgRef} className={compact ? undefined : `reports-time-chart ${bars ? "reports-daily-bars" : "reports-line-chart"}`} viewBox={`0 0 ${width} ${compact ? 32 : 184}`} role="img" aria-label={`${chart.title}${compact ? " compact" : ""} ${bars ? "bar" : "line"} chart`}>
      {!compact ? [0, .5, 1].map(ratio => <g key={ratio}><line x1={left} x2={right} y1={bottom - ratio * (bottom - top)} y2={bottom - ratio * (bottom - top)} stroke="currentColor" className="reports-chart-grid" /><text x="52" y={bottom + 4 - ratio * (bottom - top)} textAnchor="end">{(min + (max - min) * ratio).toLocaleString(undefined, { maximumFractionDigits: 2, notation: "compact" })}</text></g>) : null}
      {!bars && points.length > 1 ? <path d={path} fill="none" stroke="currentColor" strokeWidth={compact ? 2 : 2.5} /> : null}
      {points.map((point, index) => {
        const { x, y } = position(point, index);
        if (bars) {
          const size = Math.min(compact ? 12 : 40, (right - left) / points.length * .68);
          const baseline = bottom - (0 - min) / (max - min || 1) * (bottom - top);
          const unknown = !hasValue(point);
          return <rect key={point.key} data-day={point.key} className={unknown ? "reports-day-unknown" : "reports-day-bar"} x={x - size / 2} y={unknown ? baseline - 8 : Math.min(y, baseline) - (y === baseline ? 1 : 0)} width={size} height={unknown ? 8 : Math.max(1, Math.abs(baseline - y))} rx={compact ? .5 : 2} fill={unknown ? "none" : "currentColor"} stroke={unknown ? "currentColor" : undefined} strokeDasharray={unknown ? "2 2" : undefined} opacity={selectedDay && point.key !== selectedDay ? .4 : 1} />;
        }
        return hasValue(point) ? <circle key={point.key} cx={x} cy={y} r={index === active || point.key === selectedDay ? compact ? 4 : 6 : compact ? 2 : 3} fill="currentColor" /> : null;
      })}
      {!compact && dayLabels ? points.map((point, index) =>
        <text key={point.key} x={position(point, index).x} y="178" textAnchor="middle">{Number(point.key.slice(-2))}</text>
      ) : !compact ? <><text x={left} y="178">{points[0].label}</text>{points.length > 1 ? <text x={right} y="178" textAnchor="end">{points.at(-1).label}</text> : null}</> : null}
    </svg>
    {active !== null ? <span role="tooltip" id={tooltipId} className="reports-chart-tooltip" style={compact ? { right: 0 } : { left: "50%" }}><span>{current.label}</span><strong>{pointValue(chart, current)}</strong>{pointNote(current) ? <small>{pointNote(current)}</small> : null}</span> : null}
    {points.length === 1 ? <small>{compact ? "One period" : "One period recorded"}</small> : null}
  </div>;
}

export function ReportSparkline({ chart, ...props }) {
  return chart ? <ReportTimeline chart={chart} compact {...props} /> : <small>No trend data</small>;
}

export function ReportChart({ chart, onPointAction, selectedDay }) {
  const points = chart.points || [];
  const timeline = chart.kind === "line" || chart.kind === "column";
  const supplierChart = chart.id?.startsWith("received-purchase-suppliers:");
  const maximum = Math.max(0, ...points.map((point) => Number(point.value) || 0));
  const title = chart.id?.startsWith("received-purchase-trend:") ? "Purchases over time" : chart.id?.startsWith("received-purchase-suppliers:") ? "By supplier" : chart.title;
  const valueText = (point) => chart.formatValue ? chart.formatValue(point.value) : formatReportMoney(chart.currency, point.value);
  const action = (point) => point.href ? <a href={point.href}>{point.label}</a> : onPointAction ? <button type="button" onClick={() => onPointAction(chart, point)}>{point.label}</button> : point.label;
  return <section className={`reports-chart${points.length === 1 && timeline ? " is-single-period" : ""}`}>
    <header><h3>{title}</h3><span>{chart.currency}</span></header>
    {!points.length ? <p className="reports-empty">No recorded values for this period.</p> : <>
      {timeline ? <ReportTimeline chart={chart} onPointAction={onPointAction} selectedDay={selectedDay} /> : null}
      {timeline ? points.length === 1 ? <div className="reports-single-action">{action(points[0])}</div> : <details className="reports-point-values"><summary>View exact values</summary><ol aria-label={`${chart.title} exact values`}>{points.map((point) => <li key={point.key}>{action(point)}<strong>{valueText(point)}</strong></li>)}</ol></details> : supplierChart ? <SupplierDoughnut chart={chart} onPointAction={onPointAction} formatValue={value => chart.formatValue ? chart.formatValue(value) : formatReportMoney(chart.currency, value)} /> : <ol aria-label={`${chart.title} exact values`}>{points.map((point) => <li key={point.key}><div>{action(point)}<strong>{valueText(point)}</strong></div><span className="reports-bar" aria-hidden="true"><i style={{ "--report-bar": `${maximum ? Math.max(0, Number(point.value) / maximum * 100) : 0}%` }} /></span></li>)}</ol>}
    </>}
  </section>;
}
