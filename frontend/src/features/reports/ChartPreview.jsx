import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { categoryComparison, difference } from "./chart-values.js";
import { createPortal } from "react-dom";

const count = (value, noun) => value == null ? null : `${value} ${noun}${Number(value) === 1 ? "" : "s"}`;

export function pointNote(point) {
  if (point.valueStatus === "no_receipts") return "No receipts";
  const missing = point.unknownCostRows ?? point.unknownCount;
  const note = point.valueStatus === "partial" && point.value != null ? "Known prices only" : "";
  return [note, Number(missing) > 0 && count(missing, "missing cost")].filter(Boolean).join(" · ");
}

function supportingFacts(chart, point, index) {
  const facts = [];
  const previous = chart.points[index - 1];
  const add = text => { if (text && text !== point.label) facts.push(text); };
  if (point.valueStatus === "no_receipts") return [];
  const range = point.range || point.filter?.period;
  if (point.grain && point.grain !== "day" && range) {
    const { from, to } = range;
    if (from && to) add(`${from} – ${to}`);
  }
  if (chart.kind === "bar" && !chart.id?.startsWith("received-purchase-suppliers:")) add(categoryComparison(chart, index));
  add(point.share);
  add(count(point.receiptCount, "posted receipt"));
  const supplier = point.supplierName || count(point.supplierCount, "supplier");
  if (point.quantity == null) add(supplier);
  add(count(point.jobCount ?? point.sampleCount, "workorder"));
  add(count(point.vehicleCount, "vehicle"));
  const quantity = point.priceQuantity ?? point.quantity;
  if (quantity != null && point.uom) add(`${quantity} ${point.uom}`);
  if (point.unitCostChange != null) add(`${Number(point.unitCostChange) > 0 ? "+" : ""}${point.unitCostChange} vs previous price`);
  if (point.quantity != null) add(supplier);
  if (chart.kind === "line" && point.grain && previous && previous.value != null && point.value != null &&
      !pointNote(previous) && !pointNote(point) && !chart.id?.startsWith("received-purchase-trend:")) {
    const change = difference(point, previous);
    add(`Previous · ${previous.label} · ${chart.formatValue?.(previous.value) ?? previous.value}${change ? " (" + change + ")" : ""}`);
  }
  add(point.partNumber);
  return facts.slice(0, 2);
}

// Hover and focus never dispatch a report action. Only explicit selection exposes one.
export function useChartPreview() {
  const id = useId();
  const [state, set] = useState(null);
  const timer = useRef();
  const panel = useRef(null);
  const cancel = () => clearTimeout(timer.current);
  const clear = () => { cancel(); set(null); };
  const close = () => {
    cancel();
    if (!state || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return clear();
    set({ ...state, closing: true });
    timer.current = setTimeout(clear, state.locked ? 140 : 90);
  };
  const dismiss = (animate = false) => {
    state?.target.focus({ preventScroll: true });
    if (animate) close(); else clear();
  };
  const show = (index, target, locked = false, x = .5) => {
    cancel();
    set({ index, target, locked, x });
  };
  const hover = (index, event, x) => {
    if (event.pointerType === "touch" || (state?.locked && !state.closing)) return;
    if (state?.closing) return show(index, event.currentTarget, false, x);
    cancel();
    if (state?.index === index) return;
    const target = event.currentTarget;
    if (state) show(index, target, false, x);
    else timer.current = setTimeout(() => show(index, target, false, x), 80);
  };
  const leave = () => {
    if (state?.closing) return;
    cancel();
    if (!state?.locked) timer.current = setTimeout(() => {
      if (state?.target !== document.activeElement) close();
    }, 120);
  };
  const select = (index, target, x) => {
    if (state?.locked && !state.closing && state.index === index) close();
    else show(index, target, true, x);
  };
  useEffect(() => cancel, []);
  useEffect(() => {
    if (!state || state.closing) return;
    const outside = event => {
      if (!state.target.contains(event.target) && !panel.current?.contains(event.target)) clear();
    };
    const escape = event => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      if (panel.current?.contains(document.activeElement)) dismiss();
      else clear();
    };
    document.addEventListener("click", outside, true);
    if (!state.locked) document.addEventListener("focusin", outside, true);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("click", outside, true);
      document.removeEventListener("focusin", outside, true);
      document.removeEventListener("keydown", escape, true);
    };
  }, [state]);
  return { id, state, panel, show, hover, leave, select, cancel, clear, dismiss };
}

export function ChartPreview({ preview, chart, formatValue, onPointAction, compact, navigate, actionLabel }) {
  const { state, panel, id } = preview;
  const point = chart.points[state?.index];
  const floating = compact || !state?.locked;
  useLayoutEffect(() => {
    if (!state?.locked || state.closing || !panel.current) return;
    // Supplier controls follow the entire legend in DOM order. Skip adjacent
    // suppliers so Tab cannot replace the selection on the way to its action.
    if (compact || (chart.id?.startsWith("received-purchase-suppliers:") && !point?.aggregate)) {
      panel.current.querySelector("button:not(:disabled), a")?.focus({ preventScroll: true });
    }
    if (!compact && panel.current.getBoundingClientRect().bottom > innerHeight - 16)
      panel.current.scrollIntoView({ block: "nearest", behavior: "instant" });
  }, [state?.locked, state?.index, state?.closing, compact]);
  useLayoutEffect(() => {
    const card = panel.current;
    if (!card || !state || !floating) return;
    const position = () => {
      const box = state.target.getBoundingClientRect();
      if (!box.width || box.bottom < 0 || box.top > innerHeight) { preview.clear(); return; }
      const { offsetWidth: w, offsetHeight: h } = card;
      const x = box.left + state.x * box.width;
      // A floating preview over the previous bar traps the pointer when
      // moving between categories. Prefer space outside the whole list.
      const list = state.target.matches('.chart-bar-row') ? state.target.closest('ol')?.getBoundingClientRect() : null;
      const bounds = list && (list.top >= h + 16 || list.bottom + h + 16 <= innerHeight) ? list : box;
      const above = bounds.top - h - 8;
      const below = bounds.bottom + 8;
      const top = above >= 8 ? above : below + h < innerHeight ? below : Math.max(8, innerHeight - h - 8);
      card.style.left = Math.max(8, Math.min(innerWidth - w - 8, x - w / 2)) + "px";
      card.style.top = top + "px";
    };
    position();
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    return () => {
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
    };
  }, [state, floating, point]);
  if (!point) return null;
  const note = pointNote(point);
  const facts = compact ? [] : supportingFacts(chart, point, state.index);
  const card = <div inert={state.closing || undefined} data-closing={state.closing || undefined} className={`chart-preview${floating ? " is-floating" : ""}`} ref={panel}
    onPointerEnter={state.closing ? undefined : preview.cancel} onPointerLeave={preview.leave}>
    <div role="tooltip" id={id} aria-live={state.locked ? "polite" : undefined}>
      <span>{point.label}</span>
      <strong>{formatValue(point.value)}</strong>
      {facts.map((fact, index) => <small key={index}>{fact}</small>)}
      {note ? <small className="chart-preview-note">{note}</small> : null}
    </div>
    {state.locked ? <div className="chart-preview-controls">
      {navigate && chart.points.length > 1 ? <>
        <button type="button" aria-label="Previous value" disabled={!state.index} onClick={() => navigate(state.index - 1)}>‹</button>
        <button type="button" aria-label="Next value" disabled={state.index === chart.points.length - 1} onClick={() => navigate(state.index + 1)}>›</button>
      </> : null}
      {point.href ? <a href={point.href}>View receipt</a> : onPointAction && !point.aggregate ?
        <button type="button" onClick={() => { preview.dismiss(); onPointAction(chart, point); }}>{actionLabel || "View receipts"}</button> : null}
      <button type="button" aria-label="Close preview" onClick={() => preview.dismiss(true)}>×</button>
    </div> : null}
  </div>;
  return floating ? createPortal(card, document.body) : card;
}
