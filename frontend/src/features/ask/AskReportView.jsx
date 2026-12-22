import { pricedAmount, recordNotices, recordTotals } from "../../../../src/server/modules/ask/ask-record-totals.js";
import { formatReportQuantity } from "../reports/chart-values.js";
import { priceOverview } from "./price-overview.js";
import { reportMeasures } from "../reports/report-insights.js";
import { ReportHighlights } from "../reports/ReportHighlights.jsx";
import { useEffect, useRef, useState } from "react";
import { askChartKind } from "../../../../shared/ask-chart.js";
import { ReportToolbar } from "./ReportToolbar.jsx";
import { Button } from "../../components/ui/Button.jsx";
import { OperationalDataCell, OperationalDataRow, OperationalDataTable } from "../../components/ui/OperationalDataTable.jsx";
import { SecondaryDetailPanel, SecondaryDetailSection } from "../../components/ui/SecondaryDetailPanel.jsx";
import { ReportChart, formatReportAmount } from "../reports/ReportChart.jsx";
import { downloadCustomerDocument } from "../customer-documents/customer-document-export.js";
import { findServiceOrderSource, recordSourceNavigation } from "./record-source-navigation.js";
import { askRequest as request } from "./pinned-reports.js";
const display = (value, currency, unit) => value == null ? "Unknown" : currency ? formatReportAmount(currency, value) : formatReportQuantity(value, unit);
function ServiceOrderSource({ identity, label, runId }) {
  const [evidence, setEvidence] = useState(null);
  const pendingRequest = useRef(null);
  useEffect(() => () => pendingRequest.current?.abort(), []);

  const openEvidence = async () => {
    pendingRequest.current?.abort();
    const controller = new AbortController();
    pendingRequest.current = controller;
    setEvidence({ status: "loading" });
    try {
      const payload = await request(`/runs/${encodeURIComponent(runId)}`, { cache: "no-store", signal: controller.signal });
      const authorizedRun = payload.run;
      const target = authorizedRun?.id === runId && ["complete","partially_complete"].includes(authorizedRun.status)
        ? findServiceOrderSource(authorizedRun.result, identity) : null;
      if (!target) throw new Error("Service order unavailable");
      if (!controller.signal.aborted) setEvidence({ status: "ready", target });
    } catch {
      if (!controller.signal.aborted) setEvidence({ status: "unavailable" });
    }
  };
  const closeEvidence = () => {
    pendingRequest.current?.abort();
    setEvidence(null);
  };
  const target = evidence?.target;
  return <>
    <Button type="button" className="ask-source-link" aria-haspopup="dialog" onClick={openEvidence}>{label}</Button>
    <SecondaryDetailPanel
      open={Boolean(evidence)}
      onOpenChange={open => { if (!open) closeEvidence(); }}
      title="Odoo service order"
      eyebrow="Source evidence"
      size="compact"
      placement="side"
    >
      {evidence?.status === "loading" ? <p role="status">Loading service order…</p> : null}
      {evidence?.status === "unavailable" ? <p role="alert">This service order is unavailable.</p> : null}
      {target ? <>
        <SecondaryDetailSection title={target.record || "Service order"}>
          <dl>
            <dt>Status</dt><dd>{target.status || "Unknown"}</dd>
            <dt>{target.dateEvidence || "Date"}</dt><dd>{target.date || "Unknown"}</dd>
          </dl>
        </SecondaryDetailSection>
        <SecondaryDetailSection
          title={target.archive ? "Listed order lines" : "Listed service lines"}
          description="Installation and consumption are unverified."
        >
          {target.moreLines && <p>Showing the first 100 lines.</p>}
          {target.serviceLines?.length
            ? <ul style={{ overflowWrap: "anywhere" }}>{target.serviceLines.map((line, i) => <li key={i}>{line}</li>)}</ul>
            : <p>No listed service lines are available.</p>}
        </SecondaryDetailSection>
      </> : null}
    </SecondaryDetailPanel>
  </>;
}

export function RecordSource({ item, label, runId }) {
  const [pending, setPending] = useState(false), [error, setError] = useState("");
  const navigation = recordSourceNavigation(item.target);
  if (item.target?.kind === "odoo_service_order") {
    const identity = navigation?.serviceOrder;
    return identity && runId
      ? <ServiceOrderSource key={`${runId}:${identity.companyId}:${identity.assetId}:${identity.id}`} identity={identity} label={label} runId={runId} />
      : label;
  }
  if (navigation?.revisionId) return <><Button className="ask-source-link" disabled={pending} onClick={async () => {
    setPending(true); setError("");
    try { await downloadCustomerDocument({ revisionId: navigation.revisionId }); }
    catch (failure) { setError(failure.message); }
    finally { setPending(false); }
  }}>{label} · PDF</Button>{error ? <span className="ask-error" role="alert">{error}</span> : null}</>;
  const href = item.recordHref || item.href || navigation?.href;
  return href?.startsWith("/") && !href.startsWith("//") ? <a href={href}>{label}</a> : label;
}
export function RelatedRecords({ items, runId, visible = [], moreRecords }) {
  const [limit, setLimit] = useState(3);
  if (!items?.length) return null;
  const total = items.length;
  const linked = new Set(visible.map(link => typeof link === 'string' ? link : link?.kind && link.kind+':'+link.id));
  items = items.filter(item => !linked.has(item.href || item.target?.kind+':'+item.target?.id));
  if (!items.length) return null;
  return <section className="ask-related-records" aria-label="Related records">
    <strong>{items.length < total ? "Other records" : "Records"} ({items.length})</strong>
    {moreRecords && <p>Only the first 5,000 links are shown. Narrow the dates or filters to see others.</p>}
    <div>{items.slice(0,limit).map((item,index) =>
      <RecordSource item={item} label={item.label} runId={runId} key={index} />
    )}</div>
    {items.length > limit && <button type="button" className="ask-inline-more" onClick={()=>setLimit(limit+20)}>
      Show {Math.min(items.length-limit,20)} more records
    </button>}
    {limit > 3 && <button type="button" className="ask-inline-more" onClick={()=>setLimit(3)}>Show fewer records</button>}
  </section>;
}

export function InvoiceLinks({ links }) {
  if (!links?.length) return null;
  return <span className="ask-invoice-links">{links.map(({ label, href }) =>
    /^\/(?:api\/office\/(?:inventory\/purchasing\/[^/]+\/bills\/[^/]+|invoice-extractions\/[^/]+\/source)|\?[^#]*invoiceRun=[^#]+)$/.test(href)
      ? <a key={href} href={href} target="_blank" rel="noopener noreferrer">{label}</a> : null
  )}</span>;
}

export function PurchaseLinks({ orders, compact = false }) {
  const [limit,setLimit] = useState(5);
  if (!orders?.length) return null;
  return <div className="ask-purchase-links">
    {!compact && <strong>Purchase orders ({orders.length})</strong>}
    {orders.slice(0,limit).map(order => <div key={order.id}>
      <RecordSource item={order} label={order.number} />
      <InvoiceLinks links={order.invoiceLinks} />
    </div>)}
    {orders.length > limit && <button type="button" className="ask-inline-more" onClick={()=>setLimit(limit+20)}>
      Show {Math.min(20,orders.length-limit)} more orders
    </button>}
  </div>;
}

export function RecordDocuments({ row }) {
  const revision = row?.target?.kind === "invoice" && recordSourceNavigation(row.target)?.revisionId;
  const payment = revision && row.id && ["Receipt","Refund","Reversal"].includes(row.kind);
  if (!payment && !row?.invoiceLinks?.length && !row?.purchaseOrders?.length) return null;
  return <>
    {payment && <span className="ask-invoice-links">
      <a href={"/api/customer-documents/revisions/"+revision+"/payments/export"+(row.kind==="Receipt" ? "?receiptId="+encodeURIComponent(row.id) : "")}>
        {row.kind==="Receipt" ? "Receipt PDF" : "Statement PDF"}
      </a>
    </span>}
    <InvoiceLinks links={row.invoiceLinks} />
    <PurchaseLinks compact orders={row.purchaseOrders} />
  </>;
}

export function Sources({ sources = [], runId, expanded = false }) {
  return sources.length ? <details className="ask-sources" open={expanded}><summary>Sources ({sources.length})</summary><ul>{sources.map((source, i) => <li key={source.id || i}><RecordSource item={source} label={source.label} runId={runId} /></li>)}</ul></details> : null;
}

const evidenceMetrics = new Set(["low_stock", "overdue_invoices", "odoo_service_order_count", "odoo_listed_part_quantity", "fill_events", "fill_quantity"]);
const dateRange = period => period ? `${period.from} – ${period.to}` : "";
const incompleteValue = item => item.value === null || Number(item.unknownCount) > 0
  || item.valueStatus === "partial" || item.valueStatus === "unknown";

function splitCohort(label, scope) {
  for (const [cohort, period] of [["Selected period", scope.period], ["Comparison period", scope.comparisonPeriod]]) {
    if (!scope.comparisonPeriod || !period) continue;
    const suffix = ` · ${cohort} · ${dateRange(period)}`;
    if (label.endsWith(suffix)) return { name: label.slice(0, -suffix.length), cohort };
  }
  return { name: label };
}

function hasPointFilter(point) {
  return Boolean(point.filter && typeof point.filter === "object" && Object.keys(point.filter).length);
}

function ManifestTable({ table, currency, runId, heading }) {
  function linkColumn(row) {
    if (row.recordHref) return table.columns.find(column => column.id === "part") || table.columns[0];
    if (row.target?.kind) return table.columns[0];
    if (!row.href || ["/?adminView=operations", "/?adminView=operations&inspectionView=list"].includes(row.href)) return null;
    if (table.columns[0]?.id !== "yard") return table.columns[0];
    const params = new URLSearchParams(row.href.split("?")[1]);
    if (params.has("unitId")) return table.columns.find(column => column.id === "vehicle");
    if (params.has("reportFrom")) {
      return table.columns.find(column => ["day", "week", "month"].includes(column.id)) || table.columns[0];
    }
    return table.columns[0];
  }
  return <section className="ask-table">
    <h3>{heading || table.title}</h3>
    <OperationalDataTable ariaLabel={table.title} columns={table.columns.map((column, index) => ({ ...column, isRowHeader: index === 0 }))}>
      {table.rows.map((row, index) => {
        const linkedColumn = linkColumn(row);
        return <OperationalDataRow id={row.id || `row-${index}`} key={row.id || index}>
        {table.columns.map((column, columnIndex) => <OperationalDataCell key={column.id} label={column.label}>
          {column === linkedColumn
            ? <RecordSource item={row} label={String(row[column.id] ?? "Unknown")} runId={runId} />
            : table.id==="purchase" && column.id==="total" ? pricedAmount(row.total,row.currency)
            : display(row[column.id], column.format === "money" ? row.currency || currency : undefined)}
        {columnIndex === 0 && <RecordDocuments row={row} />}
        </OperationalDataCell>)}
        </OperationalDataRow>;
      })}
    </OperationalDataTable>
    {!table.rows.length ? <p>No matching records.</p> : null}
  </section>;
}

export function Manifest({ report, runId, onFollowup, busy, historical, headingRef, recordLookup, onPin, pinned, pinBusy, onEdit, canShare, shared, exportUrl }) {
  const exportHref = format => exportUrl ? exportUrl(format) : `/api/ask/runs/${encodeURIComponent(runId)}/export?format=${format}`;
  const pdfEndpoint = runId || exportUrl ? exportHref("pdf") : null;
  const [downloadState, setDownloadState] = useState(null);
  const downloadRequest = useRef(null);
  useEffect(() => () => {
    downloadRequest.current?.controller.abort();
    downloadRequest.current = null;
  }, [pdfEndpoint]);
  const download = downloadState?.reportKey === pdfEndpoint ? downloadState : null;
  const downloadReport = async format => {
    if (downloadRequest.current?.reportKey === pdfEndpoint) return;
    downloadRequest.current?.controller.abort();
    const pending = { reportKey: pdfEndpoint, controller: new AbortController() };
    const label = format === "xlsx" ? "Excel" : "PDF";
    downloadRequest.current = pending;
    setDownloadState({ reportKey: pdfEndpoint, label, pending: true });
    try {
      await downloadCustomerDocument(undefined, {
        endpoint: exportHref(format),
        method: "GET",
        ...(format === "xlsx" && {
          contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          fileName: "report.xlsx",
          invalidDownloadMessage: "The report download did not return an Excel workbook.",
        }),
        fetchImpl: (endpoint, options) => fetch(endpoint, { ...options, signal: pending.controller.signal }),
      });
      if (downloadRequest.current === pending) setDownloadState(null);
    } catch (failure) {
      if (downloadRequest.current === pending && !pending.controller.signal.aborted) {
        setDownloadState({ reportKey: pdfEndpoint, label, error: failure.message || `The ${label} could not be downloaded.` });
      }
    } finally {
      if (downloadRequest.current === pending) downloadRequest.current = null;
    }
  };
  const scope = report.scope || {};
  const repairSplit = report.definition?.metrics?.length === 3 &&
    ["repair_known_parts_cost", "repair_known_labor_cost", "repair_known_vendor_cost"]
      .every(id => report.definition.metrics.includes(id)) && !scope.comparisonPeriod;
  const title = repairSplit && report.title === report.metrics?.map(item => item.label).join(" and ")
    ? "Repair cost breakdown" : report.title || "Report";
  const metricTitle = scope.comparisonPeriod ? title.replace(/ by period$/, "") : title;
  const prices = !recordLookup && priceOverview(report);
  const metrics = prices?.metrics || report.metrics || [];
  const charts = prices?.charts || report.charts || [];
  const tables = report.tables || [];
  const totals = recordLookup ? recordTotals(tables[0]?.id, report) : null;
  const notices = recordLookup ? recordNotices(tables[0]?.id, report) : report.notices || [];
  // These saved report families carry essential coverage facts in their notes.
  const evidenceNotes = [report.definition?.metric, ...(report.definition?.metrics || []), ...metrics.map(metric => metric.id), ...tables.map(table => table.id)]
    .some(id => String(id || "").split(":").some(name => evidenceMetrics.has(name)));
  const visibleNotes = recordLookup || evidenceNotes;
  const locations = scope.locations?.map(location => location.name).join(", ");
  const scopeLine = [recordLookup && scope.companyName, locations, dateRange(scope.period)].filter(Boolean).join(" · ");
  const partial = !recordLookup && (report.comparisonCoverage === "partial" || (report.metrics || []).some(incompleteValue)
    || charts.some(chart => (chart.points || []).some(incompleteValue))
    || tables.some(table => table.rows.some(incompleteValue)));
  const coverageReason = partial && notices.find(note =>
    note.length <= 155 && /missing|incomplete|unknown|unconfirmed|unavailable|excluded/i.test(note));
  const remainingNotes = notices.filter(note => note !== coverageReason);
  const reportFacts = [
    ["Company", scope.companyName],
    ["Time zone", scope.timezone],
    ["Currency", scope.currency],
    ["As of", report.asOf],
  ].filter(([, value]) => value);

  let primaryChartIndex = 0;
  let primaryIsTimeline = false;
  let primaryPointCount = -1;
  let primaryIsSelected = false;
  const chartViews = charts.map((chart, chartIndex) => {
    const points = chart.points || [];
    const { name, cohort } = splitCohort(chart.title || "Chart", scope);
    const pointCount = points.filter(point => point.value != null && point.value !== "").length;
    // Older saved answers used "bar" for every axis. Resolve those from
    // their original metric and grain without changing chart/action indices.
    const metric = chart.id?.replace(/^(current|baseline):/, "").split(":")[0];
    const kind = !pointCount ? "bar" : chart.kind === "bar" ? askChartKind(metric, points) : chart.kind;
    const timeline = (kind === "line" || kind === "column") && pointCount > 1;
    const isSelected = Boolean(scope.comparisonPeriod && pointCount > 0
      && (chart.id?.startsWith("current:") || cohort === "Selected period"));
    const preferred = isSelected !== primaryIsSelected ? isSelected
      : timeline !== primaryIsTimeline ? timeline : pointCount > primaryPointCount;
    if (preferred) {
      primaryChartIndex = chartIndex;
      primaryIsTimeline = timeline;
      primaryPointCount = pointCount;
      primaryIsSelected = isSelected;
    }
    const prefix = `${metricTitle} by `;
    const heading = !pointCount && points.length && charts.length === 1 ? "Missing values" : name.startsWith(prefix) ? `By ${name.slice(prefix.length)}` : name;
    const canFollowUp = Boolean(onFollowup) && !recordLookup && !historical && !busy && runId
      && (prices || points.every(hasPointFilter));
    return <ReportChart key={`${runId}:${chart.id}`} chart={{
      ...chart,
      kind,
      actionLabel: "Ask about this value",
      additive: !partial && ["received_value", "received_quantity", "workorder_count", "inspection_count", "actual_labor_minutes"].includes(metric),
      title: cohort ? `${heading} · ${cohort}` : heading,
      points: points.map((point, pointIndex) => ({
        ...point,
        actionEnabled: !prices || hasPointFilter(point),
        askPointIndex: prices ? 0 : pointIndex,
        askChartIndex: prices ? point.sourceChart : chartIndex,
        href: point.href?.startsWith("/") && !point.href.startsWith("//") ? point.href : undefined,
      })),
      formatValue: value => display(value, chart.currency, chart.unit),
    }} onPointAction={canFollowUp ? (_, point) =>
      onFollowup(point.grain ? `Show ${point.label}` : `Only ${point.label}`, `report:${runId}:${point.askChartIndex}:${point.askPointIndex}`) : undefined} />;
  });
  const tableViews = tables.map(table => <ManifestTable key={table.id} table={table} heading={!recordLookup && tables.length === 1 && table.title === title ? "Breakdown" : undefined} currency={scope.currency} runId={runId} />);

  return <section className="ask-report" aria-label={recordLookup ? "Results" : "Report"}>
    <header><div><h2 ref={headingRef} tabIndex={-1}>{title}</h2>{scopeLine ? <p>{scopeLine}</p> : null}</div>
      {pdfEndpoint ? <ReportToolbar runId={runId} csvHref={exportHref("csv")} canShare={canShare} shared={shared} busy={busy} onPin={onPin} pinned={pinned} pinBusy={pinBusy} onEdit={onEdit} exportPending={download?.pending} onDownload={downloadReport} /> : null}</header>
    {download?.error ? <p className="ask-error" role="alert">{download.error} Select {download.label} to try again.</p> : null}
    {scope.comparisonPeriod || scope.assetType || scope.family ? <div className="ask-report-filters" role="group" aria-label="Report filters">
      {scope.comparisonPeriod ? <span>Comparison {dateRange(scope.comparisonPeriod)}</span> : null}
      {scope.assetType ? <span>Vehicle type · {scope.assetType}</span> : null}
      {scope.family ? <span>Part family · {scope.family}</span> : null}
    </div> : null}
    {historical ? <p className="ask-notice">{recordLookup ? "These are earlier results." : "Open the latest report to ask a chart follow-up."}</p> : null}
    {partial ? <p className="ask-report-partial"><strong>Partial data</strong> · {coverageReason ? <span>{coverageReason}</span> : (report.comparisonCoverage === "partial" ? "Comparison data is incomplete." : "Some values are unknown or incomplete.")}</p> : null}
    {totals?.text && <p className="ask-record-total">{totals.text}</p>}
    {totals?.notes.map(note => <p key={note} className="ask-notice">{note}</p>)}
    {metrics.length ? <dl className="ask-metrics">{metrics.map(metric => {
      const { name, cohort } = splitCohort(metric.label, scope);
      return <div key={metric.id}>
        <dt>{metric.id === "received_value:Unknown" ? "Receipts without a known value" : !cohort && name === title && reportMeasures[report.definition?.metric] ? reportMeasures[report.definition.metric][1] : cohort && name === metricTitle ? <span className="ask-visually-hidden">{name} · </span> : name}
          {cohort ? `${name === metricTitle ? "" : " · "}${cohort}` : null}</dt>
        <dd>{display(metric.value, metric.currency, metric.unit)}</dd>
      </div>;
    })}</dl> : null}
    <div className={chartViews.length > 1 ? "ask-overview has-breakdowns" : "ask-overview"} data-repair-split={repairSplit && chartViews.length === 3 || undefined}>
      {chartViews[primaryChartIndex]}
      {!recordLookup && <ReportHighlights report={prices?.insights || report} chart={charts[primaryChartIndex]} purchases={report.purchaseHighlights} />}
      {chartViews.filter((_, index) => index !== primaryChartIndex)}
    </div>
    {visibleNotes && remainingNotes.length ? <aside className="ask-report-coverage" aria-label="Data coverage">{remainingNotes.map((notice, index) => <p className="ask-notice" key={index}>{notice}</p>)}</aside> : null}
    <RelatedRecords items={report.recordLinks} moreRecords={report.moreRecords} runId={runId} visible={report.tables?.flatMap(table => table.rows.map(row => row.target))} />
    {tableViews}
    <footer className="ask-report-support">
      {!visibleNotes && remainingNotes.map((notice, index) => <p className="ask-notice" key={index}>{notice}</p>)}
      {!!reportFacts.length && <dl className="ask-report-facts">{reportFacts.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>}
      <PurchaseLinks orders={report.purchaseOrders} />
      <Sources expanded={!recordLookup} sources={report.sources} runId={runId} />
    </footer>
  </section>;
}
