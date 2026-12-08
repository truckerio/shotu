import { useId, useState } from "react";

const COLORS = ["#2455ac", "#08776c", "#97510f", "#7a4b9f", "#a83c66", "#52677c"];
const CENTER = 90;
const RADIUS = 68;

function supplierAmounts(points) {
  const decimals = points.map(point => /^(-?\d+)(?:\.(\d+))?$/.exec(String(point.value ?? "")));
  const scale = decimals.reduce((maximum, match) => Math.max(maximum, match?.[2]?.length || 0), 0);
  return {
    scale,
    suppliers: points.map((point, index) => {
      const match = decimals[index];
      const units = match ? BigInt(`${match[1]}${(match[2] || "").padEnd(scale, "0")}`) : null;
      return { id: `supplier:${point.key}`, label: point.label, point, units, value: match ? point.value : null };
    }),
  };
}

function decimalValue(units, scale) {
  if (!scale) return String(units);
  const digits = String(units).padStart(scale + 1, "0");
  return `${digits.slice(0, -scale)}.${digits.slice(-scale)}`;
}

function percentage(units, total) {
  if (units * 1000n < total) return "<0.1%";
  if (units < total && units * 1000n > total * 999n) return ">99.9%";
  const tenths = (units * 1000n + total / 2n) / total;
  return `${Number(tenths) / 10}%`;
}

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
  const [activeId, setActiveId] = useState(null);
  const [expanded, setExpanded] = useState(false);
  const tooltipId = useId();
  const remainderId = useId();
  const { suppliers, scale } = supplierAmounts(chart.points || []);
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
  const active = slices.find(slice => slice.id === activeId);
  let angleUnits = 0n;

  const canActivate = item => item.id === "others" || Boolean(onPointAction);
  const interaction = item => ({
    onFocus: () => setActiveId(item.id),
    onBlur: () => setActiveId(id => id === item.id ? null : id),
    onPointerEnter: event => { if (event.pointerType !== "touch") setActiveId(item.id); },
    onPointerLeave: event => {
      if (event.currentTarget !== document.activeElement) setActiveId(id => id === item.id ? null : id);
    },
    onClick: () => {
      setActiveId(item.id);
      if (item.id === "others") setExpanded(value => !value);
      else onPointAction?.(chart, item.point);
    },
    "aria-describedby": active?.id === item.id ? tooltipId : undefined,
    "aria-expanded": item.id === "others" ? expanded : undefined,
    "aria-controls": item.id === "others" ? remainderId : undefined,
  });

  const legendRow = (item, color) => {
    const label = <>{color ? <span className="reports-supplier-key" style={{ "--supplier-color": color }} aria-hidden="true" /> : null}{item.label}</>;
    return <li className="reports-supplier-legend-row" key={item.id}><div>
      {canActivate(item) ? <button type="button" {...interaction(item)}>{label}</button> : <span>{label}</span>}
      <span className="reports-supplier-values">
        <strong>{formatValue(item.value)}</strong>
        {item.units > 0n ? <small>{percentage(item.units, total)}</small> : null}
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
          const actionable = canActivate(slice);
          const label = slice.id === "others" ? `${expanded ? "Hide" : "Show"} remaining suppliers`
            : actionable ? `Filter receipts for ${slice.label}` : slice.label;
          return <path key={slice.id} d={arcPath(start, end)} fill="none" stroke={COLORS[index]} strokeWidth="30"
            className={`reports-supplier-slice${activeId === slice.id ? " is-active" : ""}`}
            role={actionable ? "button" : "img"} tabIndex={0} aria-label={label} {...events}
            onKeyDown={event => {
              if (actionable && (event.key === "Enter" || event.key === " ")) {
                event.preventDefault();
                events.onClick();
              } else if (event.key === "Escape") setActiveId(null);
            }} />;
        })}
        <text className="reports-supplier-ring-label" x={CENTER} y="88" textAnchor="middle" aria-hidden="true">{chart.currency}</text>
        <text className="reports-supplier-ring-label" x={CENTER} y="104" textAnchor="middle" aria-hidden="true">Recorded purchases</text>
      </svg>
      {active ? <span id={tooltipId} role="tooltip" className="reports-chart-tooltip reports-supplier-tooltip">
        <span>{active.label}</span><strong>{formatValue(active.value)}</strong><small>{percentage(active.units, total)}</small>
      </span> : null}
    </div> : <p className="reports-empty">No positive recorded purchase value.</p>}
    <ol className="reports-supplier-legend" aria-label="Suppliers" onKeyDown={event => {
      if (event.key === "Escape") setActiveId(null);
    }}>
      {slices.map((slice, index) => legendRow(slice, COLORS[index]))}
      {noShare.map(item => legendRow(item))}
    </ol>
    {remainder.length ? <div className="reports-supplier-remainder" id={remainderId} hidden={!expanded}>
      <ol className="reports-supplier-remainder-list" aria-label="Remaining suppliers">{remainder.map(item => legendRow(item))}</ol>
    </div> : null}
  </div>;
}
