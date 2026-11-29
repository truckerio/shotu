import { useEffect, useId, useState } from "react";
import { buildServicePresetPatch, reviewServicePreset, SERVICE_PRESET_PART_LIMIT } from "../../../../shared/service-preset-application.js";
import { laborProductLabel } from "../../../../shared/labor-product.js";
import { formatQuantity } from "../../../../shared/units-of-measure.js";
import { Dropdown } from "../forms/Dropdown.jsx";
import { Checkbox } from "../ui/Checkbox.jsx";
import { Button } from "../ui/Button.jsx";
import { api } from "../../lib/api.js";
import "./service-preset-picker.css";

function PresetSelection({ form, locationId, unitType, currentPreset, onApply }) {
  const id = useId();
  const [state, setState] = useState({ items: [], loading: true, error: "" });
  const [reload, setReload] = useState(0);
  const [versionId, setVersionId] = useState("");
  const [preview, setPreview] = useState({ value: null, loading: false, error: "" });
  const [confirmed, setConfirmed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    setState((current) => ({ ...current, loading: true, error: "" }));
    const params = new URLSearchParams({ locationId });
    params.set("unitType", unitType);
    api(`/api/service-presets?${params}`, { signal: controller.signal })
      .then(({ items }) => {
        if (!controller.signal.aborted) setState({ items: items || [], loading: false, error: "" });
      })
      .catch((error) => {
        if (!controller.signal.aborted) setState({ items: [], loading: false, error: error.message });
      });
    return () => controller.abort();
  }, [locationId, reload, unitType]);

  useEffect(() => {
    const selected = state.items.find((entry) => entry.id === versionId);
    if (!selected || selected.id === currentPreset?.versionId) return undefined;
    const controller = new AbortController();
    api(`/api/service-presets/${encodeURIComponent(versionId)}/resolve`, {
      method: "POST",
      signal: controller.signal,
      body: JSON.stringify({
        locationId,
        unitType,
        variant: selected.definition.variant || "",
      }),
    }).then((value) => {
      if (!controller.signal.aborted) setPreview({ value, loading: false, error: "" });
    }).catch((error) => {
      if (!controller.signal.aborted) setPreview({ value: null, loading: false, error: error.message });
    });
    return () => controller.abort();
  }, [currentPreset?.versionId, locationId, state.items, unitType, versionId]);

  const preset = preview.value;
  const review = preset ? reviewServicePreset(form, preset) : null;
  const selected = state.items.find((entry) => entry.id === versionId);
  const sameVersion = Boolean(selected && selected.id === currentPreset?.versionId);
  const blocked = !review || review.overCapacity || (review.needsConfirmation && !confirmed);

  function apply() {
    const patch = buildServicePresetPatch(form, preset, { applicationId: crypto.randomUUID(), confirmed });
    if (patch) {
      onApply(patch);
      setVersionId("");
      setConfirmed(false);
      setPreview({ value: null, loading: false, error: "" });
      window.requestAnimationFrame(() => document.getElementById(id)?.focus());
    }
  }

  return (
    <div className="service-preset-selection">
      {state.loading ? <p role="status">Loading service presets…</p> : null}
      {state.error ? <div><p role="alert">{state.error}</p><Button type="button" onClick={() => setReload((value) => value + 1)}>Reload presets</Button></div> : null}
      {!state.loading && !state.error && !state.items.length ? <p role="status">No published service presets for this location and unit type.</p> : null}
      {state.items.length ? <label htmlFor={id}>Service preset
        <Dropdown id={id} aria-label="Service preset" value={versionId} onChange={(event) => {
          const value = event.target.value;
          setVersionId(value);
          setConfirmed(false);
          setPreview({ value: null, loading: Boolean(value && value !== currentPreset?.versionId), error: "" });
        }}>
          <option value="">Choose a preset</option>
          {state.items.map((item) => <option key={item.id} value={item.id}>
            {[item.definition.label, item.definition.variant, item.id === currentPreset?.versionId ? "Applied" : ""].filter(Boolean).join(" · ")}
          </option>)}
        </Dropdown>
      </label> : null}
      {sameVersion ? <p role="status">This version is already applied.</p> : null}
      {preview.loading ? <p role="status">Loading preset preview…</p> : null}
      {preview.error ? <p role="alert">{preview.error}</p> : null}
      {preset ? <div className="service-preset-preview">
        <strong>{preset.label}</strong>
        {preset.instructions ? <p className="service-preset-instructions">{preset.instructions}</p> : null}
        {preset.labor ? <p>{laborProductLabel(preset.labor.product)} · {formatQuantity(preset.labor.quantity, preset.labor.product.uomCode)}</p> : null}
        {preset.parts?.length ? <ul>{preset.parts.map((part) => <li key={part.presetLineId}>{part.partNo} · {formatQuantity(part.qty, part.uomCode)}</li>)}</ul> : null}
        {review.overCapacity ? <p role="alert">This Workorder can hold up to {SERVICE_PRESET_PART_LIMIT} part rows. Remove rows before applying this preset.</p> : null}
        {review.replacesPreset ? <p>Replaces {currentPreset.label} and its {review.replacedPartCount} linked part {review.replacedPartCount === 1 ? "row" : "rows"}.</p> : null}
        {review.replacesManualLabor ? <p>Replaces the labor product and quantity entered on this draft.</p> : null}
        {review.duplicateParts.length ? <p>Keeps both the existing and preset rows for {review.duplicateParts.join(", ")}.</p> : null}
        {review.needsConfirmation && !review.overCapacity ? <label className="service-preset-confirm">
          <Checkbox checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />
          I reviewed these changes
        </label> : null}
      </div> : null}
      <div className="service-preset-actions">
        {preset ? <Button type="button" variant="primary" onClick={apply} disabled={blocked}>{review.replacesPreset ? "Replace preset" : "Apply preset"}</Button> : null}
      </div>
    </div>
  );
}

export function ServicePresetPicker({ form, onFieldChange, disabled = false }) {
  const currentPreset = form.servicePresetApplication || null;
  const unitType = ["Truck", "Trailer"].includes(form.unitType) ? form.unitType : "";
  const scope = `${form.locationId}:${form.unitType}`;
  const unavailable = !form.locationId ? "Choose a repair location first" : !unitType ? "Choose Truck or Trailer in the unit details first" : "";
  return (
    <div className="service-preset-picker">
      {currentPreset ? <div className="service-preset-current">
        <strong>{currentPreset.label}</strong>
        {currentPreset.instructions ? <>
          <span>Planned instructions</span>
          <p className="service-preset-instructions">{currentPreset.instructions}</p>
        </> : null}
      </div> : null}
      {!unavailable && !disabled ? (
        <PresetSelection key={scope} form={form} locationId={form.locationId} unitType={unitType} currentPreset={currentPreset}
          onApply={(patch) => {
            Object.entries(patch).forEach(([field, value]) => onFieldChange(field, value));
          }} />
      ) : <label>Service preset
        <Dropdown aria-label="Service preset" value="" disabled>
          <option value="">{unavailable || currentPreset?.label || "Choose a preset"}</option>
        </Dropdown>
      </label>}
    </div>
  );
}
