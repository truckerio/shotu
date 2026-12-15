import { useEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/Button.jsx";
import { ReportPinButton, ReportMoreMenu } from "./ReportToolbar.jsx";
import { Manifest } from "./AskReportView.jsx";
import { PinReportSheet } from "./PinReportSheet.jsx";
import { askRequest } from "./pinned-reports.js";
import "./ask-workspace.css";

export function PinnedReportWorkspace({ pin, onChanged, onUnpinned }) {
  const [revision, setRevision] = useState(0), [state, setState] = useState({ pinId: pin.id, loading: true });
  const [editing, setEditing] = useState(false), [mutationBusy, setMutationBusy] = useState(false), [mutationError, setMutationError] = useState("");
  const generation = useRef(0), activeController = useRef(null);
  useEffect(() => {
    const sequence = ++generation.current, controller = new AbortController();
    activeController.current = controller;
    let timer;
    setState({ pinId: pin.id, loading: true });
    const accept = run => {
      if (sequence !== generation.current || controller.signal.aborted) return;
      setState({ pinId: pin.id, run, loading: run.status === "queued" || run.status === "working" });
      if (run.status === "queued" || run.status === "working") timer = setTimeout(async () => {
        try { const payload = await askRequest(`/runs/${encodeURIComponent(run.id)}`, { signal: controller.signal }); accept(payload.run); }
        catch (error) { if (!controller.signal.aborted) setState({ pinId: pin.id, error: error.message }); }
      }, 1000);
    };
    Promise.resolve().then(() => { if (controller.signal.aborted) return null; return askRequest(`/pins/${encodeURIComponent(pin.id)}/runs`, { method: "POST", signal: controller.signal, body: JSON.stringify({ clientMessageId: crypto.randomUUID() }) }); }).then(payload => { if (payload) accept(payload.run); }).catch(error => {
      if (!controller.signal.aborted) setState({ pinId: pin.id, error: error.message });
    });
    return () => { generation.current += 1; controller.abort(); clearTimeout(timer); };
  }, [pin.id, pin.updatedAt, revision]);
  const current = state.pinId === pin.id ? state : { loading: true };
  const run = current.run, report = run?.status === "complete" ? run.result?.report : null;
  const refresh = () => setRevision(value => value + 1);
  const cancel = async () => {
    const sequence = ++generation.current;
    activeController.current?.abort();
    setMutationBusy(true); setMutationError("");
    try {
      const payload = await askRequest(`/runs/${encodeURIComponent(run.id)}/cancel`, { method: "POST" });
      if (sequence === generation.current) setState({ pinId: pin.id, run: payload.run, loading: false });
    } catch (error) { if (sequence === generation.current) setState({ pinId: pin.id, error: error.message }); }
    finally { if (sequence === generation.current) setMutationBusy(false); }
  };
  const unpin = async () => {
    if (mutationBusy) return;
    setMutationBusy(true); setMutationError("");
    try { await askRequest(`/pins/${encodeURIComponent(pin.id)}`, { method: "DELETE" }); onUnpinned(); }
    catch (error) { setMutationError(error.message); } finally { setMutationBusy(false); }
  };
  const actions = <><ReportPinButton pinned disabled={mutationBusy} onClick={unpin} /><ReportMoreMenu disabled={mutationBusy} onEdit={() => setEditing(true)} /></>;
  return <div className="pinned-report-workspace">
    {editing ? <PinReportSheet key={pin.updatedAt} open pin={pin} onClose={() => setEditing(false)} onSaved={nextPin => { setEditing(false); setState({ pinId: pin.id, loading: true }); onChanged(nextPin); }} /> : null}
    {!report ? <header className="pinned-report-heading"><h2>{pin.name}</h2><div className="ask-export">{actions}</div></header> : null}
    {current.loading ? <p role="status">Loading fresh report… {run?.id ? <Button disabled={mutationBusy} onClick={cancel}>Cancel</Button> : null}</p> : null}
    {current.error || (!current.loading && run && !report) ? <p role="alert">{current.error || run?.error?.message || run?.result?.text || "This report is unavailable. Open it again to retry."} <Button onClick={refresh}>Try again</Button></p> : null}
    {mutationError ? <p role="alert">{mutationError}</p> : null}
    {report ? <Manifest report={{ ...report, title: pin.name }} runId={run.id} busy={false} canShare pinned onPin={unpin} pinBusy={mutationBusy} onEdit={() => setEditing(true)} /> : null}
  </div>;
}
