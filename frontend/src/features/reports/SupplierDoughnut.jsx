import { useId, useState } from "react";
import { decimalValue, percentage, scaledPoints } from "./chart-values.js";
import { ChartPreview, useChartPreview } from "./ChartPreview.jsx";

const COLORS = ["#2455ac", "#08776c", "#97510f", "#7a4b9f", "#a83c66", "#52677c"];
const CENTER = 90;
const RADIUS = 68;

function arcPoint(turn) {
  const angle = turn * 2 * Math.PI;
  return `${CENTER + RADIUS * Math.sin(angle)} ${CENTER - RADIUS * Math.cos(angle)}`;
}

function arcPath(start, end) {
  const arc = (to, large = 0) => `A ${RADIUS} ${RADIUS} 0 ${large} 1 ${arcPoint(to)}`;
  if (start === 0 && end === 1) return `M ${arcPoint(0)} ${arc(.5)} ${arc(1)}`;
  return `M ${arcPoint(start)} ${arc(end, end - start > .5 ? 1 : 0)}`;
}

export function SupplierDoughnut({ chart, onPointAction, formatValue }) {
  const preview = useChartPreview();
  const [expanded, setExpanded] = useState(false);

  const remainderId = useId();
  const { items: suppliers, scale } = scaledPoints(chart.points || []);
  const positive = suppliers.filter(supplier => supplier.units > 0n).sort((left, right) => {
    if (left.units === right.units) return 0;
    return left.units > right.units ? -1 : 1;
  });
  const noShare = suppliers.filter(supplier => !(supplier.units > 0n));
  const total = positive.reduce((sum, supplier) => sum + supplier.units, 0n);
  const remainder = positive.length > 6 ? positive.slice(5) : [];
  const slices = positive.slice(0, remainder.length ? 5 : 6);
  if (remainder.length) {
    const units = remainder.reduce((sum, supplier) => sum + supplier.units, 0n);
    slices.push({ id: "others", label: "Others", units, value: decimalValue(units, scale) });
  }
  const items = [...slices, ...noShare, ...remainder];
  const active = items[preview.state?.index];
  const activeId = active?.id;
  const share = item => item.units > 0n && chart.shareComplete !== false ? percentage(item.units, total) : null;
  const previewChart = { ...chart, points: items.map(item => ({
    ...item.point, label: item.label, value: item.value, aggregate: item.id === "others",
    share: item.id === "others" ? [share(item), `${remainder.length} suppliers`].filter(Boolean).join(" · ") : share(item),
  })) };
  let angleUnits = 0n;

  const interaction = item => {
    const index = items.indexOf(item);
    return {
      onFocus: event => {
        if (!preview.state?.locked || preview.state.index !== index) preview.show(index, event.currentTarget);
      },
      onBlur: preview.leave,
      onPointerEnter: event => preview.hover(index, event),
      onPointerLeave: preview.leave,
      onClick: event => {
        preview.select(index, event.currentTarget);
        if (item.id === "others") setExpanded(value => !value);
      },
      "aria-describedby": activeId === item.id ? preview.id : undefined,
      "aria-expanded": item.id === "others" ? expanded : undefined,
      "aria-controls": item.id === "others" ? remainderId : undefined,
    };
  };
  const legendRow = (item, color) => {
    const label = <>{color ? <span className="reports-supplier-key" style={{ "--supplier-color": color }} aria-hidden="true" /> : null}{item.label}</>;
    return <li className="reports-supplier-legend-row" key={item.id}><div>
      <button type="button" {...interaction(item)}>{label}</button>
      <span className="reports-supplier-values">
        <strong>{formatValue(item.value)}</strong>
        {share(item) ? <small>{share(item)}</small> : null}
      </span>
    </div></li>;
  };

  return <div className="reports-supplier-doughnut">
    {total > 0n ? <div className="reports-supplier-ring">
      <svg width="180" height="180" viewBox="0 0 180 180" role="group" aria-label="Recorded purchase share by supplier">
        {slices.map((slice, index) => {
          const start = Number(angleUnits) / Number(total);
          angleUnits += slice.units;
          const end = Number(angleUnits) / Number(total);
          const events = interaction(slice);

          const label = slice.id === "others" ? `${expanded ? "Hide" : "Show"} remaining suppliers`
            : `Preview ${slice.label}`;
          return <path key={slice.id} d={arcPath(start, end)} fill="none" stroke={COLORS[index]} strokeWidth="30"
            className={`reports-supplier-slice${activeId === slice.id ? " is-active" : ""}`}
            role="button" tabIndex={0} aria-label={label} {...events}
            onKeyDown={event => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                events.onClick(event);
              }
            }} />;
        })}
        <text className="reports-supplier-ring-label" x={CENTER} y="88" textAnchor="middle" aria-hidden="true">{chart.currency}</text>
        <text className="reports-supplier-ring-label" x={CENTER} y="104" textAnchor="middle" aria-hidden="true">Recorded purchases</text>
      </svg>
    </div> : <p className="reports-empty">No positive recorded purchase value.</p>}
    <ol className="reports-supplier-legend" aria-label="Suppliers">
      {slices.map((slice, index) => legendRow(slice, COLORS[index]))}
      {noShare.map(item => legendRow(item))}
    </ol>
    {remainder.length ? <div className="reports-supplier-remainder" id={remainderId} hidden={!expanded}>
      <ol className="reports-supplier-remainder-list" aria-label="Remaining suppliers">{remainder.map(item => legendRow(item))}</ol>
    </div> : null}
    <ChartPreview preview={preview} chart={previewChart} formatValue={formatValue}
      onPointAction={onPointAction ? () => onPointAction(chart, active.point) : undefined} />
  </div>;
}
