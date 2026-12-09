import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/Button.jsx";
import { OperationalDataCell, OperationalDataRow, OperationalDataTable } from "../../components/ui/OperationalDataTable.jsx";
import { ReportChart, formatReportMoney } from "../reports/ReportChart.jsx";
import "../reports/reports-workspace.css";
import "./ask-workspace.css";

const active = (status) => status === "queued" || status === "working";
const terminal = (status) => !active(status);
const display = (value, currency, unit) => value == null ? "Unknown" : currency ? formatReportMoney(currency, value) : `${value}${unit ? ` ${unit}` : ""}`;
async function request(path, options = {}) {
  const response = await fetch(`/api/ask${path}`, { credentials: "same-origin", ...options, headers: { accept: "application/json", ...(options.body ? { "content-type": "application/json" } : {}), ...options.headers } });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error?.message || body.message || (typeof body.error === "string" ? body.error : "Could not complete this request."));
  return body;
}
function Sources({ sources = [] }) {
  return sources.length ? <details className="ask-sources"><summary>Sources ({sources.length})</summary><ul>{sources.map((source, i) => <li key={source.id || i}>{source.href && source.href.startsWith("/") && !source.href.startsWith("//") ? <a href={source.href}>{source.label}</a> : source.label}</li>)}</ul></details> : null;
}
function Manifest({ report, runId, onFollowup, onRefresh, busy, historical, headingRef }) {
  const scope = report.scope || {};
  return <section className="ask-report" aria-label="Report">
    <header><div><h2 ref={headingRef} tabIndex={-1}>{report.title || "Report"}</h2><p>{scope.companyName || ""}{scope.locations?.length ? ` · ${scope.locations.map((location) => location.name).join(", ")}` : ""}{scope.period ? ` · ${scope.period.from} – ${scope.period.to}` : ""}{scope.timezone ? ` · ${scope.timezone}` : ""}</p></div>
      {runId ? <div className="ask-export"><Button disabled={busy || historical} onClick={onRefresh}>Refresh</Button><a href={`/api/ask/runs/${encodeURIComponent(runId)}/export?format=csv`}>CSV</a><a href={`/api/ask/runs/${encodeURIComponent(runId)}/export?format=pdf`}>PDF</a></div> : null}</header>
    {report.metrics?.length ? <div className="ask-metrics">{report.metrics.map((metric) => <div key={metric.id}><span>{metric.label}</span><strong>{display(metric.value, metric.currency, metric.unit)}</strong></div>)}</div> : null}
    {report.charts?.map((chart, chartIndex) => <ReportChart key={chart.id} chart={{ ...chart, points: (chart.points || []).map((point, pointIndex) => ({ ...point, askPointIndex: pointIndex, href: point.href?.startsWith("/") && !point.href.startsWith("//") ? point.href : undefined })), formatValue: value => display(value, chart.currency, chart.unit) }} onPointAction={historical || busy || !runId || !(chart.points || []).every(point => point.filter && typeof point.filter === "object" && Object.keys(point.filter).length) ? undefined : (_, point) => onFollowup(point.grain === "day" ? `Show ${point.label}` : `Only ${point.label}`, `report:${runId}:${chartIndex}:${point.askPointIndex}`)} />)}
    {report.tables?.map((table) => <section className="ask-table" key={table.id}><h3>{table.title}</h3><OperationalDataTable ariaLabel={table.title} columns={table.columns.map((column, i) => ({ ...column, isRowHeader: i === 0 }))}>{table.rows.map((row, i) => <OperationalDataRow id={row.id || `row-${i}`} key={row.id || i}>{table.columns.map((column, j) => <OperationalDataCell key={column.id} label={column.label}>{j === 0 && row.href && row.href.startsWith("/") && !row.href.startsWith("//") ? <a href={row.href}>{String(row[column.id] ?? "Unknown")}</a> : display(row[column.id], column.format === "money" ? row.currency || scope.currency : undefined)}</OperationalDataCell>)}</OperationalDataRow>)}</OperationalDataTable>{!table.rows.length ? <p>No matching records.</p> : null}</section>)}
    {historical ? <p className="ask-notice">Open the latest report to refresh or ask a chart follow-up.</p> : null}{report.notices?.map((notice, i) => <p className="ask-notice" key={i}>{notice}</p>)}<Sources sources={report.sources} />{report.asOf ? <p className="ask-asof">As of {report.asOf}</p> : null}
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
    generation.current += 1; current.current = id; setError(""); setMessages([]); setRun(null); setBusy(false); setReportOpen(false); setSelectedReportId(null); setHistoryOpen(false);
    const sequence = generation.current;
    try { await loadConversation(id); } catch (err) { if (sequence === generation.current) setError(err.message); }
  };
  const newConversation = () => { generation.current += 1; current.current = null; setConversation(null); setMessages([]); setRun(null); setError(""); setBusy(false); setReportOpen(false); setSelectedReportId(null); setHistoryOpen(false); setDraft(""); };
  const send = async (text, choiceId) => {
    if (!text.trim() || busy || active(run?.status) || !companyId) return;
    const sequence = generation.current;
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
  const reportRunId = reportMessage?.runId || run?.id;
  const historical = Boolean(reportMessage && latestReport && reportMessage.id !== latestReport.id);
  const validatedPlan = latestReport?.result?.plan;
  const reportScope = latestReport?.result?.report?.scope;
  const effectiveLocationIds = validatedPlan?.locationIds || reportScope?.locations?.map(location => location.id) || conversation?.locationIds || locationIds;
  const effectivePeriod = validatedPlan?.period || reportScope?.period || (conversation ? conversation.period : period);
  const effectiveFilters = validatedPlan ? validatedPlan.filters : (conversation ? conversation.initialFilters : initialFilters);
  const effectiveCurrency = validatedPlan ? validatedPlan.currency : reportScope?.currency || (conversation ? conversation.currency : currency);
  const locked = busy || active(run?.status);
  return <div className={`ask-workspace ask-workspace--${variant}${reportOpen ? " is-report-open" : ""}`}>
    <section className="ask-conversation" aria-label="Ask conversation">
      <header className="ask-conversation-header"><div><h2>Ask</h2><p>Ask about your work or build a report.</p></div><div><Button onClick={() => setHistoryOpen(!historyOpen)} aria-expanded={historyOpen}>History</Button><Button onClick={newConversation}>New conversation</Button></div></header>
      {historyOpen ? <nav className="ask-history" aria-label="Conversation history">{history.length ? history.map((item) => <button key={item.id} type="button" onClick={() => selectConversation(item.id)} aria-current={item.id === conversation?.id ? "page" : undefined}>{item.title || "Conversation"}</button>) : <p>No conversations yet.</p>}</nav> : null}
      <div className="ask-context" aria-label="Conversation scope"><span>{locations.find(location => (location.companyId || location.company_id) === companyId)?.companyName || "Company"}</span><span>{effectiveLocationIds.length ? effectiveLocationIds.map(id => locations.find(location => location.id === id)?.name || reportScope?.locations?.find(location => location.id === id)?.name || id).join(", ") : "All authorized locations"}</span>{effectivePeriod ? <span>{effectivePeriod.from} – {effectivePeriod.to}</span> : null}{effectiveCurrency ? <span>{effectiveCurrency}</span> : null}{effectiveFilters?.partId ? <span>Part selected</span> : null}{effectiveFilters?.supplierId ? <span>Supplier selected</span> : null}</div>
      <div className="ask-messages" aria-live="polite">{!messages.length && !locked ? <p className="ask-intro">Ask a question about the app or your recorded data.</p> : null}{messages.map((message) => <article className={`ask-message ask-message--${message.role}`} key={message.id}><span>{message.role === "user" ? "You" : "Ask"}</span><p>{message.text || message.result?.text}</p>{message.result?.notices?.map((notice, i) => <p className="ask-notice" key={i}>{notice}</p>)}<Sources sources={message.result?.sources} />{message.result?.choices?.map((choice) => <Button key={choice.id} disabled={locked} onClick={() => send(choice.label, choice.id)}>{choice.label}</Button>)}{message.result?.report ? <Button onClick={(event) => { reportTrigger.current = event.currentTarget; setSelectedReportId(message.id); setReportOpen(true); requestAnimationFrame(() => reportHeading.current?.focus({ preventScroll: true })); }}>View report</Button> : null}</article>)}
      {active(run?.status) ? <p role="status">{run.progress || "Preparing your answer…"} <Button disabled={busy} onClick={() => runAction("cancel")}>Cancel</Button></p> : null}
      {run?.status === "failed" || run?.status === "cancelled" ? <p role="status">{run.error?.message || (run.status === "cancelled" ? "Cancelled." : "Could not complete this request.")} <Button disabled={busy} onClick={() => runAction("retry")}>Retry</Button></p> : null}
      {error ? <p className="ask-error" role="alert">{error} <Button onClick={() => { setError(""); if (current.current) loadConversation(current.current).catch(err => setError(err.message)); else loadHistory().catch(err => setError(err.message)); }}>Try again</Button></p> : null}</div>
      <form className="ask-composer" onSubmit={(event) => { event.preventDefault(); void send(draft); }}><label htmlFor={`ask-question-${variant}`}>Your question</label><div><textarea id={`ask-question-${variant}`} value={draft} onChange={(event) => setDraft(event.target.value)} placeholder="Ask a question…" rows={2} /><Button type="submit" variant="primary" disabled={!draft.trim() || locked || !companyId}>Ask</Button></div>{!companyId ? <p>Select a company to use Ask.</p> : null}</form>
    </section>
    {report ? <div className="ask-report-pane"><Button onClick={() => { setReportOpen(false); requestAnimationFrame(() => reportTrigger.current?.focus({ preventScroll: true })); }} className="ask-back">Back to conversation</Button><Manifest report={report} runId={reportRunId} onFollowup={(text, choiceId) => void send(text, choiceId)} onRefresh={() => send("Refresh this report.", `refresh:${reportRunId}`)} busy={locked} historical={historical} headingRef={reportHeading} /></div> : null}
  </div>;
}
