import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Button } from "../../components/ui/Button.jsx";
import { DatePicker } from "../../components/forms/DatePicker.jsx";
import { Dropdown } from "../../components/forms/Dropdown.jsx";
import { currentRouteParams } from "../../app/routes/route-state.js";
import { api } from "../../lib/api.js";
import { maintenanceTriggerLabel } from "../inspections/inspection-maintenance-model.js";
import { confirmedServicePlanMileage, emptyPlanDraft, servicePlanPolicy, servicePlanVehiclePath, SERVICE_PLAN_LABELS } from "./service-plans-model.js";
import "./vehicle-service-plans.css";

const ACTIONS = {
  link:"Link to this job",
  defer:"Keep for later",
  resolve:"Resolve",
  cancel:"Cancel plan",
  reopen:"Reopen plan",
};

function useServicePlans(endpoint, active) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const request = useRef();
  const reload = useCallback(async () => {
    if (!endpoint) return false;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    try {
      const next = await api(endpoint, { signal:controller.signal });
      if (controller.signal.aborted) return false;
      setData(next);
      setError(null);
      return true;
    } catch (failure) {
      if (controller.signal.aborted) return false;
      if (failure.status === 403 || failure.status === 404) setData(null);
      setError(failure);
      return false;
    }
  }, [endpoint]);
  useEffect(() => {
    if (active) void reload();
    return () => request.current?.abort();
  }, [reload, active]);
  return { data, error, reload };
}

function LoadFeedback({ data, error, reload }) {
  if (error?.status === 403 || error?.status === 404) return <p role="status">Service plans are unavailable for this vehicle.</p>;
  if (error) return <div role="alert" className="vehicle-service-feedback">
    <p>{error.message || "Service plans couldn’t load."}</p>
    <Button type="button" variant="outline" onClick={reload}>Retry</Button>
  </div>;
  if (!data) return <p role="status">Loading service plans…</p>;
  return null;
}

function PresetField({ endpoint, draft, setDraft }) {
  const [expanded, setExpanded] = useState(false);
  const { data, error, reload } = useServicePlans(`${endpoint}/presets`, expanded);
  return <details onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary>Use a saved preset</summary>
    {expanded ? <>
      <LoadFeedback data={data} error={error} reload={reload} />
      {data?.items.length ? <label>Service preset<Dropdown value={draft.presetVersionId} onChange={event => setDraft({ ...draft, presetVersionId:event.target.value })}>
        <option value="">Choose a preset</option>
        {data.items.map(preset => <option key={preset.id} value={preset.id}>{preset.label}{preset.variant ? ` · ${preset.variant}` : ""} · v{preset.versionNumber}</option>)}
      </Dropdown></label> : data ? <p>No matching published presets.</p> : null}
    </> : null}
  </details>;
}

function TriggerFields({ draft, setDraft, unitType, mileage }) {
  const mileageAvailable = ["Truck", "truck"].includes(unitType);
  const confirmedMileage = confirmedServicePlanMileage(mileage);
  const isMileageTrigger = draft.trigger === "mileage" || draft.trigger === "additional";
  return <>
    <label>Due<Dropdown value={draft.trigger} onChange={event => {
      const trigger = event.target.value;
      setDraft({ ...draft, trigger, baseline:trigger === "additional" ? confirmedMileage : null });
    }}>
      <option value="next_visit">Next shop visit</option>
      <option value="date">By date</option>
      {mileageAvailable ? <option value="mileage">At mileage</option> : null}
      {mileageAvailable && (confirmedMileage || draft.trigger === "additional") ? <option value="additional" disabled={!confirmedMileage}>After additional miles</option> : null}
    </Dropdown></label>
    {draft.trigger === "date" ? <label>Due date<DatePicker aria-label="Due date" required value={draft.date} onChange={event => setDraft({ ...draft, date:event.target.value })} /></label> : null}
    {isMileageTrigger ? <label>{draft.trigger === "additional" ? "Additional miles" : "Odometer miles"}
      <input required type="number" inputMode="decimal" min={draft.trigger === "additional" ? "0.1" : "0"} max="99999999.9" step="0.1" value={draft.miles} onChange={event => setDraft({ ...draft, miles:event.target.value })} />
    </label> : null}
    {draft.trigger === "additional" && draft.baseline ? <>
      <p>Starting reading {draft.baseline.miles.toLocaleString()} mi on {new Date(draft.baseline.observedAt).toLocaleDateString()}</p>
      {!confirmedMileage ? <p>A fresh verified reading is required.</p> : confirmedMileage.version !== draft.baseline.version
        ? <Button type="button" variant="outline" onClick={() => setDraft({ ...draft, baseline:confirmedMileage })}>Use current reading</Button> : null}
    </> : null}
  </>;
}

function workorderHref(id) {
  return `?${new URLSearchParams({ workorder:id, section:"concern" })}`;
}

function PlanItem({ item, onAction, busy, showOrigin = false, selected = false }) {
  const row = useRef(null);
  useEffect(() => {
    if (!selected) return;
    const node = row.current;
    const history = node.closest(".vehicle-service-history");
    if (history) history.open = true;
    node.focus({ preventScroll:true });
    node.scrollIntoView({ block:"center" });
  }, [selected]);
  const status = SERVICE_PLAN_LABELS[item.dueState];
  return <li ref={row} className="vehicle-service-plan" aria-current={selected || undefined} tabIndex={selected ? -1 : undefined}>
    <strong>{item.description}</strong>
    <p>{status} · {maintenanceTriggerLabel(item.policy)}</p>
    {item.preset && item.preset.label !== item.description
      ? <p>{item.preset.label} · v{item.preset.versionNumber}</p> : null}
    {showOrigin && item.source ? <p>Planned on <a href={workorderHref(item.source.id)}>{item.source.serial}</a></p> : null}
    {item.linkedWorkorder ? <p>Linked to <a href={workorderHref(item.linkedWorkorder.id)}>{item.linkedWorkorder.serial}</a></p> : null}
    {onAction && item.actions.length ? <div className="vehicle-service-actions">
      {item.actions.includes("link") ? <Button type="button" variant="outline" disabled={busy} onClick={() => onAction("link", item)}>{ACTIONS.link}</Button> : null}
      {item.actions.some(action => action !== "link") ? <details>
        <summary>Options</summary>
        {item.actions.filter(action => action !== "link").map(action => <Button key={action} type="button" variant="ghost" disabled={busy} onClick={() => onAction(action, item)}>{workorderActionLabel(action, item)}</Button>)}
      </details> : null}
    </div> : null}
  </li>;
}

function workorderActionLabel(action, item) {
  if (action === "resolve" && item?.status === "open") return "Resolve without linking";
  return ACTIONS[action];
}

function WorkorderPlans({ endpoint, unitName, active, selectedId }) {
  const labelId = useId();
  const { data, error, reload } = useServicePlans(endpoint, active);
  const [editor, setEditor] = useState(null);
  const [draft, setDraft] = useState(emptyPlanDraft);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [saveError, setSaveError] = useState(null);
  const submission = useRef(null);
  const retry = useRef(null);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  function start(action, item) {
    setDraft(emptyPlanDraft());
    setEditor({ action, planId:item?.id, expectedVersion:item?.version, expectedScope:data.vehicleContext });
    setSaveError(null);
    setNotice("");
    retry.current = null;
  }

  function stop() {
    setEditor(null);
    setSaveError(null);
    retry.current = null;
  }

  async function send(path, body, message) {
    if (submission.current) return;
    const fingerprint = JSON.stringify({ path, body });
    if (retry.current?.fingerprint !== fingerprint) {
      retry.current = { fingerprint, key:globalThis.crypto.randomUUID() };
    }
    const command = { ...body, idempotencyKey:retry.current.key };
    const pending = api(path, { method:"POST", body:JSON.stringify(command) });
    submission.current = pending;
    setBusy(true);
    setSaveError(null);
    setNotice("");
    try {
      await pending;
      if (!mounted.current) return;
      stop();
      setNotice(message);
      await reload();
    } catch (failure) {
      if (mounted.current) setSaveError(failure);
    } finally {
      submission.current = null;
      if (mounted.current) setBusy(false);
    }
  }

  function beginAction(action, item) {
    if (editor || submission.current) return;
    start(action, item);
  }

  const create = editor?.action === "create";
  const defer = editor?.action === "defer";
  const link = editor?.action === "link";
  const item = data?.items.find(plan => plan.id === editor?.planId);
  const mileageChanged = draft.trigger === "additional" && confirmedServicePlanMileage(data?.mileage)?.version !== draft.baseline?.version;
  const policy = mileageChanged ? null : servicePlanPolicy(draft);
  const stale = Boolean(item && item.version !== editor?.expectedVersion);
  const creationReady = policy && (draft.description.trim() || draft.presetVersionId);
  const scopeChanged = editor && ["assetId", "customerId", "locationId"].some(field => editor.expectedScope[field] !== data?.vehicleContext?.[field]);
  const changeReady = !scopeChanged && (create ? data?.canCreate && creationReady : item?.actions.includes(editor?.action) && !stale
    && (link || draft.reason.trim().length >= 2) && (!defer || policy));

  function save(event) {
    event.preventDefault();
    if (!changeReady || busy) return;
    if (create) {
      return send(endpoint, { description:draft.description, policy, presetVersionId:draft.presetVersionId || null, expectedScope:editor.expectedScope }, "Plan saved.");
    }
    const path = `${endpoint}/${editor.planId}/${editor.action}`;
    const body = { expectedVersion:editor.expectedVersion, expectedScope:editor.expectedScope };
    if (!link) body.reason = draft.reason;
    if (defer) body.policy = policy;
    return send(path, body, link ? "Plan linked. Add any parts or labor in the existing rows." : "Plan updated.");
  }

  const displayUnitName = data?.unitName || unitName;
  const upcoming = data?.items.filter(item => !["resolved", "cancelled"].includes(item.status)) || [];
  const history = data?.items.filter(item => ["resolved", "cancelled"].includes(item.status)) || [];
  return <section className="vehicle-service-plans" aria-labelledby={labelId}>
    <div className="vehicle-service-heading">
      <h3 id={labelId}>Upcoming work</h3>
      {data?.canCreate && !editor ? <Button type="button" variant="outline" disabled={busy} onClick={() => start("create")}>Plan service</Button> : null}
    </div>
    <LoadFeedback data={data} error={error} reload={reload} />
    {editor ? <form className="vehicle-service-form" onSubmit={save}>
      <h4>{create ? "Plan service" : workorderActionLabel(editor.action, item)}</h4>
      {create && displayUnitName ? <p>For {displayUnitName}{data?.customerName ? ` · ${data.customerName}` : ""}</p> : null}
      {!create && item ? <p>{item.description}</p> : null}
      <fieldset disabled={busy}>
        {create ? <>
          <label>Work to do<textarea rows="2" autoFocus maxLength="2000" value={draft.description} onChange={event => setDraft({ ...draft, description:event.target.value })} /></label>
          <PresetField endpoint={endpoint} draft={draft} setDraft={setDraft} />
        </> : null}
        {create || defer ? <TriggerFields draft={draft} setDraft={setDraft} unitType={data?.unitType} mileage={data?.mileage} /> : null}
        {link ? <p>Add any parts or labor through Add part or the current job’s preset picker.</p> : null}
        {!create && !link ? <label>{editor.action === "resolve" && item?.linkedWorkorder ? "What service was performed?" : "Reason"}
          <textarea rows="2" required minLength="2" maxLength="2000" value={draft.reason} onChange={event => setDraft({ ...draft, reason:event.target.value })} />
        </label> : null}
      </fieldset>
      {scopeChanged && data ? <p role="alert">The vehicle or customer changed. Review this workorder before starting a new plan.</p> : null}
      {saveError ? <p role="alert">{saveError.message || "The plan couldn’t be saved."}</p> : null}
      {!create && (!item || stale || !item.actions.includes(editor.action)) ? <p role="alert">This plan changed. Review the latest state before saving.</p> : null}
      <div className="vehicle-service-actions">
        <Button type="submit" variant="primary" disabled={!changeReady || busy}>{busy ? "Saving…" : create ? "Save plan" : workorderActionLabel(editor.action, item)}</Button>
        {saveError ? <Button type="button" variant="outline" onClick={reload}>Reload plans</Button> : null}
        {stale && item?.actions.includes(editor.action) ? <Button type="button" variant="outline" onClick={() => {
          setEditor({ ...editor, expectedVersion:item.version });
          setSaveError(null);
        }}>Use latest version</Button> : null}
        <Button type="button" variant="ghost" disabled={busy} onClick={stop}>Cancel</Button>
      </div>
    </form> : null}
    {notice ? <p role="status">{notice}</p> : null}
    {active && selectedId && data && !error && !data.items.some(item => item.id === selectedId)
      ? <p role="status">The linked service plan is unavailable for this vehicle.</p> : null}
    {upcoming.length ? <ul className="vehicle-service-list">
      {upcoming.map(item => <PlanItem key={item.id} item={item} showOrigin selected={active && selectedId === item.id} busy={busy || Boolean(editor)} onAction={data.canCreate ? beginAction : null} />)}
    </ul> : data && !editor ? <p>{data.unavailable ? "Select a saved vehicle with a matching customer to see service plans." : "No planned work for this vehicle."}</p> : null}
    {history.length ? <details className="vehicle-service-history"><summary>Plan history</summary>
      <ul className="vehicle-service-list">{history.map(item => <PlanItem key={item.id} item={item} showOrigin selected={active && selectedId === item.id} busy={busy || Boolean(editor)} onAction={data.canCreate ? beginAction : null} />)}</ul>
    </details> : null}
  </section>;
}

export function VehicleServicePlans({ workorderId, companyId, assetId, customerId, unitName, active = true }) {
  if (!workorderId) return null;
  const endpoint = `/api/service-plans/workorders/${encodeURIComponent(workorderId)}`;
  const route = currentRouteParams();
  const selectedId = route.get("workorder") === workorderId ? route.get("servicePlanId") : null;
  return <WorkorderPlans selectedId={selectedId} key={JSON.stringify([workorderId, companyId, assetId, customerId])} endpoint={endpoint} unitName={unitName} active={active} />;
}

function SelectedVehiclePlans({ endpoint }) {
  const { data, error, reload } = useServicePlans(endpoint, true);
  if (error || !data) return <div className="vehicle-service-plans"><LoadFeedback data={data} error={error} reload={reload} /></div>;
  if (!data.items.length) return null;
  return <section className="vehicle-service-plans" aria-label="Upcoming work">
    <h3>Upcoming work</h3>
    <ul className="vehicle-service-list">{data.items.map(item => <PlanItem key={item.id} item={item} showOrigin />)}</ul>
  </section>;
}

export function VehicleServiceReminders(props) {
  const endpoint = servicePlanVehiclePath(props);
  return endpoint ? <SelectedVehiclePlans key={endpoint} endpoint={endpoint} /> : null;
}
