import { ConversationHistory } from "./ConversationHistory.jsx";
import { ArrowLeft, ArrowUp, ArrowUpRight, ClockRewind, Edit05 } from "@untitledui/icons";
import { IconButton } from "../../components/ui/IconButton.jsx";
import { useAskCompanyRole } from "../../app/AskAssistant.jsx";
import { AskPanelIntro, panelDestination } from "./AskPanel.jsx";
import { reportFocus, requestsReport } from "./report-focus.js";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/Button.jsx";
import { SecondaryDetailPanel } from "../../components/ui/SecondaryDetailPanel.jsx";
import "../reports/reports-workspace.css";
import { useMediaQuery } from "../../hooks/useMediaQuery.js";
import "./ask-workspace.css";
import { AskInlineAnswer } from "./AskInlineAnswer.jsx";
import { Manifest, Sources } from "./AskReportView.jsx";
import { askRequest as request, usePinnedReports } from "./pinned-reports.js";
import { PinReportSheet } from "./PinReportSheet.jsx";

const active = (status) => status === "queued" || status === "working";
const terminal = (status) => !active(status) && status !== "paused";

function RunIcon({ paused }) {
  return <svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor" width="20" height="20">
    {paused ? <path d="M6 4.7a1.3 1.3 0 0 1 2-1.1l12 7.3a1.3 1.3 0 0 1 0 2.2L8 20.4a1.3 1.3 0 0 1-2-1.1Z" />
      : <><rect x="5" y="4" width="5" height="16" rx="1.5" /><rect x="14" y="4" width="5" height="16" rx="1.5" /></>}
  </svg>;
}
/** Shared conversation surface for Reports and the application-wide panel. */
export function AskWorkspace({ locations = [], companyId: suppliedCompanyId, locationIds: suppliedLocationIds, period, context, currency, initialFilters, getNewContext, initialReport, onCompanyChange, onWorkingChange, onPausedChange, onReplyReady, variant = "workspace" }) {
  const companyId = suppliedCompanyId || locations[0]?.companyId || locations[0]?.company_id || "";
  const locationIds = suppliedLocationIds || locations.filter((location) => (location.companyId || location.company_id) === companyId).map((location) => location.id);
  const role = useAskCompanyRole(companyId);
  const scopeKey = JSON.stringify([role, companyId, locationIds, period, context, currency, initialFilters]);
  const [historyAttempt, setHistoryAttempt] = useState(0);
  const [history, setHistory] = useState(null), [conversation, setConversation] = useState(null), [messages, setMessages] = useState([]), [run, setRun] = useState(null), [draft, setDraft] = useState(""), [error, setError] = useState(""), [busy, setBusy] = useState(false), [reportOpen, setReportOpen] = useState(false), [historyOpen, setHistoryOpen] = useState(false);
  const panel = variant === "panel";
  const pendingSwitch = useRef(null);
  const [yardError, setYardError] = useState("");
  const [otherHistory, setOtherHistory] = useState([]);
  const pendingReply = useRef(null);
  const generation = useRef(0), current = useRef(null), reportHeading = useRef(null), reportTrigger = useRef(null);
  const [pinOpen, setPinOpen] = useState(false);
  const { pins, loading: pinsLoading, error: pinsError, refresh: refreshPins } = usePinnedReports(companyId);
  const [pinBusy, setPinBusy] = useState(false), [pinError, setPinError] = useState(null);
  const [historyOwner, setHistoryOwner] = useState(null);
  const [pinRevision, setPinRevision] = useState(0);
  const historyVersion = useRef(0);
  const [selectedReportId, setSelectedReportId] = useState(null);
  const [focusOptions, setFocusOptions] = useState(null);
  const compact = useMediaQuery("(max-width: 1100px)") || variant === "panel";
  const composerRef = useRef(null), messagesRef = useRef(null), nearBottom = useRef(true);
  useLayoutEffect(() => { if (!draft && composerRef.current) composerRef.current.style.height = "auto"; }, [draft]);
  useLayoutEffect(() => {
    const node = messagesRef.current;
    if (node && nearBottom.current) {
      const reply = node.lastElementChild;
      const tall = reply?.classList.contains("ask-message--assistant") && reply.offsetHeight > node.clientHeight;
      node.scrollTop = tall ? node.scrollTop + reply.getBoundingClientRect().top - node.getBoundingClientRect().top : node.scrollHeight;
    }
  }, [messages, run, error]);
  const loadHistory = useCallback(async () => {
    if (!companyId) return;
    const version = ++historyVersion.current;
    try {
      const payload = await request(`/conversations?companyId=${encodeURIComponent(companyId)}`);
      if (version !== historyVersion.current) return;
      setHistoryOwner(payload.ownerId);
      setHistory(payload.conversations || []);
    } catch (err) {
      if (version !== historyVersion.current) return;
      setHistory(list => list ?? undefined);
      throw err;
    }
  }, [companyId]);
  const loadConversation = useCallback(async (id) => {
    const sequence = generation.current;
    const payload = await request(`/conversations/${encodeURIComponent(id)}`);
    if (sequence !== generation.current || current.current !== id) return;
    if (payload.conversation?.companyId !== companyId) { current.current = null; throw new Error("This conversation is unavailable for the selected company."); }
    setConversation(payload.conversation); setMessages(payload.messages || []);
    const runs = payload.runs || [];
    // A paused request can block newer questions queued from another tab.
    setRun(runs.find(item => item.status === "paused") || runs.at(-1) || null);
    return payload.messages || [];
  }, [companyId]);
  useLayoutEffect(() => {
    setYardError(""); setFocusOptions(null); generation.current += 1; current.current = null; setHistoryOpen(false); setDraft(""); setConversation(null); setMessages([]); setRun(null); setError(""); setBusy(false); setReportOpen(false); setSelectedReportId(null); setPinOpen(false);
  }, [scopeKey]);
  useLayoutEffect(() => {
    setHistory(companyId ? null : []);
    setHistoryOwner(null);
  }, [scopeKey, historyAttempt]);
  useLayoutEffect(() => {
    function onPin({ detail }) {
      if (!panel && detail.companyId !== companyId) return;
      // Update both mounted surfaces without resetting the active draft or report.
      const update = list => list?.map(item => item.id === detail.id ? { ...item, pinnedAt: detail.pinnedAt } : item) ?? list;
      setHistory(update);
      setOtherHistory(update);
      historyVersion.current++;
      setPinRevision(value => value + 1);
    }
    window.addEventListener("ask-chat-pin", onPin);
    return () => window.removeEventListener("ask-chat-pin", onPin);
  }, [companyId, panel]);
  useLayoutEffect(() => {
    // Initial, post-send and post-pin reads share the same ordering guard.
    loadHistory().catch(() => {}); // The history section renders its own retry action.
    return () => { historyVersion.current++; };
  }, [scopeKey, historyAttempt, pinRevision, loadHistory]);
  // Keep conversations accessible across companies without a company picker.
  useLayoutEffect(() => {
    if (!panel || !historyOpen || !onCompanyChange) return;
    const others = [...new Set(locations.map(l => l.companyId))].filter(id => id && id !== companyId);
    let cancelled = false;
    setOtherHistory(others.length ? undefined : []);
    if (!others.length) return;
    Promise.all(others.map(async id => {
      const payload = await request(`/conversations?companyId=${encodeURIComponent(id)}`);
      return payload.conversations || [];
    })).then(groups => {
      if (!cancelled) setOtherHistory(groups.flat());
    }).catch(() => { if (!cancelled) setOtherHistory(null); });
    return () => { cancelled = true; };
  }, [panel, historyOpen, onCompanyChange, scopeKey]);
  const pendingLink = useRef(initialReport);
  useEffect(() => {
    const link = pendingLink.current;
    if (!link || !companyId) return;
    let stopped = false;
    if (link.companyId !== companyId) {
      setError("This report is unavailable for the selected company.");
      return;
    }
    current.current = link.chatId;
    const sequence = generation.current;
    setBusy(true);
    loadConversation(link.chatId).then(items => {
      if (stopped || sequence !== generation.current) return;
      if (!items?.some(item => item.id === link.messageId && item.result?.type === "report" && item.result.report)) {
        throw new Error("This report is unavailable.");
      }
      setSelectedReportId(link.messageId);
      setReportOpen(true);
    }).catch(err => {
      if (!stopped && sequence === generation.current) setError(err.message);
    }).finally(() => {
      if (stopped) return;
      pendingLink.current = null;
      if (sequence === generation.current) setBusy(false);
    });
    return () => { stopped = true; };
  }, [scopeKey, companyId, loadConversation]);
  useEffect(() => {
    if (!run?.id || !active(run.status) || busy) return;
    const sequence = generation.current;
    let stopped = false;
    const timer = setTimeout(async () => {
      try {
        const payload = await request(`/runs/${encodeURIComponent(run.id)}`);
        if (stopped || sequence !== generation.current) return;
        if (terminal(payload.run.status) && current.current === payload.run.conversationId) {
          // Keep the run active until its answer has actually been read.
          try { await loadConversation(payload.run.conversationId); }
          catch (err) { if (!stopped && sequence === generation.current) { setRun(payload.run); setError(err.message); } return; }
          await loadHistory();
        } else setRun(payload.run);
      } catch (err) { if (!stopped && sequence === generation.current) setError(err.message); }
    }, 1000);
    return () => { stopped = true; clearTimeout(timer); };
  }, [run, busy, loadConversation, loadHistory]);
  const selectConversation = async (id, target = companyId) => {
    if (onCompanyChange && target !== companyId) {
      pendingSwitch.current = { companyId: target, id };
      onCompanyChange(target);
      return;
    }
    setYardError("");
    setFocusOptions(null);
    nearBottom.current = true;

    if (compact) setTimeout(() => composerRef.current?.focus(), 0);
    generation.current += 1; current.current = id; setError(""); setMessages([]); setRun(null); setBusy(false); setReportOpen(false); setSelectedReportId(null); setHistoryOpen(false);
    const sequence = generation.current;
    try { await loadConversation(id); } catch (err) { if (sequence === generation.current) setError(err.message); }
  };
  const newConversation = () => { setYardError(""); setFocusOptions(null); nearBottom.current = true;  if (compact) setTimeout(() => composerRef.current?.focus(), 0); generation.current += 1; current.current = null; setConversation(null); setMessages([]); setRun(null); setError(""); setBusy(false); setReportOpen(false); setSelectedReportId(null); setHistoryOpen(false); setDraft(""); };
  const submitDraft = () => {
    if (locked || !companyId) return;
    const last = messages.at(-1);
    if (last?.result?.report && /^(?:please )?(?:(?:make|create|generate|open|show)(?: me)? )?(?:a |the |this )?(?:full )?report[.!?]?$/i.test(draft.trim())) {
      setDraft("");
      showReport({currentTarget:composerRef.current}, last);
      return;
    }
    const options = reportFocus(draft, guidance);
    if (options) setFocusOptions(options);
    else void send(draft);
  };
  const send = async (text, choiceId) => {
    if (!text.trim() || locked || !companyId) return;
    let requestedLocations = locationIds;
    if (panel && onCompanyChange && !choiceId) {
      const target = panelDestination(text, locations, companyId);
      if (target.error) {
        setYardError(target.error);
        setFocusOptions(null);
        composerRef.current?.focus();
        return;
      }
      if (target.companyId !== companyId) {
        pendingSwitch.current = { companyId: target.companyId, text };
        onCompanyChange(target.companyId);
        return;
      }
      if (target.locationIds.length) requestedLocations = target.locationIds;
    }
    const sequence = generation.current;
    setFocusOptions(null);
    nearBottom.current = true;
    setBusy(true); setError("");
    try {
      let id = current.current;
      if (!id) {
        const newContext = getNewContext?.() ?? context;
        const payload = await request("/conversations", { method: "POST", body: JSON.stringify({ companyId, locationIds: requestedLocations, ...(newContext ? { context: newContext } : {}), ...(period ? { period } : {}), ...(currency ? { currency } : {}), ...(initialFilters && Object.keys(initialFilters).length ? { initialFilters } : {}), timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC" }) });
        if (sequence !== generation.current) return;
        id = payload.conversation.id; current.current = id; setConversation(payload.conversation);
      }
      const payload = await request(`/conversations/${encodeURIComponent(id)}/messages`, { method: "POST", body: JSON.stringify({ text: text.trim(), clientMessageId: crypto.randomUUID(), ...(choiceId ? { choiceId } : {}) }) });
      if (sequence !== generation.current) return;
      pendingReply.current = payload.run.id;
      setDraft(""); setReportOpen(false); setSelectedReportId(null); setRun(payload.run);
      await loadConversation(id);
      if (sequence === generation.current) await loadHistory();
    } catch (err) { if (sequence === generation.current) setError(err.message); } finally { if (sequence === generation.current) setBusy(false); }
  };
  useEffect(() => {
    const next = pendingSwitch.current;
    if (!next || next.companyId !== companyId || busy || run || conversation) return;
    pendingSwitch.current = null;
    if (next.id) void selectConversation(next.id);
    else {
      setDraft(next.text);
      void send(next.text);
    }
  }, [companyId, busy, run, conversation]);
  const runAction = async action => {
    if (busy || !run?.id) return;
    // Invalidate a poll or conversation fetch already in flight before this click.
    const sequence = ++generation.current, conversationId = current.current;
    setBusy(true);
    setError("");
    try {
      const { run: updated } = await request(`/runs/${encodeURIComponent(run.id)}/${action}`, { method: "POST" });
      if (sequence !== generation.current) return;
      if (terminal(updated.status) && conversationId) await loadConversation(conversationId);
      else setRun(updated);
    } catch (err) {
      if (sequence !== generation.current) return;
      // Completion can win a pause, or another tab may have resumed first.
      if (err.status === 409 && conversationId) {
        try { await loadConversation(conversationId); }
        catch (failure) { if (sequence === generation.current) setError(failure.message); }
      } else setError(err.message);
    } finally {
      if (sequence === generation.current) setBusy(false);
    }
  };
  const latestReport = [...messages].reverse().find((message) => message.result?.report);
  const reportMessage = messages.find(message => message.id === selectedReportId && message.result?.report) || latestReport;
  const report = reportMessage?.result?.report || run?.result?.report;
  const reportRunId = reportMessage ? reportMessage.runId : run?.id;
  const matchingPin = pins.find(pin => pin.sourceRunId === reportRunId);
  const togglePin = async () => {
    if (pinBusy || pinsLoading || pinsError) return;
    if (!matchingPin) { setPinOpen(true); return; }
    const sequence = generation.current;
    setPinBusy(true); setPinError(null);
    try {
      await request(`/pins/${encodeURIComponent(matchingPin.id)}`, { method: "DELETE" });
      window.dispatchEvent(new Event("ask-pins-changed"));
    } catch (failure) { if (sequence === generation.current) setPinError({ runId: reportRunId, message: failure.message }); }
    finally { setPinBusy(false); }
  };
  const recordLookup = (reportMessage?.result || run?.result)?.type === "record_lookup";
  const latestRecords = latestReport?.result?.type === "record_lookup";
  const historical = Boolean(reportMessage && latestReport && reportMessage.id !== latestReport.id);
  const validatedPlan = latestReport?.result?.plan;
  const reportScope = latestReport?.result?.report?.scope;
  const effectiveLocationIds = latestRecords ? reportScope?.locations?.map(location => location.id) || [] : validatedPlan?.locationIds || reportScope?.locations?.map(location => location.id) || conversation?.locationIds || locationIds;
  const companyShops = locations.filter(location => (location.companyId || location.company_id) === companyId);
  const guidance = {
    role,
    allShops: companyShops.length > 0 && companyShops.every(shop => effectiveLocationIds.includes(shop.id)),
  };
  const effectivePeriod = latestRecords ? reportScope?.period : validatedPlan?.period || reportScope?.period || (conversation ? conversation.period : period);
  const effectiveFilters = latestRecords ? undefined : validatedPlan ? validatedPlan.filters : (conversation ? conversation.initialFilters : initialFilters);
  const effectiveCurrency = latestRecords ? undefined : validatedPlan ? validatedPlan.currency : reportScope?.currency || (conversation ? conversation.currency : currency);
  const paused = run?.status === "paused";
  const running = active(run?.status);
  const control = paused ? "Resume" : running ? "Pause" : null;
  const locked = busy || Boolean(control);
  useLayoutEffect(() => {
    onPausedChange?.(paused);
  }, [paused, onPausedChange]);
  const working = busy || pinBusy || (running && !error);
  useLayoutEffect(() => {
    onWorkingChange?.(working);
    return () => onWorkingChange?.(false);
  }, [working, onWorkingChange]);
  // Only a new reply for the active conversation can be unread. Loading
  // a completed thread from History or a report link must stay silent.
  useLayoutEffect(() => {
    if (!run || !terminal(run.status)) {
      pendingReply.current = run?.id ?? null;
      return;
    }
    if (pendingReply.current !== run.id || run.conversationId !== conversation?.id) return;
    const reply = messages.findLast(item => item.runId === run.id && item.role === "assistant");
    if (!reply || run.status !== "complete") return;
    pendingReply.current = null;
    const question = messages[messages.indexOf(reply)-1]?.text || "";
    const explicit = requestsReport(question);
    if (reply.result?.report && explicit) {
      setSelectedReportId(reply.id);
      setReportOpen(true);
      reportTrigger.current = composerRef.current;
      requestAnimationFrame(() => reportHeading.current?.focus({preventScroll:true}));
    }
    if (onReplyReady) {
      onReplyReady(reply.result?.type === "report" && reply.result.report ? "Report ready" : "Answer ready");
    }
  }, [variant, run, messages, conversation, onReplyReady]);
  const showReport = (event, message) => {
    reportTrigger.current = event.currentTarget;
    setSelectedReportId(message.id);

    setReportOpen(true);
    requestAnimationFrame(() => reportHeading.current?.focus({ preventScroll: true }));
  };
  const reportAction = message => {
    if (!message.result?.report) return null;
    if (panel && message.result.type === "report" && conversation?.id) {
      const query = new URLSearchParams({ askCompany: companyId, askChat: conversation.id, askReport: message.id });
      const scope = message.result.report.scope;
      const places = scope?.locations?.map(location => location.name).filter(Boolean) || [];
      const yard = places.length > 1 ? `${places.length} yards` : places[0] || scope?.companyName;
      const { from, to } = scope?.period || {};
      const summary = [yard, from && to && from !== to ? `${from} – ${to}` : from].filter(Boolean).join(" · ");
      return <div className="ask-report-result">
        {summary && <small>{summary}</small>}
        <a className="ask-report-link" href={`/?${query}`} onClick={event => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
        event.preventDefault();
        showReport(event, message);
      }}>Open report <ArrowUpRight aria-hidden="true" /></a>
      </div>;
    }
    return <Button onClick={event => showReport(event, message)}>{message.result.type === "record_lookup" ? "View results" : "View report"}</Button>;
  };
  const threads = panel && otherHistory?.length ? [...(history || []), ...otherHistory] : history;
  const yardNames = effectiveLocationIds.map(id => locations.find(l => l.id === id)?.name).filter(Boolean);
  const yardLabel = !yardNames.length ? "Company-wide" : yardNames.length === 1 ? yardNames[0] : `${yardNames.length} yards`;
  const companyName = companyShops[0]?.companyName;
  const scopeLabel = [yardLabel, companyName].filter(Boolean).join(" · ");
  const historyContent = <ConversationHistory key={JSON.stringify([companyId, historyOwner])}
    ownerId={historyOwner} panel={panel} threads={history && threads} activeId={conversation?.id}
    companyName={item => panel && item.companyId !== companyId && locations.find(l => l.companyId === item.companyId)?.companyName}
    onSelect={selectConversation} onNew={newConversation}>
    {history === null && <p role="status">Loading conversations…</p>}
    {history === undefined && <div><p role="alert">Could not load conversations.</p><Button onClick={() => setHistoryAttempt(n => n + 1)}>Try again</Button></div>}
    {history && !threads.length && otherHistory && <p>No conversations yet.</p>}
    {otherHistory === undefined && <p role="status">Loading other conversations…</p>}
    {otherHistory === null && <p role="status">Some conversations could not be loaded.</p>}
  </ConversationHistory>;
  return <div className={`ask-workspace ask-workspace--${variant}${reportOpen ? " is-report-open" : ""}`}>
    {pinOpen && report ? <PinReportSheet key={reportRunId} open onClose={() => setPinOpen(false)} runId={reportRunId} report={report} hasComparison={Boolean((reportMessage?.result || run?.result)?.plan?.comparisonPeriod)} onSaved={() => { setPinOpen(false); refreshPins(); window.dispatchEvent(new Event("ask-pins-changed")); }} /> : null}
    {!compact ? <aside className="ask-history-rail">{historyContent}</aside> : null}
    {compact && historyOpen ? <SecondaryDetailPanel open onOpenChange={setHistoryOpen} onClose={() => setHistoryOpen(false)} title="Conversation history" eyebrow="Ask" placement={variant === "panel" ? "bottom" : "side"} size="compact" closeLabel="Close history">{historyContent}</SecondaryDetailPanel> : null}
    <section className="ask-conversation" aria-label="Ask conversation">
      <header className="ask-conversation-header">{panel ? (
        <div className="ask-panel-title">
          <h2 title={conversation?.title || "Ask"}>{conversation?.title || "Ask"}</h2>
          <span className="ask-context" title={yardNames.join(", ")}>{scopeLabel}</span>
        </div>
      ) : <h2>Ask</h2>}{compact ? <div><Button onClick={() => setHistoryOpen(true)} aria-expanded={historyOpen} aria-label="History" title="History">{panel ? <ClockRewind aria-hidden="true" /> : "History"}</Button><Button onClick={newConversation} aria-label="New conversation" title="New conversation">{panel ? <Edit05 aria-hidden="true" /> : "New"}</Button></div> : null}</header>
      {!panel && <div className="ask-context" aria-label="Conversation scope"><span>{locations.find(location => (location.companyId || location.company_id) === companyId)?.companyName || "Company"}</span><span>{effectiveLocationIds.length ? effectiveLocationIds.map(id => locations.find(location => location.id === id)?.name || reportScope?.locations?.find(location => location.id === id)?.name || id).join(", ") : latestRecords ? "Company-wide" : "All authorized locations"}</span>{effectivePeriod ? <span>{effectivePeriod.from} – {effectivePeriod.to}</span> : null}{effectiveCurrency ? <span>{effectiveCurrency}</span> : null}{effectiveFilters?.partId ? <span>Part selected</span> : null}{effectiveFilters?.supplierId ? <span>Supplier selected</span> : null}</div>}
      <div className="ask-messages" ref={messagesRef} onScroll={(event) => { const node = event.currentTarget; nearBottom.current = node.scrollHeight - node.scrollTop - node.clientHeight < 80; }} aria-live="polite">{!messages.length && !locked && !error && !focusOptions ? (
        panel ? <AskPanelIntro onChoose={text => {
          setDraft(text);
          setYardError("");
          composerRef.current?.focus();
        }} /> : <h3 className="ask-intro">What would you like to know?</h3>
      ) : null}{messages.map((message,index) => <article className={`ask-message ask-message--${message.role}`} key={message.id}><span>{message.role === "user" ? "You" : "Ask"}</span><AskInlineAnswer message={message} question={messages[index-1]?.text} />{message.result?.notices?.map((notice, i) => <p className="ask-notice" key={i}>{notice}</p>)}<Sources sources={message.result?.sources} runId={message.runId} />{message.result?.choices?.map((choice) => <Button key={choice.id} disabled={locked} onClick={() => send(choice.label, choice.id)}>{choice.label}</Button>)}{reportAction(message)}</article>)}
      {control && !error && <p className="ask-run-status" role="status">
        {running && <span className="ask-activity" aria-hidden="true" />}
        {paused ? "Paused" : run.status === "queued" ? "Queued…" : "Working…"}
      </p>}
      {run?.status === "failed" || run?.status === "cancelled" ? <p role="status">{run.error?.message || (run.status === "cancelled" ? "Cancelled." : "Could not complete this request.")} <Button disabled={busy} onClick={() => runAction("retry")}>Retry</Button></p> : null}
      {error ? <p className="ask-error" role="alert">{error} <Button onClick={() => { setError(""); if (current.current) loadConversation(current.current).catch(err => setError(err.message)); else loadHistory().catch(err => setError(err.message)); }}>Try again</Button></p> : null}</div>
      {focusOptions && <section key={focusOptions.question} className="ask-focus" aria-label="Report focus">
        <p role="status">{focusOptions.question}</p>
        {focusOptions.options.map(([label, detail]) => <Button key={label} onClick={() => {
          const next = reportFocus(detail, guidance);
          if (next && focusOptions.categories) setFocusOptions(next);
          else void send(`${draft.trim()} — show ${detail}`);
        }}>{label}</Button>)}
        <Button onClick={() => void send(draft)}>Use my question</Button>
      </section>}
      {yardError && <p className="ask-yard-question" role="status">{yardError}</p>}
      <form className="ask-composer" onSubmit={(event) => { event.preventDefault(); submitDraft(); }}><label htmlFor={`ask-question-${variant}`}>Your question</label><div><textarea ref={composerRef} id={`ask-question-${variant}`} value={draft} onChange={(event) => { setYardError(""); setFocusOptions(null); setDraft(event.target.value); event.currentTarget.style.height = "auto"; event.currentTarget.style.height = `${Math.min(event.currentTarget.scrollHeight, 160)}px`; }} onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); submitDraft(); } }} placeholder="Ask a question…" rows={1} />
        <Button type={control ? "button" : "submit"} variant="primary"
          aria-label={control || "Ask"} title={control || "Send"}
          disabled={control ? busy : !draft.trim() || locked || !companyId}
          onClick={control ? () => runAction(paused ? "resume" : "pause") : undefined}>
          {control ? <RunIcon paused={paused} /> : <ArrowUp aria-hidden="true" />}
        </Button>
      </div>{!companyId ? <p>Select a company to use Ask.</p> : null}</form>
    </section>
    {report && reportOpen ? <div className="ask-report-pane" key={`pane:${reportRunId}`}><IconButton icon={ArrowLeft} label="Back to conversation" onClick={() => { setReportOpen(false);  requestAnimationFrame(() => reportTrigger.current?.focus({ preventScroll: true })); }} className="ask-back" />{pinsError && !recordLookup && (reportMessage?.result || run?.result)?.plan ? <p className="ask-error" role="alert">Pinned reports unavailable: {pinsError} <Button onClick={refreshPins}>Retry pinned reports</Button></p> : null}{pinError?.runId === reportRunId ? <p className="ask-error" role="alert">{pinError.message}</p> : null}<Manifest key={reportMessage?.id || reportRunId} report={report} runId={reportRunId} onFollowup={(text, choiceId) => void send(text, choiceId)} busy={locked} historical={historical} headingRef={reportHeading} recordLookup={recordLookup} canShare={Boolean(!recordLookup && (reportMessage?.result || run?.result)?.plan)} pinned={Boolean(matchingPin)} pinBusy={pinBusy || pinsLoading || Boolean(pinsError)} onPin={!recordLookup && (reportMessage?.result || run?.result)?.plan ? togglePin : undefined} /></div> : null}
  </div>;
}
