import { useState } from "react";
import { Button } from "../../components/ui/Button.jsx";
import { SecondaryDetailPanel } from "../../components/ui/SecondaryDetailPanel.jsx";
import { Dropdown } from "../../components/forms/Dropdown.jsx";
import { DatePicker } from "../../components/forms/DatePicker.jsx";
import { askRequest } from "./pinned-reports.js";

const presets = [["this_week", "This week"], ["last_week", "Last week"], ["this_month", "This month"], ["last_month", "Last month"], ["last_30_days", "Last 30 days"]];
export function PinReportSheet({ open, onClose, runId, report, pin, onSaved, hasComparison }) {
  const initialPeriod = pin?.datePolicy?.period || pin?.period || report?.scope?.period || {};
  const [name, setName] = useState(pin?.name || report?.title || "Report");
  const [kind, setKind] = useState(pin?.datePolicy?.kind || "fixed");
  const [preset, setPreset] = useState(pin?.datePolicy?.preset || "this_month");
  const [period, setPeriod] = useState({ from: initialPeriod.from || "", to: initialPeriod.to || "" });
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const comparison = hasComparison || pin?.hasComparison || Boolean(report?.scope?.comparisonPeriod);
  const submit = async event => {
    event.preventDefault(); if (busy) return;
    setBusy(true); setError("");
    try {
      const datePolicy = kind === "fixed" ? { kind, period } : { kind, preset };
      const payload = await askRequest(pin ? `/pins/${encodeURIComponent(pin.id)}` : "/pins", { method: pin ? "PATCH" : "POST", body: JSON.stringify({ name: name.trim(), datePolicy, ...(!pin ? { runId } : {}) }) });
      onSaved(payload.pin);
    } catch (failure) { setError(failure.message); } finally { setBusy(false); }
  };
  return <SecondaryDetailPanel open={open} onOpenChange={value => { if (!value && !busy) onClose(); }} onClose={onClose} closeDisabled={busy} dismissable={!busy} title={pin ? "Edit pinned report" : "Pin report"} eyebrow="Your reports" size="compact">
    <form className="pin-report-form" onSubmit={submit}>
      <label>Name<input autoFocus required maxLength={100} value={name} onChange={event => setName(event.target.value)} /></label>
      <fieldset><legend>Dates</legend><label><input type="radio" name="pin-date-kind" checked={kind === "fixed"} onChange={() => setKind("fixed")} />Fixed dates</label><label><input type="radio" name="pin-date-kind" checked={kind === "rolling"} disabled={comparison} onChange={() => setKind("rolling")} />Rolling dates</label></fieldset>
      {comparison ? <p>Comparisons keep fixed dates so both periods remain the same.</p> : null}
      {kind === "fixed" ? <div className="reports-date-fields"><label>From<DatePicker aria-label="Pinned report from" disabled={comparison} value={period.from} onChange={event => setPeriod({ ...period, from: event.target.value })} /></label><label>To<DatePicker aria-label="Pinned report to" disabled={comparison} value={period.to} onChange={event => setPeriod({ ...period, to: event.target.value })} /></label></div> : <label>Period<Dropdown aria-label="Rolling period" value={preset} onChange={event => setPreset(event.target.value)}>{presets.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</Dropdown></label>}
      <p>Fresh data each time you open it. {kind === "rolling" ? "Dates move with this period." : "Dates stay as selected."}</p>
      {error ? <p role="alert">{error}</p> : null}
      <div className="ask-export"><Button type="button" disabled={busy} onClick={onClose}>Cancel</Button><Button type="submit" variant="primary" disabled={busy || !name.trim() || (kind === "fixed" && (!period.from || !period.to || period.from > period.to))}>{busy ? "Saving…" : pin ? "Save changes" : "Pin report"}</Button></div>
    </form>
  </SecondaryDetailPanel>;
}
