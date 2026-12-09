import { useEffect, useId, useRef, useState } from "react";
import { Heading } from "react-aria-components";
import { Button } from "../../components/ui/Button.jsx";
import { ModalFrame } from "../../components/ui/ModalFrame.jsx";
import { Checkbox } from "../../components/ui/Checkbox.jsx";
import { Dropdown } from "../../components/forms/Dropdown.jsx";
import { workorderDetailSearch } from "../../app/routes/route-state.js";
import { api } from "../../lib/api.js";
import "./create-inventory-part-dialog.css";
import "./inventory-bulk-fills.css";

function localInputValue(date = new Date()) {
  const wallTime = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return wallTime.toISOString().slice(0, 19);
}

function displayTime(value, timeZone) {
  try {
    return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short", timeZone }).format(new Date(value));
  } catch {
    return value;
  }
}

function readAttempt(key) {
  try { return JSON.parse(localStorage.getItem(key)) || null; }
  catch { return null; }
}

function clearAttempt(key) {
  try { localStorage.removeItem(key); }
  catch { /* The original request can safely be replayed. */ }
}

function fillPartPath({ catalogPartId, locationId }) {
  return `/api/office/inventory/parts/${encodeURIComponent(catalogPartId)}/locations/${encodeURIComponent(locationId)}/fill-events`;
}

function evidencePath(details, page) {
  const search = new URLSearchParams({ locationId: details.locationId, page });
  for (const key of ["catalogPartId", "fillEventId", "assetId", "from", "to", "timezone", "activeOnly", "uomCode", "source"]) {
    if (details[key]) search.set(key, details[key]);
  }
  return `/api/office/inventory/fill-events?${search}`;
}

export function initialBulkFillEvidence(params) {
  const locationId = params.get("fillLocation");
  if (!locationId) return null;
  return {
    locationId,
    catalogPartId: params.get("fillPart") || "",
    fillEventId: params.get("fillEvent") || "",
    assetId: params.get("fillVehicle") || "",
    from: params.get("fillFrom") || "",
    to: params.get("fillTo") || "",
    timezone: params.get("fillTimezone") || "UTC",
    uomCode: params.get("fillUom") || "",
    source: params.get("fillSource") || "",
    activeOnly: !params.get("fillEvent"),
  };
}

export function InventoryBulkFillDialog({ mode, details, actorId, onClose, onChanged }) {
  const titleId = useId();
  const pendingKey = `inventory-bulk-fill:${actorId}:${details.locationId}:${details.catalogPartId}`;
  const [attempt, setAttempt] = useState(() => mode === "record" ? readAttempt(pendingKey) : null);
  const [view, setView] = useState(mode);
  const [historySource, setHistorySource] = useState(details.source || "");
  const [includeExcluded, setIncludeExcluded] = useState(!details.activeOnly);
  const [source, setSource] = useState(() => attempt ? attempt.source || "standalone" : "");
  const fromWorkorder = source === "workorder";
  const [needsReview, setNeedsReview] = useState(false);
  const [linkedEvidenceUnavailable, setLinkedEvidenceUnavailable] = useState(false);
  const [draft, setDraft] = useState(() => ({
    assetId: attempt?.assetId || "",
    aggregateUsageId: attempt?.aggregateUsageId || "",
    sourcePositionId: attempt?.sourcePositionId || details.sourcePositionId || "",
    quantity: attempt?.quantity || "",
    occurredAt: localInputValue(attempt ? new Date(attempt.occurredAt) : new Date()),
  }));
  const [vehicleQuery, setVehicleQuery] = useState("");
  const [options, setOptions] = useState(null);
  const [items, setItems] = useState(null);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [retryLoad, setRetryLoad] = useState(0);
  const [busy, setBusy] = useState(false);
  const activeCommand = useRef(false);
  const [loadError, setLoadError] = useState("");
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(null);
  const [correction, setCorrection] = useState(null);
  const [voidAttempt, setVoidAttempt] = useState(null);
  const [voidReason, setVoidReason] = useState("");
  const [restoreStock, setRestoreStock] = useState(false);
  const locationTitle = details.locationName || items?.[0]?.locationName;
  const partTitle = details.partNumber || (details.catalogPartId ? items?.[0]?.partNumber : "");
  const timezone = details.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone;

  useEffect(() => {
    if (view !== "record" || attempt || !source) return undefined;
    let active = true;
    setLoadError("");
    const timer = setTimeout(() => {
      api(`${fillPartPath(details)}/options?${new URLSearchParams({ search: vehicleQuery, source })}`)
        .then((next) => {
          if (!active) return;
          setOptions(next);
          if (source === "workorder") return;
          setDraft((previous) => ({
            ...previous,
            sourcePositionId: next.positions.some(({ id }) => id === previous.sourcePositionId) ? previous.sourcePositionId
              : next.positions.length === 1 ? next.positions[0].id : "",
          }));
        })
        .catch((next) => { if (active) setLoadError(next.message); });
    }, vehicleQuery ? 200 : 0);
    return () => { active = false; clearTimeout(timer); };
  }, [view, attempt, details, source, vehicleQuery, retryLoad]);

  useEffect(() => {
    if (view !== "history") return undefined;
    let active = true;
    setItems(null);
    setLoadError("");
    api(evidencePath({ ...details, activeOnly: !includeExcluded, source: historySource, timezone }, page))
      .then((next) => {
        if (!active) return;
        setItems(next.items);
        setHasMore(next.hasMore);
        setNeedsReview(next.needsReview);
        setLinkedEvidenceUnavailable(next.linkedEvidenceUnavailable);
      })
      .catch((next) => { if (active) setLoadError(next.message); });
    return () => { active = false; };
  }, [view, page, retryLoad, details, historySource, timezone, includeExcluded]);

  function update(field, value) {
    setDraft((previous) => ({ ...previous, [field]: value }));
    setError("");
  }

  function finish(event) {
    setSaved(event);
    setPage(1);
    setView("history");
    setRetryLoad((value) => value + 1);
    onChanged?.();
  }

  function changeSource(value) {
    setSource(value);
    setOptions(null);
    setVehicleQuery("");
    setDraft({
      assetId: "", aggregateUsageId: "", sourcePositionId: details.sourcePositionId || "",
      quantity: "", occurredAt: value === "workorder" ? "" : localInputValue(),
    });
    setLoadError("");
    setError("");
  }

  const selectedUsage = options?.usages?.find(({ id }) => id === draft.aggregateUsageId);
  const vehicleVisible = options?.vehicles?.some(({ id }) => id === draft.assetId);
  const recordReady = Boolean(draft.quantity && draft.occurredAt
    && (fromWorkorder ? selectedUsage : options?.positions?.length && vehicleVisible && draft.sourcePositionId));
  const unit = fromWorkorder ? selectedUsage?.uomCode : options?.uomCode;

  async function submit(event) {
    event.preventDefault();
    if (activeCommand.current || (!attempt && !recordReady)) return;
    activeCommand.current = true;
    setBusy(true);
    setError("");
    try {
      const occurred = new Date(draft.occurredAt);
      if (!attempt && (!Number.isFinite(occurred.getTime()) || localInputValue(occurred) !== draft.occurredAt
        || occurred.getTime() > Date.now())) throw new Error("Enter a valid fill date and time no later than now.");
      const payload = attempt || {
        source,
        ...(fromWorkorder ? { aggregateUsageId: draft.aggregateUsageId } : {
          assetId: draft.assetId, sourcePositionId: draft.sourcePositionId,
        }),
        quantity: draft.quantity,
        occurredAt: occurred.toISOString(),
        uomCode: unit,
        idempotencyKey: crypto.randomUUID(),
      };
      localStorage.setItem(pendingKey, JSON.stringify(payload));
      setAttempt(payload);
      const result = await api(fillPartPath(details), { method: "POST", body: JSON.stringify(payload) });
      clearAttempt(pendingKey);
      setAttempt(null);
      finish(result.event);
    } catch (next) {
      setError(next.message || "Unable to record the fill.");
      if ([400,403,404,409,422].includes(next.status) && next.code !== "INVENTORY_FILL_REPLAY_CONFLICT") {
        clearAttempt(pendingKey);
        setAttempt(null);
        setRetryLoad((value) => value + 1);
      }
    } finally {
      activeCommand.current = false;
      setBusy(false);
    }
  }

  function startCorrection(row) {
    const pending = readAttempt(`${pendingKey}:void:${row.id}`);
    setCorrection(row);
    setVoidAttempt(pending);
    setVoidReason(pending?.reason || "");
    setRestoreStock(Boolean(pending));
    setError("");
  }

  async function voidFill(event) {
    event.preventDefault();
    if (!correction || (correction.source !== "workorder" && !restoreStock) || activeCommand.current) return;
    activeCommand.current = true;
    setBusy(true);
    setError("");
    const key = `${pendingKey}:void:${correction.id}`;
    try {
      const payload = voidAttempt || {
        reason: voidReason, source: correction.source, restoreStock: correction.source !== "workorder",
        idempotencyKey: crypto.randomUUID(),
      };
      localStorage.setItem(key, JSON.stringify(payload));
      setVoidAttempt(payload);
      const path = fillPartPath(correction);
      const result = await api(`${path}/${encodeURIComponent(correction.id)}/void`, { method: "POST", body: JSON.stringify(payload) });
      clearAttempt(key);
      setCorrection(null);
      setVoidAttempt(null);
      finish(result.event);
    } catch (next) {
      setError(next.message || "Unable to correct the fill.");
      if ([400,403,404,409,422].includes(next.status) && next.code !== "INVENTORY_FILL_REPLAY_CONFLICT") {
        clearAttempt(key);
        setVoidAttempt(null);
      }
    } finally {
      activeCommand.current = false;
      setBusy(false);
    }
  }


  const title = correction ? "Void fill entry" : view === "record" ? "Record fill" : "Fill history";
  return <ModalFrame overlayClassName="create-inventory-part-overlay" modalClassName="create-inventory-part-modal"
    dialogClassName="create-inventory-part-dialog inventory-bulk-fill-dialog" ariaLabelledBy={titleId} isDismissable={!busy}
    onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
    <form onSubmit={correction ? voidFill : view === "record" ? submit : (event) => event.preventDefault()}>
      <header><div><Heading slot="title" id={titleId}>{title}</Heading>
        {partTitle || locationTitle ? <p>{[partTitle, locationTitle].filter(Boolean).join(" · ")}</p> : null}
      </div></header>
      {error ? <p role="alert" className="create-inventory-part-error">{error}</p> : null}
      {loadError && !correction ? <p role="alert" className="create-inventory-part-error">
        {loadError} <Button type="button" onClick={() => setRetryLoad((value) => value + 1)}>Try again</Button>
      </p> : null}
      {correction ? <>
        <p>{correction.source === "workorder"
          ? "This removes the fill from confirmed totals. Stock corrections are handled on the Workorder."
          : "Void an erroneous entry only when the full amount should be restored to its original stock position."}</p>
        <div className="create-inventory-part-fields">
          <label><span>Reason</span><input value={voidReason} maxLength={500} required disabled={busy || Boolean(voidAttempt)}
            onChange={(event) => setVoidReason(event.target.value)} /></label>
          {correction.source !== "workorder" ? <label className="inventory-fill-confirmation">
            <Checkbox checked={restoreStock} disabled={busy || Boolean(voidAttempt)} onChange={(event) => setRestoreStock(event.target.checked)} />
            <span>Restore {correction.quantity} {correction.uomCode} to {correction.sourcePosition}.</span>
          </label> : null}
        </div>
      </> : view === "record" ? <>
        {attempt ? <p role="status">A fill was submitted. Check its result before entering another fill.</p> : <>
          <div className="create-inventory-part-fields">
            <label><span>How was the stock recorded?</span><Dropdown aria-label="How was the stock recorded?" required value={source}
              onChange={(event) => changeSource(event.target.value)}>
              <option value="">Choose stock source</option>
              <option value="standalone">Draw from stock</option>
              <option value="workorder">Already recorded on a Workorder</option>
            </Dropdown></label>
            {source ? <>
              {fromWorkorder ? <>
                <label><span>Find approved Workorder usage</span><input value={vehicleQuery} autoComplete="off" maxLength={80}
                  placeholder="Workorder number or fleet unit"
                  onChange={(event) => { setVehicleQuery(event.target.value); update("aggregateUsageId", ""); }} /></label>
                <label><span>Approved Workorder usage</span><Dropdown aria-label="Approved Workorder usage" required
                  value={draft.aggregateUsageId} onChange={(event) => update("aggregateUsageId", event.target.value)}>
                  <option value="">Choose approved usage</option>
                  {options?.usages?.map((usage) => <option key={usage.id} value={usage.id}>
                    {usage.workorderSerial} · {usage.vehicle} · {usage.remaining} {usage.uomCode} remaining
                  </option>)}
                </Dropdown></label>
                {selectedUsage ? <small>Fill time must be between {displayTime(selectedUsage.workorderCreatedAt, timezone)} and {displayTime(selectedUsage.consumedAt, timezone)}.</small> : null}
              </> : <>
                <label><span>Find a fleet unit</span><input value={vehicleQuery} autoComplete="off" maxLength={80}
                  onChange={(event) => { setVehicleQuery(event.target.value); update("assetId", ""); }} /></label>
                <label><span>Fleet unit</span><Dropdown aria-label="Fleet unit" required value={draft.assetId} onChange={(event) => update("assetId", event.target.value)}>
                  <option value="">Choose a unit</option>
                  {options?.vehicles?.map((vehicle) => <option key={vehicle.id} value={vehicle.id}>{vehicle.label}{vehicle.vin ? ` · ${vehicle.vin}` : ""}</option>)}
                </Dropdown></label>
                <label><span>Stock position</span><Dropdown aria-label="Stock position" required value={draft.sourcePositionId} onChange={(event) => update("sourcePositionId", event.target.value)}>
                  <option value="">Choose a position</option>
                  {options?.positions?.map((position) => <option key={position.id} value={position.id}>{position.name} · {position.available} {unit} available</option>)}
                </Dropdown></label>
              </>}
              <label><span>Amount {unit ? `(${unit})` : ""}</span><input required inputMode="decimal" value={draft.quantity}
                pattern="[0-9]{1,8}([.][0-9]{1,3})?" onChange={(event) => update("quantity", event.target.value)} /></label>
              <label><span>Fill date and time ({timezone})</span><input required type="datetime-local" step="1" value={draft.occurredAt}
                onChange={(event) => update("occurredAt", event.target.value.length === 16 ? `${event.target.value}:00` : event.target.value)} /></label>
            </> : null}
          </div>
          {source && !options && !loadError ? <p role="status">{fromWorkorder ? "Loading approved usage…" : "Loading fleet units and stock positions…"}</p> : null}
          {fromWorkorder && options?.usages?.length === 0 ? <p role="status">No approved usage with a remaining amount matches this search.</p> : null}
          {source === "standalone" && options?.positions?.length === 0 ? <p role="status">No stock is available at a pickable position.</p> : null}
        </>}
      </> : <>
        <p>History covers explicit fills recorded in Stock and on approved Workorder usage.</p>
        {!details.fillEventId ? <div className="create-inventory-part-fields">
          <label><span>Fill source</span><Dropdown aria-label="Fill source" value={historySource}
            onChange={(event) => { setHistorySource(event.target.value); setPage(1); }}>
            <option value="">All sources</option>
            <option value="standalone">Stock draws</option>
            <option value="workorder" disabled={linkedEvidenceUnavailable}>Workorder usage</option>
          </Dropdown></label>
          <label className="inventory-fill-confirmation">
            <Checkbox checked={includeExcluded} onChange={(event) => { setIncludeExcluded(event.target.checked); setPage(1); }} />
            <span>Include voided and needs review</span>
          </label>
        </div> : null}
        {needsReview ? <p role="status">Some fill entries need review and were excluded from confirmed totals.</p> : null}
        {linkedEvidenceUnavailable ? <p>Workorder-linked entries are unavailable under your current Parts access.</p> : null}
        {saved ? <p role="status">{saved.voidedAt ? (saved.source === "workorder" ? "Workorder fill voided." : "Fill voided and stock restored.")
          : `Recorded ${saved.quantity} ${saved.uomCode} for ${saved.vehicle}.`}</p> : null}
        {!items && !loadError ? <p role="status">Loading fills…</p> : null}
        {items?.length === 0 ? <p>No recorded fills match these filters.</p> : null}
        {items?.length ? <ul className="inventory-bulk-fill-evidence">
          {items.map((row) => <li key={`${row.source}:${row.id}`}>
            <strong>{row.vehicle} · {row.quantity} {row.uomCode}</strong>
            <span>{[row.partNumber, row.sourcePosition, displayTime(row.occurredAt, timezone)].filter(Boolean).join(" · ")}</span>
            {row.source === "workorder" ? <span>Workorder {row.workorderSerial ? <a href={workorderDetailSearch(row.workorderId)}>{row.workorderSerial}</a> : "usage"}</span>
              : <span>Stock draw</span>}
            {row.evidenceStatus === "needs_review" ? <span>Needs review · {row.retiredReason}</span> : null}
            {row.voidedAt ? <span>Voided · {row.voidReason}</span> : null}
            <details><summary>Stock evidence</summary><dl>
              <dt>Fill ID</dt><dd>{row.id}</dd>
              <dt>Issue ID</dt><dd>{row.stockIssueId}</dd>
              {row.stockReturnId ? <><dt>Return ID</dt><dd>{row.stockReturnId}</dd></> : null}
            </dl></details>
            {row.evidenceStatus === "confirmed" ? <Button type="button" onClick={() => startCorrection(row)}>Void entry</Button> : null}
          </li>)}
        </ul> : null}
        {page > 1 || hasMore ? <nav aria-label="Fill history pages">
          <Button type="button" disabled={page === 1 || !items} onClick={() => setPage(page - 1)}>Previous</Button>
          <Button type="button" disabled={!hasMore || !items || page >= 200} onClick={() => setPage(page + 1)}>Next</Button>
        </nav> : null}
      </>}
      <footer>
        <Button type="button" disabled={busy} onClick={() => correction ? setCorrection(null) : onClose()}>{correction ? "Cancel" : "Close"}</Button>
        {correction ? <Button type="submit" variant="primary" disabled={busy || (correction.source !== "workorder" && !restoreStock) || !voidReason.trim()}>
          {voidAttempt ? "Check correction" : correction.source === "workorder" ? "Void fill entry" : "Void and restore stock"}
        </Button> : view === "record" ? <Button type="submit" variant="primary" disabled={busy || (!attempt && !recordReady)}>
          {attempt ? "Check fill" : "Record fill"}
        </Button> : null}
      </footer>
    </form>
  </ModalFrame>;
}
