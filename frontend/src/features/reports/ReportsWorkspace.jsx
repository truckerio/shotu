import { ReportHighlights } from "./ReportHighlights.jsx";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button as AriaButton, Menu, MenuItem, MenuTrigger, Popover } from "react-aria-components";
import { OperationsFilterPopover } from "../../components/operations/OperationsFilterPopover.jsx";
import { Button } from "../../components/ui/Button.jsx";
import { Dropdown } from "../../components/forms/Dropdown.jsx";
import { DatePicker } from "../../components/forms/DatePicker.jsx";
import { CurrencySelector } from "../../components/forms/CurrencySelector.jsx";
import { PartCatalogCombobox } from "../../components/workorders/part-requests/PartCatalogCombobox.jsx";
import { OperationalDataCell, OperationalDataRow, OperationalDataTable } from "../../components/ui/OperationalDataTable.jsx";
import { reportRouteState, replaceReportRoute } from "../../app/routes/route-state.js";
import { InventoryReports } from "../inventory/InventoryReports.jsx";
import { drilldownPeriod } from "./report-period.js";
import { formatReportMoney, ReportChart, ReportSparkline } from "./ReportChart.jsx";
import { SharedReportWorkspace, useSharedReports } from "../ask/SharedReportWorkspace.jsx";
import { PinnedReportWorkspace } from "../ask/PinnedReportWorkspace.jsx";
import { usePinnedReports } from "../ask/pinned-reports.js";
import { Manifest } from "../ask/AskReportView.jsx";
import { AskWorkspace } from "../ask/AskWorkspace.jsx";
import "./reports-workspace.css";

const VIEWS = [
  ["overview", "Overview", "received_purchase_lines"], ["purchases", "Purchases", "received_purchase_lines"],
  ["trend", "Trend", "received_purchase_trend"], ["expensive", "Expensive items", "expensive_received_purchases"],
  ["prices", "Price history", "part_price_history"], ["stock", "Stock", ""], ["stock-cost", "Highest parts cost", ""],
  ["low-stock", "Low stock", ""], ["overdue-invoices", "Overdue invoices", ""],
];
const ROW_COLUMNS = [
  ["receivedAt", "Received"], ["reference", "Receipt"], ["supplier", "Supplier"], ["part", "Part"], ["quantity", "Usable"], ["unitCost", "Unit cost"], ["value", "Received purchase value"],
].map(([id, label], index) => ({ id, label, isRowHeader: index === 0 }));
const localDate = (date = new Date()) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
const ISO_TODAY = localDate();
const ISO_MONTH_START = `${ISO_TODAY.slice(0, 8)}01`;
function stockPeriod(state) {
  const from = new Date(`${ISO_TODAY}T12:00:00`);
  from.setDate(from.getDate() - 29);
  return { from: state.from || localDate(from), to: state.to || ISO_TODAY };
}

function definitionFor(state, locations) {
  const location = locations.find((entry) => entry.id === state.locationId);
  const kind = VIEWS.find(([id]) => id === state.view)?.[2] || "received_purchase_lines";
  const filters = {};
  if (state.supplierId) filters.supplierId = state.supplierId;
  if (state.partId) filters.catalogPartId = state.partId;
  if (kind === "expensive_received_purchases") filters.minUnitPrice = state.minUnitPrice || "500";
  if (state.currency || kind === "expensive_received_purchases") filters.currency = state.currency || "USD";
  const sort = kind === "expensive_received_purchases" ? "highest_unit_cost" : "newest";
  return { version: 1, kind, companyId: location?.companyId || location?.company_id || "", locationIds: location ? [location.id] : [], period: { from: state.from || ISO_MONTH_START, to: state.to || ISO_TODAY, dateBasis: "received_at" }, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC", filters, sort, page: state.page || 1, pageSize: 25 };
}

const money = formatReportMoney;
function rowText(row, key) { return key ? String(row?.[key] ?? "Unknown") : "Unknown"; }

function ReportSummary({ summaries, coverage, compact = false }) {
  return <div className={compact ? "reports-compact-metrics" : "reports-summary-grid"}>
    <article className="reports-primary-value"><span>Received purchase value</span><strong>{summaries.length ? summaries.map(summary => money(summary.currency, summary.value)).join(" · ") : "No recorded cost"}</strong>{compact ? coverage.unknownCostRows > 0 ? <small>Known prices only</small> : null : <small>{coverage.unknownCostRows > 0 ? "Known prices only · " : ""}Usable PO receipts · Delivery and tax excluded</small>}</article>
    <article>
      <span>Receipt lines</span><strong>{coverage.rowCount ?? "Unknown"}</strong>
      {!compact && coverage.unknownCostRows > 0 && <small>{coverage.unknownCostRows} missing cost{coverage.unknownCostRows === 1 ? "" : "s"}</small>}
    </article>
    <article><span>Suppliers</span><strong>{coverage.supplierCount ?? "Unknown"}</strong></article>
    <article className={coverage.reviewRows > 0 ? "reports-review-value" : ""}><span>Needs review</span><strong>{coverage.reviewRows ?? "Unknown"}</strong></article>
  </div>;
}

export function ReportResultRenderer({ result, onPageChange, onPointAction, detail, onClearDay }) {
  const reportRef = useRef(null), recordsRef = useRef(null), overviewRef = useRef(null), minimizedRef = useRef(null);
  const [compact, setCompact] = useState(false);
  const [headerHeight, setHeaderHeight] = useState(0);
  const [summaryHeight, setSummaryHeight] = useState(0);
  const records = detail ? detail.result : result;
  const rows = Array.isArray(records?.rows) ? records.rows : [];
  const charts = Array.isArray(result?.charts) ? result.charts : [];
  const reportKey = result?.export?.contentHash || result?.asOf || "";
  const coverage = result?.coverage || {};
  const scope = result?.effectiveScope || {};
  const isTrend = !detail && result?.kind === "received_purchase_trend";
  const summaries = Array.isArray(result?.summaries) ? result.summaries : null;
  const trends = charts.filter(chart => chart.id?.startsWith("received-purchase-trend:"));
  const trend = trends.length === 1 ? trends[0] : null;
  useEffect(() => {
    if (!summaries) return;
    let frame;
    const measure = () => {
      const records = recordsRef.current;
      const header = records.querySelector('.reports-records-heading');
      const summarySize = minimizedRef.current.offsetHeight;
      setSummaryHeight(summarySize);
      setHeaderHeight(header.offsetHeight + summarySize);
      const container = reportRef.current?.closest(".reports-tab-content");
      const top = container && /auto|scroll/.test(getComputedStyle(container).overflowY) ? container.getBoundingClientRect().top + container.clientTop : 0;
      setCompact(reportRef.current.querySelector(".reports-summary-grid").getBoundingClientRect().bottom <= top + 1);
    };
    const schedule = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(measure); };
    const observer = new ResizeObserver(schedule);
    observer.observe(reportRef.current);
    observer.observe(minimizedRef.current);
    window.addEventListener("scroll", schedule, true);
    window.addEventListener("resize", schedule);
    measure();
    return () => { observer.disconnect(); cancelAnimationFrame(frame); window.removeEventListener("scroll", schedule, true); window.removeEventListener("resize", schedule); };
  }, [result]);
  const showOverview = () => {
    overviewRef.current.focus({ preventScroll: true });
    overviewRef.current.scrollIntoView({ block: "start", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
  };
  const revealFocusedControl = (event) => {
    if (!compact || event.target === overviewRef.current || minimizedRef.current.contains(event.target)) return;
    let bottom = minimizedRef.current.getBoundingClientRect().bottom;
    if (recordsRef.current.contains(event.target)) {
      const heading = recordsRef.current.querySelector(".reports-records-heading");
      if (heading.contains(event.target)) return;
      const columns = recordsRef.current.querySelector("thead");
      bottom = Math.max(bottom, heading.getBoundingClientRect().bottom, columns?.getBoundingClientRect().bottom || 0);
    }
    if (event.target.getBoundingClientRect().top < bottom) event.target.scrollIntoView({ block: "center", behavior: "instant" });
  };
  return <section ref={reportRef} className="reports-result-shell" aria-live="polite" onFocusCapture={summaries ? revealFocusedControl : undefined}>
    {summaries ? <div className="reports-summary-overlay" data-compact={compact}>
        <div ref={minimizedRef} className="reports-minimized-row" aria-hidden={!compact}>
        <div className="reports-records-title"><strong>{result?.title || "Report"}</strong><span className="reports-compact-context">{scope.locations?.map(location => location.name).filter(Boolean).join(", ")}{scope.period ? ` · ${scope.period.from} – ${scope.period.to}` : ""}</span></div>
        <div className="reports-compact-summary" aria-hidden={!compact}>
          <ReportSummary summaries={summaries} coverage={coverage} compact />
          <div className="reports-compact-actions">{summaries.length <= 1 ? <ReportSparkline key={reportKey} chart={trend} onPointAction={onPointAction} selectedDay={detail?.day} interactiveDisabled={!compact} /> : null}
          <button type="button" onClick={showOverview} aria-label="Back to report summary" tabIndex={compact ? 0 : -1} disabled={!compact}>
            <span>Summary ↑</span>
          </button></div>
        </div>
        </div>
    </div> : null}
    <div className="reports-result">
    <header className="reports-result-heading">
      <h2 ref={overviewRef} tabIndex={-1}>{result?.title || "Report"}</h2>
    </header>
    {summaries ? <ReportSummary summaries={summaries} coverage={coverage} /> : null}
    <ReportHighlights native={result} chart={trend} purchases={result?.purchaseHighlights} />
    {charts.length ? <div className="reports-charts">{charts.map((chart) => <ReportChart chart={chart} key={`${reportKey}:${chart.id}`} onPointAction={onPointAction} selectedDay={detail?.day} />)}</div> : null}
    <section ref={recordsRef} className="reports-records" style={{ "--report-sticky-height": `${headerHeight}px`, "--report-summary-height": `${summaryHeight}px` }}>
      {summaries ? <header className="reports-records-heading" data-compact={compact}>
        <div className="reports-detail-title"><h3>{isTrend ? "By period" : "Receipt details"}</h3>{detail ? <><span>{detail.day}{detail.currency ? ` · ${detail.currency}` : ""}</span><Button onClick={onClearDay}>Show full period</Button></> : null}</div>
      </header> : <h3>{isTrend ? "By period" : "Receipt details"}</h3>}
      {detail?.busy ? <p role="status">Loading receipts for {detail.day}…</p> : null}
      {detail?.error ? <p className="reports-error" role="alert">{detail.error}</p> : null}
      {isTrend ? <OperationalDataTable ariaLabel={result?.title || "Report rows"} columns={[{ id: "period", label: "Period", isRowHeader: true }, { id: "value", label: "Received purchase value" }]} className="reports-table">
        {rows.map((row, index) => <OperationalDataRow id={`trend-${index}`} key={`trend-${index}`}><OperationalDataCell label="Period">{row.label || "Unknown"}</OperationalDataCell><OperationalDataCell label="Received purchase value">{money(row.currency, row.value)}</OperationalDataCell></OperationalDataRow>)}
      </OperationalDataTable> : <OperationalDataTable ariaLabel={result?.title || "Report rows"} columns={ROW_COLUMNS} className="reports-table">
        {rows.map((row, index) => {
          const receipt = row.evidence?.find((evidence) => evidence.type === "delivery") || row.evidence?.[0];
          return <OperationalDataRow id={row.deliveryLineId || `${row.receiptLineId || "row"}-${index}`} key={row.deliveryLineId || `${row.receiptLineId || "row"}-${index}`}>
            <OperationalDataCell label="Received">{row.receivedDisplay || rowText(row, "receivedAt")}</OperationalDataCell>
            <OperationalDataCell label="Receipt">{receipt?.href ? <a href={receipt.href}>{receipt.type === "purchase_order" ? `PO ${row.orderNumber || receipt.label}` : row.reference || receipt.label}</a> : row.reference || row.orderNumber || "Unknown"}</OperationalDataCell>
            <OperationalDataCell label="Supplier">{row.supplier?.name || "Unknown"}</OperationalDataCell>
            <OperationalDataCell label="Part">{row.part?.partNumber || "Unknown"}<small>{row.part?.description || ""}</small></OperationalDataCell>
            <OperationalDataCell label="Usable">{rowText(row, "usableQuantity")} {row.uomCode || ""}{Number(row.heldQuantity) > 0 ? <small>Held {row.heldQuantity}</small> : null}{Number(row.rejectedQuantity) > 0 ? <small>Rejected {row.rejectedQuantity}</small> : null}</OperationalDataCell>
            <OperationalDataCell label="Unit cost">{money(row.currency, row.unitCost)}</OperationalDataCell>
            <OperationalDataCell label="Received purchase value">{money(row.currency, row.receivedPurchaseValue)}</OperationalDataCell>
          </OperationalDataRow>;
        })}
      </OperationalDataTable>}
      {!rows.length && !detail?.busy && !detail?.error ? <p className="reports-empty">No recorded receipts match this view.</p> : null}
      {records?.pagination?.pageCount > 1 ? <nav className="reports-pagination" aria-label="Report pages"><Button disabled={records.pagination.page <= 1} onClick={() => onPageChange?.(records.pagination.page - 1)}>Previous</Button><span>Page {records.pagination.page} of {records.pagination.pageCount} · {records.pagination.total} records</span><Button disabled={records.pagination.page >= records.pagination.pageCount} onClick={() => onPageChange?.(records.pagination.page + 1)}>Next</Button></nav> : null}
    </section>
    <details className="reports-coverage"><summary>About this report</summary><div>
      <p className="reports-source-note">Shows purchase-order receipts at recorded prices. Direct receipts, card spending, delivery and tax are not included.</p>
      <p>Only usable received quantity with a recorded unit cost is included. Missing costs, held, rejected, and shortage quantities stay separate.</p>
      <p>{scope.company?.name} · Received date · {scope.timezone || "UTC"}{result?.sourceFreshness?.asOf ? ` · Updated ${result.sourceFreshness.asOfDisplay || result.sourceFreshness.asOf}` : ""}</p>
      {(coverage.notices || []).map((notice, index) => <p key={index}>{typeof notice === "string" ? notice : notice.message}</p>)}
    </div></details>
    </div>
  </section>;
}

async function exportReport(definition, result, format) {
  const response = await fetch("/api/office/reports/export", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json", accept: "application/octet-stream" }, body: JSON.stringify({ definition, expectedContentHash: result.export.contentHash, format }) });
  if (!response.ok) { const body = await response.json().catch(() => ({})); throw new Error(body.error?.message || body.error || body.message || "Could not export this report."); }
  const blob = await response.blob(); const url = URL.createObjectURL(blob); const anchor = document.createElement("a"); anchor.href = url; anchor.download = `report-${result.export.contentHash}.${format}`; anchor.click(); window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const attentionViews = {
  "low-stock": {
    metric: "low_stock", field: "threshold", label: "Available at or below", max: 999999999.999, step: "0.001",
    placeholder: "Shop minimums", hint: "Leave blank to use enabled minimums. A custom limit applies in each part’s own unit.",
  },
  "overdue-invoices": {
    metric: "overdue_invoices", field: "netDays", label: "Fallback net days", max: 3650, step: "1",
    placeholder: "Recorded terms only", hint: "Used only when recorded terms cannot determine a due date. Enter 0 for payment due on issue.",
  },
};

function AttentionControls({ config, state, locations, update }) {
  return <form className="report-attention-controls" onSubmit={event => {
    event.preventDefault();
    update({ [config.field]: event.currentTarget.elements.namedItem(config.field).value });
  }}>
    <label>Shop<Dropdown aria-label="Shop" value={state.locationId} onChange={event => update({ locationId: event.target.value, threshold: "", netDays: "" })}>
      {locations.map(location => <option key={location.id} value={location.id}>{location.name}</option>)}
    </Dropdown></label>
    <label>{config.label}<input aria-describedby="report-criterion-help" type="number" min="0" max={config.max} step={config.step}
      inputMode={config.field === "threshold" ? "decimal" : "numeric"} name={config.field} defaultValue={state[config.field]} placeholder={config.placeholder} /></label>
    <Button type="submit" disabled={!state.locationId}>Apply</Button>
    <span id="report-criterion-help">{config.hint}</span>
  </form>;
}

export function ReportsWorkspace({ locations = [], shopStatus = "ready", retryShops }) {
  const readRoute = useCallback(() => reportRouteState(undefined, locations), [locations]);
  const [state, setState] = useState(readRoute);
  const [result, setResult] = useState(null); const [error, setError] = useState(""); const [busy, setBusy] = useState(false); const [exportBusy, setExportBusy] = useState(false); const requestRef = useRef(0); const controllerRef = useRef(null);
  const selectedSharedId = state.sharedId;
  const selectedPinId = !selectedSharedId && state.pinId;
  const selectedSavedReport = selectedSharedId || selectedPinId;
  const setSelectedPinId = useCallback((pinId, expectedPinId) => setState(current => { if (expectedPinId && current.pinId !== expectedPinId) return current; const next = { ...current, pinId: pinId || "" }; replaceReportRoute(next); return next; }), []);
  const [daySelection, setDaySelection] = useState(null);
  const [dayResult, setDayResult] = useState(null);
  const cancel = useCallback(() => { requestRef.current += 1; controllerRef.current?.abort(); controllerRef.current = null; setBusy(false); }, []);
  useEffect(() => { const restore = () => { cancel(); setDaySelection(null); setState(readRoute()); setResult(null); setError(""); }; window.addEventListener("popstate", restore); return () => { window.removeEventListener("popstate", restore); cancel(); }; }, [cancel, readRoute]);
  useEffect(() => {
    if (!locations.length) return;
    const routed = reportRouteState(undefined, locations);
    setState((current) => current.locationId === routed.locationId && current.unavailableLocation === routed.unavailableLocation ? current : { ...current, locationId: routed.locationId, unavailableLocation: routed.unavailableLocation });
  }, [locations]);
  const update = useCallback((patch) => {
    setDaySelection(null);
    cancel();
    setResult(null);
    setState(current => {
      const next = {
        ...current, ...patch,
        unavailableLocation: current.unavailableLocation && !patch.locationId,
        page: patch.page === undefined && Object.keys(patch).some(key => key !== "page") ? 1 : patch.page ?? current.page,
      };
      // Preserve the requested shop until it can be validated, even across tab changes.
      const requested = next.unavailableLocation && new URLSearchParams(window.location.search).get("reportLocation");
      replaceReportRoute(requested ? { ...next, reportLocation: requested } : next);
      return next;
    });
  }, [cancel]);
  const definition = useMemo(() => definitionFor(state, locations), [state, locations]);
  const pinCompanyId = definition.companyId;
  const { pins, error: pinsError, loading: pinsLoading, refresh: refreshPins } = usePinnedReports(pinCompanyId);
  const selectedPin = pins.find(pin => pin.id === selectedPinId);
  const { reports: sharedReports } = useSharedReports(pinCompanyId);
  const previousPinCompany = useRef(pinCompanyId);
  useEffect(() => {
    if (!pinCompanyId) return;
    const previousCompanyId = previousPinCompany.current;
    previousPinCompany.current = pinCompanyId;
    if (previousCompanyId && previousCompanyId !== pinCompanyId) setSelectedPinId(null);
  }, [pinCompanyId, setSelectedPinId]);
  const selectedLocation = locations.find((location) => location.id === state.locationId);
  const isStockView = state.view === "stock" || state.view === "stock-cost";
  const attention = attentionViews[state.view];
  const scopedStockPeriod = stockPeriod(state);
  const run = useCallback(async () => {
    if (!definition.locationIds.length) return;
    if (state.view === "expensive" && definition.filters.minUnitPrice && !definition.filters.currency) {
      setError("Choose a currency for the minimum unit price.");
      return;
    }
    cancel();
    const path = attention ? "/api/office/reports/attention" : "/api/office/reports/run";
    const body = attention ? {
      metric: attention.metric, companyId: definition.companyId, locationId: state.locationId,
      timezone: definition.timezone,
    } : definition;
    if (attention && state[attention.field] !== "") {
      const raw = state[attention.field];
      if (!raw.trim() || !Number.isFinite(Number(raw))) {
        setError("Enter a valid number or clear the field.");
        return;
      }
      body[attention.field] = Number(raw);
    }
    const sequence = ++requestRef.current;
    const controller = new AbortController();
    controllerRef.current = controller;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(path, { method: "POST", credentials: "same-origin", signal: controller.signal, headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify(body) });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error?.message || payload.error || payload.message || "Could not load this report.");
      if (sequence !== requestRef.current) return;
      const normalized = payload.definition || body;
      const nextResult = payload.result ? { ...payload.result, definition: normalized, options: payload.options || payload.result.options } : { ...payload, definition: normalized };
      setResult(nextResult);
    } catch (nextError) {
      if (sequence === requestRef.current && nextError.name !== "AbortError") setError(nextError.message);
    } finally {
      if (sequence === requestRef.current) setBusy(false);
    }
  }, [attention, cancel, definition, state]);
  useEffect(() => { if (!selectedSavedReport && state.tab === "reports" && !isStockView && !state.unavailableLocation && !(state.view === "prices" && !state.partId)) void run(); }, [selectedSavedReport, isStockView, run, state.partId, state.tab, state.unavailableLocation, state.view]);
  const activeDay = daySelection?.source === result ? daySelection : null;
  useEffect(() => {
    if (!activeDay) return;
    const controller = new AbortController();
    const base = result.definition || definition;
    const dayDefinition = { ...base, kind: base.kind === "expensive_received_purchases" ? base.kind : "received_purchase_lines", period: { ...base.period, from: activeDay.day, to: activeDay.day }, filters: { ...base.filters, ...(activeDay.currency ? { currency: activeDay.currency } : {}) }, page: activeDay.page, sort: "newest" };
    setDayResult({ selection: activeDay, busy: true });
    (async () => {
      try {
        const response = await fetch("/api/office/reports/run", { method: "POST", credentials: "same-origin", signal: controller.signal, headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify(dayDefinition) });
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.error?.message || payload.error || "Could not load this day's receipts.");
        if (!controller.signal.aborted) setDayResult({ selection: activeDay, result: { ...(payload.result || payload), definition: payload.definition || payload.result?.definition || dayDefinition } });
      } catch (failure) { if (!controller.signal.aborted) setDayResult({ selection: activeDay, error: failure.message }); }
    })();
    return () => controller.abort();
  }, [activeDay, result, definition]);
  const detail = activeDay ? { ...activeDay, ...(dayResult?.selection === activeDay ? dayResult : { busy: true }) } : null;
  const selectPart = (part) => update({ partId: part.id, partQuery: part.partNumber });
  const download = async (format) => { const target = detail ? detail.result : result; if (!target) return; setExportBusy(true); setError(""); try { await exportReport(target.definition || definition, target, format); } catch (failure) { setError(failure.message); } finally { setExportBusy(false); } };
  const changePage = (page) => {
    if (activeDay) { setDaySelection({ ...activeDay, page }); return; }
    if (!result) return;
    update({ page });
  };
  const openPoint = (chart, point) => {
    if (point.grain === "day" && chart.id?.startsWith("received-purchase-trend:")) {
      setDaySelection({ source: result, day: point.key, currency: point.currency || chart.currency || state.currency, page: 1 });
      return;
    }
    const patch = { tab: "reports", view: result?.definition?.kind === "expensive_received_purchases" ? "expensive" : "purchases", currency: point.currency || chart.currency || state.currency };
    if (chart.id?.startsWith("received-purchase-suppliers:")) patch.supplierId = point.key;
    if (chart.id?.startsWith("received-purchase-trend:")) Object.assign(patch, drilldownPeriod(point, result?.effectiveScope?.period || result?.definition?.period));
    update(patch);
  };
  const isPriceHistory = state.view === "prices";
  const supplierName = result?.options?.suppliers?.find((supplier) => supplier.id === state.supplierId)?.name || "Supplier selected";
  const partName = state.partQuery || result?.rows?.find((row) => row.part?.catalogPartId === state.partId)?.part?.partNumber || "Part selected";
  const moveTab = (event) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === "Home" ? "reports" : event.key === "End" ? "ask" : state.tab === "reports" ? "ask" : "reports";
    update({ tab: next });
    event.currentTarget.querySelectorAll('[role="tab"]')[next === "reports" ? 0 : 1]?.focus();
  };
  const filters = <OperationsFilterPopover label="Filters" ariaLabel="Filters" popoverClassName="reports-filter-popover" column active={isStockView ? Boolean(state.from || state.to || (state.view === "stock-cost" && state.currency)) : Boolean(state.currency || state.supplierId || state.partId)}>
    <label>Shop<Dropdown aria-label="Shop" value={state.locationId} onChange={(event) => update({ locationId: event.target.value })}>{locations.map((location) => <option key={location.id} value={location.id}>{location.name}</option>)}</Dropdown></label>
    {isStockView ? <><div className="reports-date-fields"><label>From<DatePicker aria-label="Report from" value={scopedStockPeriod.from} onChange={(event) => update({ from: event.target.value })} /></label><label>To<DatePicker aria-label="Report to" value={scopedStockPeriod.to} onChange={(event) => update({ to: event.target.value })} /></label></div>{state.view === "stock-cost" ? <label>Cost currency<CurrencySelector value={state.currency || "USD"} onChange={(event) => update({ currency: event.target.value })} /></label> : null}</> : <>
      <div className="reports-date-fields"><label>From<DatePicker aria-label="Report from" value={state.from || ISO_MONTH_START} onChange={(event) => update({ from: event.target.value })} /></label><label>To<DatePicker aria-label="Report to" value={state.to || ISO_TODAY} onChange={(event) => update({ to: event.target.value })} /></label></div>
      <label>Currency<CurrencySelector value={state.currency || (state.view === "expensive" ? "USD" : "")} onChange={(event) => update({ currency: event.target.value })} /></label>
      <PartCatalogCombobox locationId={state.locationId} purpose="master_match" allowAiFallback={false} allowManualEntry={false} catalogEndpoint="/api/office/inventory/catalog" label={isPriceHistory ? "Part" : "Part (optional)"} value={state.partQuery || ""} onChange={(value) => update({ partId: "", partQuery: value })} onSelect={selectPart} />
      {result?.options?.suppliers?.length || state.supplierId ? <label>Supplier<Dropdown aria-label="Supplier" value={state.supplierId} onChange={(event) => update({ supplierId: event.target.value })}><option value="">All suppliers</option>{state.supplierId && !result?.options?.suppliers?.some((supplier) => supplier.id === state.supplierId) ? <option value={state.supplierId}>{supplierName}</option> : null}{result?.options?.suppliers?.map((supplier) => <option key={supplier.id} value={supplier.id}>{supplier.name}</option>)}</Dropdown></label> : null}
      {state.view === "expensive" ? <label>Minimum unit price<input className="reports-price-filter" inputMode="decimal" value={state.minUnitPrice || "500"} onChange={(event) => update({ minUnitPrice: event.target.value })} /></label> : null}
    </>}
  </OperationsFilterPopover>;
  // Do not mount a conversation under a temporary all-shops scope.
  function renderAsk() {
    if (shopStatus === "loading") return <p className="reports-loading" role="status">Loading shops…</p>;
    if (shopStatus === "error") return <p role="alert">Could not load shops. <Button onClick={retryShops}>Retry loading shops</Button></p>;
    if (state.unavailableLocation) return <Button onClick={() => update({ tab: "reports", sharedId: "", pinId: "" })}>Choose a shop in Reports</Button>;
    if (!definition.companyId || !selectedLocation) return <p role="status">No shop is available for Ask.</p>;
    return <AskWorkspace locations={locations} companyId={definition.companyId} locationIds={definition.locationIds} period={attention ? undefined : isStockView ? scopedStockPeriod : { from: definition.period.from, to: definition.period.to }} currency={attention ? undefined : isStockView ? (state.view === "stock-cost" ? state.currency || "USD" : undefined) : definition.filters.currency} initialFilters={attention || isStockView ? {} : { ...(definition.filters.catalogPartId ? { partId: definition.filters.catalogPartId } : {}), ...(definition.filters.supplierId ? { supplierId: definition.filters.supplierId } : {}) }} />;
  }

  return <section className={`reports-workspace${state.tab === "ask" ? " reports-workspace--ask" : ""}`}>
    <header className="reports-toolbar reports-controls">
      <div className="reports-tabs" role="tablist" aria-label="Reports" onKeyDown={moveTab}>
        <button type="button" role="tab" id="reports-tab-reports" aria-controls={state.tab === "reports" ? "reports-content-reports" : undefined} tabIndex={state.tab === "reports" ? 0 : -1} aria-selected={state.tab === "reports"} onClick={() => update({ tab: "reports" })}>Reports</button>
        <button type="button" role="tab" id="reports-tab-ask" aria-controls={state.tab === "ask" ? "reports-content-ask" : undefined} tabIndex={state.tab === "ask" ? 0 : -1} aria-selected={state.tab === "ask"} onClick={() => update({ tab: "ask" })}>Ask</button>
      </div>
      {state.tab === "reports" ? <div className="reports-toolbar-actions">
        <div className="reports-view"><Dropdown aria-label="Report view"
          value={selectedSharedId ? `shared:${selectedSharedId}` : selectedPinId ? `pin:${selectedPinId}` : state.view}
          onChange={(event) => {
            const view = event.target.value;
            if (view.startsWith("shared:")) { update({ sharedId: view.slice(7), pinId: "" }); return; }
            if (view.startsWith("pin:")) { update({ sharedId: "", pinId: view.slice(4) }); return; }
            update({ sharedId: "", pinId: "", view });
          }}>
          <optgroup label="Reports">{VIEWS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</optgroup>
          {pins.length ? <optgroup label="Your reports"><option disabled value="your-reports-heading">Your reports</option>{pins.map(pin => <option key={pin.id} value={`pin:${pin.id}`}>{pin.name}</option>)}</optgroup> : null}
          {sharedReports.some(report => report.role === "owner") && <optgroup label="Reports you shared"><option disabled value="reports-you-shared-heading">Reports you shared</option>{sharedReports.filter(report => report.role === "owner").map(report => <option key={report.id} value={`shared:${report.id}`}>{report.name}</option>)}</optgroup>}
          {sharedReports.some(report => report.role !== "owner") && <optgroup label="Shared with me"><option disabled value="shared-reports-heading">Shared with me</option>{sharedReports.filter(report => report.role !== "owner").map(report => <option key={report.id} value={`shared:${report.id}`}>{report.name}</option>)}</optgroup>}
          {selectedSharedId && !sharedReports.some(report => report.id === selectedSharedId) && <option value={`shared:${selectedSharedId}`}>Shared report</option>}
        </Dropdown></div>
        {!selectedSavedReport && !attention ? filters : null}
        {!selectedSavedReport && !attention && result ? <MenuTrigger><AriaButton className="reports-export-trigger" isDisabled={exportBusy || Boolean(detail && !detail.result)}>Export <span aria-hidden="true">⌄</span></AriaButton><Popover className="reports-export-popover" placement="bottom end"><Menu aria-label="Export report"><MenuItem onAction={() => download("csv")}>Export CSV</MenuItem><MenuItem onAction={() => download("pdf")}>Export PDF</MenuItem><MenuItem onAction={() => download("xlsx")}>Export Excel</MenuItem></Menu></Popover></MenuTrigger> : null}
      </div> : null}
    </header>
    {pinsError ? <p role="alert">{pinsError} <Button onClick={refreshPins}>Retry your reports</Button></p> : null}
    {shopStatus === "ready" && state.unavailableLocation && !selectedSharedId ? <p role="alert">This shop is unavailable. Choose a shop.</p> : null}
    {state.tab === "reports" && !selectedSavedReport && attention ?
      <AttentionControls key={JSON.stringify([state.view, state.locationId, state[attention.field]])} config={attention} state={state} locations={locations} update={update} /> : null}
    {state.tab === "reports" && !selectedSavedReport && !attention ? <div className="reports-active-filters" aria-label="Report scope">
      <span>{selectedLocation?.name || "Choose a shop"}</span>
      {isStockView ? <><span>{scopedStockPeriod.from} – {scopedStockPeriod.to}</span>{state.view === "stock-cost" ? <span>Cost currency {state.currency || "USD"}</span> : null}</> : <><span>{state.from || ISO_MONTH_START} – {state.to || ISO_TODAY}</span>
        {state.currency || state.view === "expensive" ? <button type="button" onClick={() => state.view !== "expensive" && update({ currency: "" })} disabled={state.view === "expensive"} aria-label={`Currency ${state.currency || "USD"}${state.view !== "expensive" ? ", clear filter" : ""}`}>{state.currency || "USD"}{state.view !== "expensive" ? <span aria-hidden="true"> ×</span> : null}</button> : <span>All currencies</span>}
        {state.supplierId ? <button type="button" onClick={() => update({ supplierId: "" })} aria-label={`Clear supplier filter: ${supplierName}`}>{supplierName} <span aria-hidden="true">×</span></button> : null}
        {state.partId ? <button type="button" onClick={() => update({ partId: "", partQuery: "" })} aria-label={`Clear part filter: ${partName}`}>{partName} <span aria-hidden="true">×</span></button> : null}
        {state.view === "expensive" ? <span>Unit price ≥ {state.minUnitPrice || "500"}</span> : null}
      </>}
    </div> : null}
    <div className="reports-tab-content" role="tabpanel" id={`reports-content-${state.tab}`} aria-labelledby={`reports-tab-${state.tab}`}>
    {state.tab === "reports" && !selectedSavedReport && error ? <p className="reports-error" role="alert">{error}</p> : null}
    {state.tab === "reports" && !selectedSavedReport && busy ? <p className="reports-loading" role="status">Loading report…</p> : null}
    {state.tab === "ask" ? renderAsk() : selectedSharedId ? <SharedReportWorkspace key={selectedSharedId} id={selectedSharedId} onClose={() => update({ sharedId: "" })} /> : selectedPinId ? selectedPin ? <PinnedReportWorkspace key={`${pinCompanyId}:${selectedPin.id}:${selectedPin.updatedAt}`} pin={selectedPin} onChanged={refreshPins} onUnpinned={() => { setSelectedPinId(null, selectedPin.id); refreshPins(); }} /> : <p role={pinsLoading || !pinCompanyId ? "status" : "alert"}>{pinsLoading || !pinCompanyId ? "Loading pinned report…" : "This pinned report is unavailable. Choose another report."}{!pinsLoading && pinCompanyId ? <Button onClick={() => setSelectedPinId(null)}>Back to reports</Button> : null}</p> : <>
      {isPriceHistory && !state.partId ? <p className="reports-empty" role="status">Choose a part in Filters to see its recorded price history.</p> : null}
      {isStockView ? <InventoryReports embedded locations={locations} locationId={state.locationId} onLocationChange={(locationId) => update({ locationId })} period={scopedStockPeriod} timezone={Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"} usageView={state.view === "stock-cost" ? "cost" : "usage"} currency={state.currency || "USD"} /> : null}
    </>}
    {state.tab === "reports" && !selectedSavedReport && result ? attention ? <Manifest report={result} /> : <ReportResultRenderer result={result} onPageChange={changePage} onPointAction={openPoint} detail={detail} onClearDay={() => setDaySelection(null)} /> : null}
    </div>
  </section>;
}
