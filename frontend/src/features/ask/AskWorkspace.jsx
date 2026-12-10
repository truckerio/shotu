import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/Button.jsx";
import { OperationalDataCell, OperationalDataRow, OperationalDataTable } from "../../components/ui/OperationalDataTable.jsx";
import { SecondaryDetailPanel, SecondaryDetailSection } from "../../components/ui/SecondaryDetailPanel.jsx";
import { ReportChart, formatReportMoney } from "../reports/ReportChart.jsx";
import { downloadCustomerDocument } from "../customer-documents/customer-document-export.js";
import { findServiceOrderSource, recordSourceNavigation } from "./record-source-navigation.js";
import "../reports/reports-workspace.css";
import { useMediaQuery } from "../../hooks/useMediaQuery.js";
import "./ask-workspace.css";

const active = (status) => status === "queued" || status === "working";
const terminal = (status) => !active(status);
// Measure only the interacted row, so history loading needs no observers or timers.
const measureHistoryTitle = (event) => {
  const button = event.currentTarget;
  const viewport = button.querySelector(".ask-history-title");
  const text = viewport.firstElementChild;
  const overflow = Math.max(0, Math.ceil(text.getBoundingClientRect().width) - viewport.clientWidth);
  button.style.setProperty("--history-title-travel", `${-overflow}px`);
  button.style.setProperty("--history-title-duration", `${Math.max(2, overflow / 45)}s`);
  button.dataset.overflow = String(overflow > 1);
};

const historyTitle = (value) => {
  const title = typeof value === "string" ? value.trim() : "";
  return !title || title.toLowerCase() === "new conversation" ? "Untitled chat" : title;
};
const display = (value, currency, unit) => value == null ? "Unknown" : currency ? formatReportMoney(currency, value) : `${value}${unit ? ` ${unit}` : ""}`;
async function request(path, options = {}) {
  const response = await fetch(`/api/ask${path}`, { credentials: "same-origin", ...options, headers: { accept: "application/json", ...(options.body ? { "content-type": "application/json" } : {}), ...options.headers } });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error?.message || body.message || (typeof body.error === "string" ? body.error : "Could not complete this request."));
  return body;
}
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
      const target = authorizedRun?.id === runId && authorizedRun.status === "complete"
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
          title="Listed service lines"
          description="Installation and consumption are unverified."
        >
          {target.serviceLines?.length
            ? <ul style={{ overflowWrap: "anywhere" }}>{target.serviceLines.map((line, i) => <li key={i}>{line}</li>)}</ul>
            : <p>No listed service lines are available.</p>}
        </SecondaryDetailSection>
      </> : null}
    </SecondaryDetailPanel>
  </>;
}

function RecordSource({ item, label, runId }) {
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
  const href = navigation?.href || item.href;
  return href?.startsWith("/") && !href.startsWith("//") ? <a href={href}>{label}</a> : label;
}
function Sources({ sources = [], runId }) {
  return sources.length ? <details className="ask-sources"><summary>Sources ({sources.length})</summary><ul>{sources.map((source, i) => <li key={source.id || i}><RecordSource item={source} label={source.label} runId={runId} /></li>)}</ul></details> : null;
}

const evidenceMetrics = new Set(["odoo_service_order_count", "odoo_listed_part_quantity", "fill_events", "fill_quantity"]);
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

function ManifestTable({ table, currency, runId }) {
  return <section className="ask-table">
    <h3>{table.title}</h3>
    <OperationalDataTable ariaLabel={table.title} columns={table.columns.map((column, index) => ({ ...column, isRowHeader: index === 0 }))}>
      {table.rows.map((row, index) => <OperationalDataRow id={row.id || `row-${index}`} key={row.id || index}>
        {table.columns.map((column, columnIndex) => <OperationalDataCell key={column.id} label={column.label}>
          {columnIndex === 0 && (row.target || row.href)
            ? <RecordSource item={row} label={String(row[column.id] ?? "Unknown")} runId={runId} />
            : display(row[column.id], column.format === "money" ? row.currency || currency : undefined)}
        </OperationalDataCell>)}
      </OperationalDataRow>)}
    </OperationalDataTable>
    {!table.rows.length ? <p>No matching records.</p> : null}
  </section>;
}

function ReportDisclosure({ label, caption, children }) {
  return <details className="ask-report-disclosure">
    <summary>{label}{caption ? <> <small>{caption}</small></> : null}</summary>
    <div className="ask-disclosure-content">{children}</div>
  </details>;
}

function Manifest({ report, runId, onFollowup, onRefresh, busy, historical, headingRef, recordLookup }) {
  const scope = report.scope || {};
  const title = report.title || "Report";
  const metricTitle = scope.comparisonPeriod ? title.replace(/ by period$/, "") : title;
  const metrics = report.metrics || [];
  const charts = report.charts || [];
  const tables = report.tables || [];
  const notices = report.notices || [];
  // These saved report families carry essential coverage facts in their notes.
  const evidenceNotes = [report.definition?.metric, ...(report.definition?.metrics || []), ...metrics.map(metric => metric.id), ...tables.map(table => table.id)]
    .some(id => String(id || "").split(":").some(name => evidenceMetrics.has(name)));
  const visibleNotes = recordLookup || evidenceNotes;
  const locations = scope.locations?.map(location => location.name).join(", ");
  const scopeLine = [recordLookup && scope.companyName, locations, dateRange(scope.period)].filter(Boolean).join(" · ");
  const rowCount = tables.reduce((count, table) => count + table.rows.length, 0);
  const partial = !recordLookup && (report.comparisonCoverage === "partial" || metrics.some(incompleteValue)
    || charts.some(chart => (chart.points || []).some(incompleteValue))
    || tables.some(table => table.rows.some(incompleteValue)));
  const reportFacts = [
    ["Company", scope.companyName],
    ["Time zone", scope.timezone],
    ["Currency", scope.currency],
    ["As of", report.asOf],
  ].filter(([, value]) => value);

  let primaryChartIndex = 0;
  let primaryPointCount = 0;
  let primaryIsSelected = false;
  const chartViews = charts.map((chart, chartIndex) => {
    const points = chart.points || [];
    const { name, cohort } = splitCohort(chart.title || "Chart", scope);
    const pointCount = points.filter(point => point.value != null && point.value !== "").length;
    const isSelected = Boolean(scope.comparisonPeriod && pointCount > 0
      && (chart.id?.startsWith("current:") || cohort === "Selected period"));
    if ((isSelected && !primaryIsSelected) || (isSelected === primaryIsSelected && pointCount > primaryPointCount)) {
      primaryChartIndex = chartIndex;
      primaryPointCount = pointCount;
      primaryIsSelected = isSelected;
    }
    const prefix = `${metricTitle} by `;
    const heading = name.startsWith(prefix) ? `By ${name.slice(prefix.length)}` : name;
    const canFollowUp = !recordLookup && !historical && !busy && runId
      && points.every(point => point.filter && typeof point.filter === "object" && Object.keys(point.filter).length);
    return <ReportChart key={chart.id} chart={{
      ...chart,
      title: cohort ? `${heading} · ${cohort}` : heading,
      points: points.map((point, pointIndex) => ({
        ...point,
        askPointIndex: pointIndex,
        href: point.href?.startsWith("/") && !point.href.startsWith("//") ? point.href : undefined,
      })),
      formatValue: value => display(value, chart.currency, chart.unit),
    }} onPointAction={canFollowUp ? (_, point) =>
      onFollowup(point.grain === "day" ? `Show ${point.label}` : `Only ${point.label}`, `report:${runId}:${chartIndex}:${point.askPointIndex}`) : undefined} />;
  });
  const tableViews = tables.map(table => <ManifestTable key={table.id} table={table} currency={scope.currency} runId={runId} />);

  return <section className="ask-report" aria-label={recordLookup ? "Results" : "Report"}>
    <header><div><h2 ref={headingRef} tabIndex={-1}>{title}</h2>{scopeLine ? <p>{scopeLine}</p> : null}</div>
      {runId ? <div className="ask-export"><Button disabled={busy || historical} onClick={onRefresh}>Refresh</Button><a href={`/api/ask/runs/${encodeURIComponent(runId)}/export?format=csv`}>CSV</a><a href={`/api/ask/runs/${encodeURIComponent(runId)}/export?format=pdf`}>PDF</a></div> : null}</header>
    {scope.comparisonPeriod || scope.assetType || scope.family ? <div className="ask-report-filters" role="group" aria-label="Report filters">
      {scope.comparisonPeriod ? <span>Comparison {dateRange(scope.comparisonPeriod)}</span> : null}
      {scope.assetType ? <span>Vehicle type · {scope.assetType}</span> : null}
      {scope.family ? <span>Part family · {scope.family}</span> : null}
    </div> : null}
    {historical ? <p className="ask-notice">{recordLookup ? "Open the latest results to refresh." : "Open the latest report to refresh or ask a chart follow-up."}</p> : null}
    {partial ? <p className="ask-report-partial">Partial data</p> : null}
    {metrics.length ? <dl className="ask-metrics">{metrics.map(metric => {
      const { name, cohort } = splitCohort(metric.label, scope);
      return <div key={metric.id}>
        <dt>{cohort && name === metricTitle ? <span className="ask-visually-hidden">{name} · </span> : name}
          {cohort ? `${name === metricTitle ? "" : " · "}${cohort}` : null}</dt>
        <dd>{display(metric.value, metric.currency, metric.unit)}</dd>
      </div>;
    })}</dl> : null}
    {chartViews[primaryChartIndex]}
    {recordLookup ? tableViews : null}
    {visibleNotes && notices.length ? <aside className="ask-report-coverage" aria-label="Data coverage">{notices.map((notice, index) => <p className="ask-notice" key={index}>{notice}</p>)}</aside> : null}
    <div className="ask-report-support">
      {charts.length > 1 ? <ReportDisclosure label="More charts">{chartViews.filter((_, index) => index !== primaryChartIndex)}</ReportDisclosure> : null}
      {!recordLookup && tables.length ? <ReportDisclosure label="View details" caption={`${rowCount.toLocaleString()} ${rowCount === 1 ? "row" : "rows"}`}>{tableViews}</ReportDisclosure> : null}
      <Sources sources={report.sources} runId={runId} />
      {reportFacts.length || (!visibleNotes && notices.length) ? <ReportDisclosure label="About this report" caption={!visibleNotes && notices.length ? "Data notes" : undefined}>
        {reportFacts.length ? <dl className="ask-report-facts">{reportFacts.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl> : null}
        {!visibleNotes ? notices.map((notice, index) => <p className="ask-notice" key={index}>{notice}</p>) : null}
      </ReportDisclosure> : null}
    </div>
  </section>;
}

/** Shared conversation surface for Reports and the application-wide panel. */
export function AskWorkspace({ locations = [], companyId: suppliedCompanyId, locationIds: suppliedLocationIds, period, context, currency, initialFilters, variant = "workspace" }) {
  const companyId = suppliedCompanyId || locations[0]?.companyId || locations[0]?.company_id || "";
  const locationIds = suppliedLocationIds || locations.filter((location) => (location.companyId || location.company_id) === companyId).map((location) => location.id);
  const scopeKey = JSON.stringify([companyId, locationIds, period, context, currency, initialFilters]);
  const [history, setHistory] = useState([]), [conversation, setConversation] = useState(null), [messages, setMessages] = useState([]), [run, setRun] = useState(null), [draft, setDraft] = useState(""), [error, setError] = useState(""), [busy, setBusy] = useState(false), [reportOpen, setReportOpen] = useState(false), [historyOpen, setHistoryOpen] = useState(false);
  const generation = useRef(0), current = useRef(null), reportHeading = useRef(null), reportTrigger = useRef(null);
  const [selectedReportId, setSelectedReportId] = useState(null);
  const [reportClosed, setReportClosed] = useState(false);
  const compact = useMediaQuery("(max-width: 1100px)") || variant === "panel";
  const composerRef = useRef(null), messagesRef = useRef(null), nearBottom = useRef(true);
  useLayoutEffect(() => { if (!draft && composerRef.current) composerRef.current.style.height = "auto"; }, [draft]);
  useLayoutEffect(() => {
    const node = messagesRef.current;
    if (node && nearBottom.current) node.scrollTop = node.scrollHeight;
  }, [messages, run, error]);
  const loadHistory = useCallback(async () => {
    if (!companyId) return;
    const sequence = generation.current;
    const payload = await request(`/conversations?companyId=${encodeURIComponent(companyId)}`);
    if (sequence === generation.current) setHistory(payload.conversations || []);
  }, [companyId]);
  const loadConversation = useCallback(async (id) => {
    const sequence = generation.current;
    const payload = await request(`/conversations/${encodeURIComponent(id)}`);
    if (sequence !== generation.current || current.current !== id) return;
    if (payload.conversation?.companyId !== companyId) { current.current = null; throw new Error("This conversation is unavailable for the selected company."); }
    setConversation(payload.conversation); setMessages(payload.messages || []);
    const runs = payload.runs || []; setRun(runs[runs.length - 1] || null);
  }, [companyId]);
  useLayoutEffect(() => {
    generation.current += 1; current.current = null; setHistory([]); setHistoryOpen(false); setDraft(""); setConversation(null); setMessages([]); setRun(null); setError(""); setBusy(false); setReportOpen(false); setSelectedReportId(null);
    let mounted = true;
    if (companyId) request(`/conversations?companyId=${encodeURIComponent(companyId)}`).then((payload) => { if (mounted) setHistory(payload.conversations || []); }).catch((err) => { if (mounted) setError(err.message); });
    return () => { mounted = false; };
  }, [scopeKey]);
  useEffect(() => {
    if (!run?.id || !active(run.status)) return;
    let stopped = false;
    const timer = setTimeout(async () => {
      try {
        const payload = await request(`/runs/${encodeURIComponent(run.id)}`);
        if (stopped) return;
        setRun(payload.run);
        if (terminal(payload.run.status) && current.current === payload.run.conversationId) { await loadConversation(payload.run.conversationId); await loadHistory(); }
      } catch (err) { if (!stopped) setError(err.message); }
    }, 1000);
    return () => { stopped = true; clearTimeout(timer); };
  }, [run, loadConversation, loadHistory]);
  const selectConversation = async (id) => {
    nearBottom.current = true;
    setReportClosed(false);
    if (compact) setTimeout(() => composerRef.current?.focus(), 0);
    generation.current += 1; current.current = id; setError(""); setMessages([]); setRun(null); setBusy(false); setReportOpen(false); setSelectedReportId(null); setHistoryOpen(false);
    const sequence = generation.current;
    try { await loadConversation(id); } catch (err) { if (sequence === generation.current) setError(err.message); }
  };
  const newConversation = () => { nearBottom.current = true; setReportClosed(false); if (compact) setTimeout(() => composerRef.current?.focus(), 0); generation.current += 1; current.current = null; setConversation(null); setMessages([]); setRun(null); setError(""); setBusy(false); setReportOpen(false); setSelectedReportId(null); setHistoryOpen(false); setDraft(""); };
  const send = async (text, choiceId) => {
    if (!text.trim() || busy || active(run?.status) || !companyId) return;
    const sequence = generation.current;
    nearBottom.current = true;
    setBusy(true); setError("");
    try {
      let id = current.current;
      if (!id) {
        const payload = await request("/conversations", { method: "POST", body: JSON.stringify({ companyId, locationIds, ...(context ? { context } : {}), ...(period ? { period } : {}), ...(currency ? { currency } : {}), ...(initialFilters && Object.keys(initialFilters).length ? { initialFilters } : {}), timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC" }) });
        if (sequence !== generation.current) return;
        id = payload.conversation.id; current.current = id; setConversation(payload.conversation);
      }
      const payload = await request(`/conversations/${encodeURIComponent(id)}/messages`, { method: "POST", body: JSON.stringify({ text: text.trim(), clientMessageId: crypto.randomUUID(), ...(choiceId ? { choiceId } : {}) }) });
      if (sequence !== generation.current) return;
      setDraft(""); setReportOpen(false); setSelectedReportId(null); await loadConversation(id); if (sequence !== generation.current) return; setRun(payload.run); await loadHistory();
    } catch (err) { if (sequence === generation.current) setError(err.message); } finally { if (sequence === generation.current) setBusy(false); }
  };
  const runAction = async (action, id = run?.id) => {
    const sequence = generation.current, conversationId = current.current;
    setBusy(true); setError("");
    try { const payload = await request(`/runs/${encodeURIComponent(id)}/${action}`, { method: "POST" }); if (sequence !== generation.current) return; setRun(payload.run); if (terminal(payload.run.status) && conversationId) await loadConversation(conversationId); }
    catch (err) { if (sequence === generation.current) setError(err.message); } finally { if (sequence === generation.current) setBusy(false); }
  };
  const latestReport = [...messages].reverse().find((message) => message.result?.report);
  const reportMessage = messages.find(message => message.id === selectedReportId && message.result?.report) || latestReport;
  const report = reportMessage?.result?.report || run?.result?.report;
  const reportRunId = reportMessage ? reportMessage.runId : run?.id;
  const recordLookup = (reportMessage?.result || run?.result)?.type === "record_lookup";
  const latestRecords = latestReport?.result?.type === "record_lookup";
  const historical = Boolean(reportMessage && latestReport && reportMessage.id !== latestReport.id);
  const validatedPlan = latestReport?.result?.plan;
  const reportScope = latestReport?.result?.report?.scope;
  const effectiveLocationIds = latestRecords ? reportScope?.locations?.map(location => location.id) || [] : validatedPlan?.locationIds || reportScope?.locations?.map(location => location.id) || conversation?.locationIds || locationIds;
  const effectivePeriod = latestRecords ? reportScope?.period : validatedPlan?.period || reportScope?.period || (conversation ? conversation.period : period);
  const effectiveFilters = latestRecords ? undefined : validatedPlan ? validatedPlan.filters : (conversation ? conversation.initialFilters : initialFilters);
  const effectiveCurrency = latestRecords ? undefined : validatedPlan ? validatedPlan.currency : reportScope?.currency || (conversation ? conversation.currency : currency);
  const locked = busy || active(run?.status);
  const historyContent = <><Button onClick={newConversation}>New conversation</Button><nav className="ask-history" aria-label="Conversation history">{history.length ? history.map((item) => {
    const title = historyTitle(item.title);
    return <button key={item.id} type="button" title={title} onMouseEnter={measureHistoryTitle} onFocus={measureHistoryTitle} onClick={() => selectConversation(item.id)} aria-current={item.id === conversation?.id ? "page" : undefined}><span className="ask-history-title"><span className="ask-history-title-text">{title}</span></span></button>;
  }) : <p>No conversations yet.</p>}</nav></>;
  return <div className={`ask-workspace ask-workspace--${variant}${reportOpen ? " is-report-open" : ""}`}>
    {!compact ? <aside className="ask-history-rail">{historyContent}</aside> : null}
    {compact && historyOpen ? <SecondaryDetailPanel open onOpenChange={setHistoryOpen} onClose={() => setHistoryOpen(false)} title="Conversation history" eyebrow="Ask" placement="side" size="compact" closeLabel="Close history">{historyContent}</SecondaryDetailPanel> : null}
    <section className="ask-conversation" aria-label="Ask conversation">
      <header className="ask-conversation-header"><h2>Ask</h2>{compact ? <div><Button onClick={() => setHistoryOpen(true)} aria-expanded={historyOpen}>History</Button><Button onClick={newConversation} aria-label="New conversation">New</Button></div> : null}</header>
      <div className="ask-context" aria-label="Conversation scope"><span>{locations.find(location => (location.companyId || location.company_id) === companyId)?.companyName || "Company"}</span><span>{effectiveLocationIds.length ? effectiveLocationIds.map(id => locations.find(location => location.id === id)?.name || reportScope?.locations?.find(location => location.id === id)?.name || id).join(", ") : latestRecords ? "Company-wide" : "All authorized locations"}</span>{effectivePeriod ? <span>{effectivePeriod.from} – {effectivePeriod.to}</span> : null}{effectiveCurrency ? <span>{effectiveCurrency}</span> : null}{effectiveFilters?.partId ? <span>Part selected</span> : null}{effectiveFilters?.supplierId ? <span>Supplier selected</span> : null}</div>
      <div className="ask-messages" ref={messagesRef} onScroll={(event) => { const node = event.currentTarget; nearBottom.current = node.scrollHeight - node.scrollTop - node.clientHeight < 80; }} aria-live="polite">{!messages.length && !locked ? <h3 className="ask-intro">What would you like to know?</h3> : null}{messages.map((message) => <article className={`ask-message ask-message--${message.role}`} key={message.id}><span>{message.role === "user" ? "You" : "Ask"}</span><p>{message.text || message.result?.text}</p>{message.result?.notices?.map((notice, i) => <p className="ask-notice" key={i}>{notice}</p>)}<Sources sources={message.result?.sources} runId={message.runId} />{message.result?.choices?.map((choice) => <Button key={choice.id} disabled={locked} onClick={() => send(choice.label, choice.id)}>{choice.label}</Button>)}{message.result?.report ? <Button onClick={(event) => { reportTrigger.current = event.currentTarget; setSelectedReportId(message.id); setReportClosed(false); setReportOpen(true); requestAnimationFrame(() => reportHeading.current?.focus({ preventScroll: true })); }}>{message.result.type === "record_lookup" ? "View results" : "View report"}</Button> : null}</article>)}
      {active(run?.status) ? <p role="status">{run.progress || "Preparing your answer…"} <Button disabled={busy} onClick={() => runAction("cancel")}>Cancel</Button></p> : null}
      {run?.status === "failed" || run?.status === "cancelled" ? <p role="status">{run.error?.message || (run.status === "cancelled" ? "Cancelled." : "Could not complete this request.")} <Button disabled={busy} onClick={() => runAction("retry")}>Retry</Button></p> : null}
      {error ? <p className="ask-error" role="alert">{error} <Button onClick={() => { setError(""); if (current.current) loadConversation(current.current).catch(err => setError(err.message)); else loadHistory().catch(err => setError(err.message)); }}>Try again</Button></p> : null}</div>
      <form className="ask-composer" onSubmit={(event) => { event.preventDefault(); void send(draft); }}><label htmlFor={`ask-question-${variant}`}>Your question</label><div><textarea ref={composerRef} id={`ask-question-${variant}`} value={draft} onChange={(event) => { setDraft(event.target.value); event.currentTarget.style.height = "auto"; event.currentTarget.style.height = `${Math.min(event.currentTarget.scrollHeight, 160)}px`; }} onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(draft); } }} placeholder="Ask a question…" rows={1} /><Button type="submit" variant="primary" disabled={!draft.trim() || locked || !companyId}>Ask</Button></div>{!companyId ? <p>Select a company to use Ask.</p> : null}</form>
    </section>
    {report && !reportClosed ? <div className="ask-report-pane"><Button onClick={() => { setReportOpen(false); setReportClosed(true); requestAnimationFrame(() => reportTrigger.current?.focus({ preventScroll: true })); }} className="ask-back">Back to conversation</Button><Manifest key={reportMessage?.id || reportRunId} report={report} runId={reportRunId} onFollowup={(text, choiceId) => void send(text, choiceId)} onRefresh={() => send(recordLookup ? "Refresh these results." : "Refresh this report.", `${recordLookup ? "record-refresh" : "refresh"}:${reportRunId}`)} busy={locked} historical={historical} headingRef={reportHeading} recordLookup={recordLookup} /></div> : null}
  </div>;
}
