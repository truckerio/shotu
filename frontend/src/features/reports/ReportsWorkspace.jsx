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
import "./reports-workspace.css";

const VIEWS = [
  ["overview", "Overview", "received_purchase_lines"], ["purchases", "Purchases", "received_purchase_lines"],
  ["trend", "Trend", "received_purchase_trend"], ["expensive", "Expensive items", "expensive_received_purchases"],
  ["prices", "Price history", "part_price_history"], ["stock", "Stock", ""],
];
const ROW_COLUMNS = [
  ["receivedAt", "Received"], ["reference", "Receipt"], ["supplier", "Supplier"], ["part", "Part"], ["quantity", "Usable"], ["unitCost", "Unit cost"], ["value", "Received purchase value"],
].map(([id, label], index) => ({ id, label, isRowHeader: index === 0 }));
const localDate = (date = new Date()) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
const ISO_TODAY = localDate();
const ISO_MONTH_START = `${ISO_TODAY.slice(0, 8)}01`;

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

function money(currency, value) {
  if (value === null || value === undefined || value === "") return "Unknown";
  const [integer, decimal] = String(value).split(".");
  const formatted = integer.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (decimal === undefined ? "" : `.${decimal}`);
  return `${currency ? `${currency} ` : ""}${formatted}`;
}
function rowText(row, key) { return key ? String(row?.[key] ?? "Unknown") : "Unknown"; }

export function ReportResultRenderer({ result, onPageChange, onPointAction }) {
  const rows = Array.isArray(result?.rows) ? result.rows : [];
  const charts = Array.isArray(result?.charts) ? result.charts : [];
  const coverage = result?.coverage || {};
  const scope = result?.effectiveScope || {};
  const isTrend = result?.kind === "received_purchase_trend";
  return <section className="reports-result" aria-live="polite">
    <header className="reports-result-heading">
      <h2>{result?.title || "Report"}</h2>
    </header>
    {Array.isArray(result?.summaries) ? <div className="reports-summary-grid">
      <article className="reports-primary-value"><span>Received purchase value</span><strong>{result.summaries.length ? result.summaries.map((summary) => money(summary.currency, summary.value)).join(" · ") : "No recorded cost"}</strong><small>{coverage.unknownCostRows > 0 ? "Known prices only · " : ""}Usable PO receipts · Delivery and tax excluded</small></article>
      <article><span>Receipt lines</span><strong>{coverage.rowCount ?? "Unknown"}</strong></article>
      <article><span>Suppliers</span><strong>{coverage.supplierCount ?? "Unknown"}</strong></article>
      <article className={coverage.reviewRows > 0 ? "reports-review-value" : ""}><span>Needs review</span><strong>{coverage.reviewRows ?? "Unknown"}</strong></article>
    </div> : null}
    {charts.length ? <div className="reports-charts">{charts.map((chart) => <ReportChart chart={chart} key={chart.id} onPointAction={onPointAction} />)}</div> : null}
    <section className="reports-records"><h3>{isTrend ? "By period" : "Receipt details"}</h3>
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
      {!rows.length ? <p className="reports-empty">No recorded receipts match this view.</p> : null}
      {result?.pagination?.pageCount > 1 ? <nav className="reports-pagination" aria-label="Report pages"><Button disabled={result.pagination.page <= 1} onClick={() => onPageChange?.(result.pagination.page - 1)}>Previous</Button><span>Page {result.pagination.page} of {result.pagination.pageCount} · {result.pagination.total} records</span><Button disabled={result.pagination.page >= result.pagination.pageCount} onClick={() => onPageChange?.(result.pagination.page + 1)}>Next</Button></nav> : null}
    </section>
    <details className="reports-coverage"><summary>About this report</summary><div>
      <p className="reports-source-note">Shows purchase-order receipts at recorded prices. Direct receipts, card spending, delivery and tax are not included.</p>
      <p>Only usable received quantity with a recorded unit cost is included. Missing costs, held, rejected, and shortage quantities stay separate.</p>
      <p>{scope.company?.name} · Received date · {scope.timezone || "UTC"}{result?.sourceFreshness?.asOf ? ` · Updated ${result.sourceFreshness.asOfDisplay || result.sourceFreshness.asOf}` : ""}</p>
      {(coverage.notices || []).map((notice, index) => <p key={index}>{typeof notice === "string" ? notice : notice.message}</p>)}
    </div></details>
  </section>;
}

function ReportChart({ chart, onPointAction }) {
  const points = chart.points || [];
  const maximum = Math.max(0, ...points.map((point) => Number(point.value) || 0));
  const title = chart.id?.startsWith("received-purchase-trend:") ? "Purchases over time" : chart.id?.startsWith("received-purchase-suppliers:") ? "By supplier" : chart.title;
  const action = (point) => point.href ? <a href={point.href}>{point.label}</a> : onPointAction ? <button type="button" onClick={() => onPointAction(chart, point)}>{point.label}</button> : point.label;
  const position = (point, index) => ({ x: 64 + index / (points.length - 1) * 552, y: 150 - (maximum ? Number(point.value) / maximum * 130 : 0) });
  const path = points.length > 1 ? points.map((point, index) => { const { x, y } = position(point, index); return `${index ? "L" : "M"}${x},${y}`; }).join(" ") : "";
  return <section className={`reports-chart${points.length === 1 && chart.kind === "line" ? " is-single-period" : ""}`}>
    <header><h3>{title}</h3><span>{chart.currency}</span></header>
    {!points.length ? <p className="reports-empty">No recorded values for this period.</p> : chart.kind === "line" && points.length === 1 ? <div className="reports-single-period"><strong>{money(chart.currency, points[0].value)}</strong><div>{action(points[0])}<span>One period recorded</span></div></div> : <>
      {chart.kind === "line" ? <svg className="reports-line-chart" viewBox="0 0 640 184" role="img" aria-label={`${chart.title} line chart`}>
        {[0, .5, 1].map((ratio) => <g key={ratio}><line x1="64" x2="616" y1={150 - ratio * 130} y2={150 - ratio * 130} stroke="currentColor" className="reports-chart-grid" /><text x="52" y={154 - ratio * 130} textAnchor="end">{(maximum * ratio).toLocaleString(undefined, { maximumFractionDigits: 2, notation: "compact" })}</text></g>)}
        <path d={path} fill="none" stroke="currentColor" strokeWidth="2.5" />
        {points.map((point, index) => { const { x, y } = position(point, index); return <circle key={point.key} cx={x} cy={y} r="4" fill="currentColor" />; })}
        <text x="64" y="178">{points[0].label}</text><text x="616" y="178" textAnchor="end">{points.at(-1).label}</text>
      </svg> : null}
      {chart.kind === "line" ? <details className="reports-point-values"><summary>View exact values</summary><ol aria-label={`${chart.title} exact values`}>{points.map((point) => <li key={point.key}>{action(point)}<strong>{money(chart.currency, point.value)}</strong></li>)}</ol></details> : <ol aria-label={`${chart.title} exact values`}>{points.map((point) => <li key={point.key}><div>{action(point)}<strong>{money(chart.currency, point.value)}</strong></div><span className="reports-bar" aria-hidden="true"><i style={{ "--report-bar": `${maximum ? Math.max(0, Number(point.value) / maximum * 100) : 0}%` }} /></span></li>)}</ol>}
    </>}
  </section>;
}

async function exportReport(definition, result, format) {
  const response = await fetch("/api/office/reports/export", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json", accept: "application/octet-stream" }, body: JSON.stringify({ definition, expectedContentHash: result.export.contentHash, format }) });
  if (!response.ok) { const body = await response.json().catch(() => ({})); throw new Error(body.error?.message || body.error || body.message || "Could not export this report."); }
  const blob = await response.blob(); const url = URL.createObjectURL(blob); const anchor = document.createElement("a"); anchor.href = url; anchor.download = `report-${result.export.contentHash}.${format}`; anchor.click(); window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function ReportsWorkspace({ locations = [] }) {
  const readRoute = useCallback(() => reportRouteState(undefined, locations), [locations]);
  const [state, setState] = useState(readRoute);
  const [result, setResult] = useState(null); const [error, setError] = useState(""); const [busy, setBusy] = useState(false); const [exportBusy, setExportBusy] = useState(false); const [question, setQuestion] = useState(""); const [clarification, setClarification] = useState(null); const requestRef = useRef(0); const controllerRef = useRef(null);
  const cancel = useCallback(() => { requestRef.current += 1; controllerRef.current?.abort(); controllerRef.current = null; setBusy(false); }, []);
  useEffect(() => { const restore = () => { cancel(); setState(readRoute()); setResult(null); setError(""); }; window.addEventListener("popstate", restore); return () => { window.removeEventListener("popstate", restore); cancel(); }; }, [cancel, readRoute]);
  useEffect(() => {
    if (!locations.length) return;
    const routed = reportRouteState(undefined, locations);
    setState((current) => current.locationId === routed.locationId && current.unavailableLocation === routed.unavailableLocation ? current : { ...current, locationId: routed.locationId, unavailableLocation: routed.unavailableLocation });
  }, [locations]);
  const update = useCallback((patch) => { cancel(); setResult(null); setState((current) => { const next = { ...current, ...patch, unavailableLocation: false, page: patch.page === undefined && Object.keys(patch).some((key) => key !== "page") ? 1 : patch.page ?? current.page }; replaceReportRoute(next); return next; }); }, [cancel]);
  const definition = useMemo(() => definitionFor(state, locations), [state, locations]);
  const selectedLocation = locations.find((location) => location.id === state.locationId);
  const run = useCallback(async (path = "/api/office/reports/run", body = definition) => {
    if (!definition.locationIds.length) return;
    if (state.view === "expensive" && definition.filters.minUnitPrice && !definition.filters.currency) {
      setError("Choose a currency for the minimum unit price.");
      return;
    }
    cancel();
    const sequence = ++requestRef.current;
    const controller = new AbortController();
    controllerRef.current = controller;
    setBusy(true);
    setError("");
    setClarification(null);
    try {
      const response = await fetch(path, { method: "POST", credentials: "same-origin", signal: controller.signal, headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify(body) });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error?.message || payload.error || payload.message || "Could not load this report.");
      if (sequence !== requestRef.current) return;
      if (payload.state === "needs_clarification") {
        setClarification(payload.clarification || payload);
        setResult(null);
        return;
      }
      const normalized = payload.definition || body;
      const nextResult = payload.result ? { ...payload.result, definition: normalized, options: payload.options || payload.result.options } : { ...payload, definition: normalized };
      setResult(nextResult);
      if (payload.definition && state.tab === "ask") {
        const nextView = VIEWS.find(([, , kind]) => kind === normalized.kind)?.[0] || state.view;
        setState((current) => {
          const next = {
            ...current,
            view: nextView,
            locationId: normalized.locationIds?.[0] || current.locationId,
            from: normalized.period?.from || "",
            to: normalized.period?.to || "",
            partId: normalized.filters?.catalogPartId || "",
            supplierId: normalized.filters?.supplierId || "",
            minUnitPrice: normalized.filters?.minUnitPrice || "",
            currency: normalized.filters?.currency || "",
            page: normalized.page || 1,
          };
          const unchanged = Object.keys(next).every((key) => next[key] === current[key]);
          if (!unchanged) replaceReportRoute(next);
          return unchanged ? current : next;
        });
      }
    } catch (nextError) {
      if (sequence === requestRef.current && nextError.name !== "AbortError") setError(nextError.message);
    } finally {
      if (sequence === requestRef.current) setBusy(false);
    }
  }, [cancel, definition, state.view]);
  useEffect(() => { if (state.tab === "reports" && state.view !== "stock" && !state.unavailableLocation && !(state.view === "prices" && !state.partId)) void run(); }, [run, state.partId, state.tab, state.unavailableLocation, state.view]);
  const selectPart = (part) => update({ partId: part.catalogPartId, partQuery: part.partNumber });
  const download = async (format) => { if (!result) return; setExportBusy(true); setError(""); try { await exportReport(result.definition || definition, result, format); } catch (failure) { setError(failure.message); } finally { setExportBusy(false); } };
  const changePage = (page) => {
    if (!result) return;
    const nextDefinition = { ...(result.definition || definition), page };
    update({ page });
    if (state.tab === "ask") void run("/api/office/reports/run", nextDefinition);
  };
  const openPoint = (chart, point) => {
    const patch = { tab: "reports", view: "purchases", currency: point.currency || chart.currency || state.currency };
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
  const filters = <OperationsFilterPopover label="Filters" ariaLabel="Filters" popoverClassName="reports-filter-popover" column active={Boolean(state.currency || state.supplierId || state.partId)}>
    <label>Shop<Dropdown aria-label="Shop" value={state.locationId} onChange={(event) => update({ locationId: event.target.value })}>{locations.map((location) => <option key={location.id} value={location.id}>{location.name}</option>)}</Dropdown></label>
    {state.view !== "stock" ? <>
      <div className="reports-date-fields"><label>From<DatePicker aria-label="Report from" value={state.from || ISO_MONTH_START} onChange={(event) => update({ from: event.target.value })} /></label><label>To<DatePicker aria-label="Report to" value={state.to || ISO_TODAY} onChange={(event) => update({ to: event.target.value })} /></label></div>
      <label>Currency<CurrencySelector value={state.currency || (state.view === "expensive" ? "USD" : "")} onChange={(event) => update({ currency: event.target.value })} /></label>
      <PartCatalogCombobox locationId={state.locationId} purpose="master_match" allowAiFallback={false} allowManualEntry={false} catalogEndpoint="/api/office/inventory/catalog" label={isPriceHistory ? "Part" : "Part (optional)"} value={state.partQuery || ""} onChange={(value) => update({ partId: "", partQuery: value })} onSelect={selectPart} />
      {result?.options?.suppliers?.length || state.supplierId ? <label>Supplier<Dropdown aria-label="Supplier" value={state.supplierId} onChange={(event) => update({ supplierId: event.target.value })}><option value="">All suppliers</option>{state.supplierId && !result?.options?.suppliers?.some((supplier) => supplier.id === state.supplierId) ? <option value={state.supplierId}>{supplierName}</option> : null}{result?.options?.suppliers?.map((supplier) => <option key={supplier.id} value={supplier.id}>{supplier.name}</option>)}</Dropdown></label> : null}
      {state.view === "expensive" ? <label>Minimum unit price<input className="reports-price-filter" inputMode="decimal" value={state.minUnitPrice || "500"} onChange={(event) => update({ minUnitPrice: event.target.value })} /></label> : null}
    </> : null}
  </OperationsFilterPopover>;
  return <section className="reports-workspace">
    <header className="reports-toolbar reports-controls">
      <div className="reports-tabs" role="tablist" aria-label="Reports" onKeyDown={moveTab}>
        <button type="button" role="tab" id="reports-tab-reports" aria-controls={state.tab === "reports" ? "reports-content-reports" : undefined} tabIndex={state.tab === "reports" ? 0 : -1} aria-selected={state.tab === "reports"} onClick={() => update({ tab: "reports" })}>Reports</button>
        <button type="button" role="tab" id="reports-tab-ask" aria-controls={state.tab === "ask" ? "reports-content-ask" : undefined} tabIndex={state.tab === "ask" ? 0 : -1} aria-selected={state.tab === "ask"} onClick={() => update({ tab: "ask" })}>Ask</button>
      </div>
      <div className="reports-toolbar-actions">
        <div className="reports-view"><Dropdown aria-label="Report view" value={state.view} onChange={(event) => update({ view: event.target.value })}>{VIEWS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</Dropdown></div>
        {filters}
        {result ? <MenuTrigger><AriaButton className="reports-export-trigger" isDisabled={exportBusy}>Export <span aria-hidden="true">⌄</span></AriaButton><Popover className="reports-export-popover" placement="bottom end"><Menu aria-label="Export report"><MenuItem onAction={() => download("csv")}>Export CSV</MenuItem><MenuItem onAction={() => download("pdf")}>Export PDF</MenuItem></Menu></Popover></MenuTrigger> : null}
      </div>
    </header>
    {state.unavailableLocation ? <p role="alert">This shop is unavailable. Choose a shop.</p> : null}
    <div className="reports-active-filters" aria-label="Report scope">
      <span>{selectedLocation?.name || "Choose a shop"}</span>
      {state.view !== "stock" ? <><span>{state.from || ISO_MONTH_START} – {state.to || ISO_TODAY}</span>
        {state.currency || state.view === "expensive" ? <button type="button" onClick={() => state.view !== "expensive" && update({ currency: "" })} disabled={state.view === "expensive"} aria-label={`Currency ${state.currency || "USD"}${state.view !== "expensive" ? ", clear filter" : ""}`}>{state.currency || "USD"}{state.view !== "expensive" ? <span aria-hidden="true"> ×</span> : null}</button> : <span>All currencies</span>}
        {state.supplierId ? <button type="button" onClick={() => update({ supplierId: "" })} aria-label={`Clear supplier filter: ${supplierName}`}>{supplierName} <span aria-hidden="true">×</span></button> : null}
        {state.partId ? <button type="button" onClick={() => update({ partId: "", partQuery: "" })} aria-label={`Clear part filter: ${partName}`}>{partName} <span aria-hidden="true">×</span></button> : null}
        {state.view === "expensive" ? <span>Unit price ≥ {state.minUnitPrice || "500"}</span> : null}
      </> : null}
    </div>
    <div className="reports-tab-content" role="tabpanel" id={`reports-content-${state.tab}`} aria-labelledby={`reports-tab-${state.tab}`}>
    {error ? <p className="reports-error" role="alert">{error}</p> : null}
    {busy ? <p className="reports-loading" role="status">{state.tab === "ask" ? "Preparing report…" : "Loading report…"}</p> : null}
    {state.tab === "ask" ? <section className="reports-ask">
      <form onSubmit={(event) => { event.preventDefault(); if (question.trim()) void run("/api/office/reports/ask", { question: question.trim(), definition }); }}>
        <label htmlFor="reports-question">What would you like to know?</label>
        <div><textarea id="reports-question" aria-label="Question" value={question} onChange={(event) => setQuestion(event.target.value)} placeholder="Compare recorded purchase prices…" rows={2} /><Button type="submit" variant="primary" disabled={!question.trim() || busy}>Ask</Button></div>
        <p>Ask about received purchases, part prices or expensive items.</p>
      </form>
      {clarification ? <section className="reports-clarification"><p>{clarification.message || "Choose one option to continue."}</p>{clarification.choices?.map((choice) => <Button key={choice.id || choice.label} onClick={() => { setQuestion(choice.label || ""); if (choice.definition) void run("/api/office/reports/run", choice.definition); }}>{choice.label}</Button>)}</section> : null}
    </section> : <>
      {isPriceHistory && !state.partId ? <p className="reports-empty" role="status">Choose a part in Filters to see its recorded price history.</p> : null}
      {state.view === "stock" ? <InventoryReports locations={locations} locationId={state.locationId} onLocationChange={(locationId) => update({ locationId })} /> : null}
    </>}
    {result ? <ReportResultRenderer result={result} onPageChange={changePage} onPointAction={openPoint} /> : null}
    </div>
  </section>;
}
