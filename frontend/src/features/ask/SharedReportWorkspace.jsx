import { useEffect, useState } from "react";
import { Button } from "../../components/ui/Button.jsx";
import { SecondaryDetailPanel } from "../../components/ui/SecondaryDetailPanel.jsx";
import { Manifest } from "./AskReportView.jsx";
import { notifySharedReportChange, sharedJson, sharedReportPath, sharedReportsPath } from "./SharedReportAccess.jsx";
import { askRequest } from "./pinned-reports.js";
import "./ask-workspace.css";

export function useSharedReports(companyId) {
  const [state, setState] = useState(null);
  const [revision, setRevision] = useState(0);
  const reload = () => setRevision(value => value + 1);
  useEffect(() => {
    window.addEventListener("ask-shared-reports-changed", reload);
    return () => window.removeEventListener("ask-shared-reports-changed", reload);
  }, []);
  useEffect(() => {
    if (!companyId) return;
    const controller = new AbortController();
    askRequest(`${sharedReportsPath}?companyId=${encodeURIComponent(companyId)}`, { signal: controller.signal })
      .then(payload => { if (!controller.signal.aborted) setState({ companyId, reports: payload.reports || [] }); })
      .catch(failure => { if (!controller.signal.aborted) setState({ companyId, reports: [], error: failure.message }); });
    return () => controller.abort();
  }, [companyId, revision]);
  return state?.companyId === companyId ? { ...state, reload } : { reports: [], reload };
}

export function SharedReportWorkspace({ id, onClose }) {
  const [current, setCurrent] = useState(null);
  const [load, setLoad] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [question, setQuestion] = useState("");
  const [preview, setPreview] = useState(null);
  const [history, setHistory] = useState(null);
  const [notice, setNotice] = useState("");
  const path = sharedReportPath(id);
  const role = current?.shared.role;
  const editable = role === "owner" || role === "edit";

  useEffect(() => {
    const controller = new AbortController();
    askRequest(path, { signal: controller.signal }).then(payload => {
      if (!controller.signal.aborted) setCurrent(payload);
    }).catch(failure => {
      if (!controller.signal.aborted) setError(failure.message);
    });
    return () => controller.abort();
  }, [path, load]);

  function reload() {
    setCurrent(null);
    setError("");
    setPreview(null);
    setHistory(null);
    setLoad(value => value + 1);
  }

  async function act(action) {
    if (busy || !current) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await action(current.shared.version);
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }

  async function propose(event) {
    event.preventDefault();
    const prompt = question.trim();
    if (!prompt) return;
    setPreview(null);
    await act(async version => {
      const next = await askRequest(`${path}/preview`, sharedJson({ question: prompt, version }));
      if (next.previewId) setPreview(next);
      else setNotice(next.message || "Try describing a change to this report.");
    });
  }

  function save(endpoint, body) {
    void act(async version => {
      const applied = await askRequest(`${path}/${endpoint}`, sharedJson({ ...body, version }));
      if (applied.report) {
        setCurrent(applied);
        setPreview(null);
        setHistory(null);
      } else {
        reload();
      }
      setQuestion("");
      setNotice(endpoint === "restore" ? "Version restored." : "Changes applied.");
      notifySharedReportChange();
    });
  }

  if (!current) return <div className="shared-report-workspace">
    {notice && <p role="status">{notice}</p>}
    {error ? <p role="alert">{error}</p> : <p role={notice ? undefined : "status"}>{notice ? "Loading the updated report…" : "Opening shared report…"}</p>}
    {error && <div className="shared-report-buttons">
      <Button onClick={reload}>Reload report</Button>
      <Button onClick={onClose}>Back to reports</Button>
    </div>}
  </div>;

  const { shared, report } = current;
  return <div className="shared-report-workspace">
    <Manifest key={`${shared.id}:${shared.version}`} report={{ ...report, title: shared.name }} shared={shared}
      exportUrl={format => `/api/ask${path}/export?${new URLSearchParams({ format, version: shared.version })}`} />
    <div className="shared-report-controls">
      <div className="shared-report-buttons">
        <span>{role === "owner" ? "Owner" : editable ? "Can edit" : "Can view"}</span>
        <Button disabled={busy} onClick={() => void act(async () => {
          const payload = await askRequest(`${path}/history`);
          setHistory(payload.versions || []);
        })}>Version history</Button>
      </div>
      {editable && <form onSubmit={propose} className="shared-report-form">
        <label>Ask to edit this report<textarea rows={2} maxLength={2000} value={question} onChange={event => setQuestion(event.target.value)} placeholder="Show this by yard and week" /></label>
        <Button type="submit" variant="primary" disabled={busy || !question.trim()}>Preview changes</Button>
      </form>}
      {error && <p role="alert">{error} <Button onClick={reload} disabled={busy}>Reload report</Button></p>}
      {notice && <p role="status">{notice}</p>}
    </div>
    {preview && <SecondaryDetailPanel open title="Preview changes" eyebrow="Ask" onOpenChange={open => { if (!open && !busy) setPreview(null); }} closeDisabled={busy}
      footer={<div className="shared-report-buttons">
        <Button disabled={busy} onClick={() => setPreview(null)}>Cancel</Button>
        <Button disabled={busy} variant="primary" onClick={() => save("apply", { previewId: preview.previewId })}>Apply changes</Button>
      </div>}>
      {error && <p role="alert">{error} <Button onClick={reload} disabled={busy}>Reload report</Button></p>}
      <Manifest report={preview.report} />
    </SecondaryDetailPanel>}
    {history && <SecondaryDetailPanel open title="Version history" eyebrow="Reports" size="compact" onOpenChange={open => { if (!open && !busy) setHistory(null); }} closeDisabled={busy}>
      {error && <p role="alert">{error} <Button onClick={reload} disabled={busy}>Reload report</Button></p>}
      <ol className="shared-report-history">{history.map(revision => <li key={revision.version}>
        <span>Version {revision.version} · {revision.actor || "Team member"}{revision.createdAt && ` · ${new Date(revision.createdAt).toLocaleString()}`}</span>
        {revision.version === shared.version ? <span>Current</span> : editable && <Button disabled={busy} onClick={() => save("restore", { revision: revision.version })}>Restore</Button>}
      </li>)}</ol>
    </SecondaryDetailPanel>}
  </div>;
}
