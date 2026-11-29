import { useEffect, useId, useState } from "react";
import { SERVICE_PRESET_PART_LIMIT } from "../../../../../shared/service-preset-application.js";
import { DEFAULT_UOM_CODE } from "../../../../../shared/units-of-measure.js";
import { Dropdown, QuantityUnitInput } from "../../../components/forms/index.js";
import { Button } from "../../../components/ui/Button.jsx";
import { LaborProductSelector } from "../../../components/workorders/LaborProductSelector.jsx";
import { PartCatalogCombobox } from "../../../components/workorders/part-requests/PartCatalogCombobox.jsx";
import { api } from "../../../lib/api.js";
import { servicePresetEditorDefinition, servicePresetEditorValues } from "./service-preset-editor-model.js";
import "./service-presets-page.css";

const ENDPOINT = "/api/admin/service-presets";
const STATUS_LABELS = { draft: "Draft", published: "Published", archived: "Archived" };

function locationValue(entry) {
  const location = entry.location || entry;
  return {
    id: location.id || location.location_id,
    name: location.name || location.location_name || "Repair location",
    companyId: location.company_id || location.companyId || entry.company_id || entry.companyId,
    companyName: location.company_name || location.companyName || entry.company_name || entry.companyName || "Company",
  };
}

function PartLine({ index, part, locationId, disabled, onChange, onRemove }) {
  const partNumber = part.partNumber || "";
  return (
    <div className="service-preset-part">
      <PartCatalogCombobox
        locationId={locationId}
        value={partNumber}
        label={`Part ${index + 1}`}
        placeholder={part.catalogPartId && !partNumber ? "Selected catalog part" : "Part number or description"}
        purpose="workorder_assignment"
        allowManualEntry={false}
        disabled={disabled || !locationId}
        onChange={(partNumber) => onChange({ partNumber, catalogPartId: null, uomCode: DEFAULT_UOM_CODE })}
        onSelect={({ id, partNumber, uomCode }) => onChange({
          catalogPartId: id,
          partNumber,
          quantity: part.uomCode === uomCode ? part.quantity : "",
          uomCode,
        })}
      />
      <QuantityUnitInput
        id={`service-preset-quantity-${part.id}`}
        quantity={part.quantity}
        quantityLabel={`Part ${index + 1} quantity`}
        uomCode={part.uomCode}
        onQuantityChange={(quantity) => onChange({ quantity })}
        disabled={disabled}
        unitReadOnly
      />
      <Button type="button" disabled={disabled} onClick={onRemove} aria-label={`Remove part ${index + 1}`}>Remove</Button>
    </div>
  );
}

function PresetEditor({ values, locations, onChange, disabled }) {
  const id = useId();
  const locationId = values.locationId || locations[0]?.id;
  function changePart(index, patch) {
    onChange({ parts: values.parts.map((part, partIndex) => partIndex === index ? { ...part, ...patch } : part) });
  }

  return (
    <div className="service-preset-editor">
      <div className="service-preset-field-grid">
        <label>Preset name<input value={values.label} disabled={disabled} maxLength={200} onChange={(event) => onChange({ label: event.target.value })} /></label>
        <div>
          <label htmlFor={`${id}-location`}>Location</label>
          <Dropdown id={`${id}-location`} aria-label="Location" disabled={disabled} value={values.locationId || ""} onChange={(event) => onChange({ locationId: event.target.value || null })}>
            <option value="">All company locations</option>
            {locations.map((location) => <option key={location.id} value={location.id}>{location.name}</option>)}
          </Dropdown>
        </div>
        <div>
          <label htmlFor={`${id}-unit`}>Unit type</label>
          <Dropdown id={`${id}-unit`} aria-label="Unit type" disabled={disabled} value={values.unitType || ""} onChange={(event) => onChange({ unitType: event.target.value || null })}>
            <option value="">Any unit type</option>
            <option value="Truck">Truck</option>
            <option value="Trailer">Trailer</option>
          </Dropdown>
        </div>
        <label>Service variant<input placeholder="Optional" disabled={disabled} maxLength={120} value={values.variant} onChange={(event) => onChange({ variant: event.target.value })} /></label>
      </div>
      <label>Planned instructions<textarea rows={3} maxLength={2000} disabled={disabled} value={values.instructions} onChange={(event) => onChange({ instructions: event.target.value })} /></label>
      <div className="service-preset-editor-group">
        <strong>Labor</strong>
        <div className="service-preset-part">
          <LaborProductSelector locationId={locationId} value={values.labor?.product || null} disabled={disabled || !locationId}
            onChange={(product) => onChange({ labor: {
              productId: product.productId, product,
              quantity: values.labor?.product?.uomCode === product.uomCode ? values.labor.quantity : "",
            } })} />
          {values.labor ? <>
            <QuantityUnitInput id={`${id}-labor`} quantity={values.labor.quantity} quantityLabel="Labor quantity" uomCode={values.labor.product?.uomCode || "hr"}
              onQuantityChange={(quantity) => onChange({ labor: { ...values.labor, quantity } })} disabled={disabled} unitReadOnly max={9999} />
            <Button type="button" disabled={disabled} onClick={() => onChange({ labor: null })}>Remove labor</Button>
          </> : null}
        </div>
      </div>
      <div className="service-preset-editor-group">
        <strong>Planned parts and labor</strong>
        {values.parts.map((part, index) => <PartLine key={part.id} index={index} part={part} locationId={locationId} disabled={disabled}
          onChange={(patch) => changePart(index, patch)} onRemove={() => onChange({ parts: values.parts.filter((row) => row.id !== part.id) })} />)}
        {!disabled ? <Button type="button" disabled={!locationId || values.parts.length >= SERVICE_PRESET_PART_LIMIT}
          onClick={() => onChange({ parts: [...values.parts, { id: crypto.randomUUID(), catalogPartId: null, partNumber: "", quantity: "", uomCode: DEFAULT_UOM_CODE }] })}>
          Add part
        </Button> : null}
      </div>
    </div>
  );
}

function CompanyPresets({ companyId, companies, locations, onCompanyChange }) {
  const [versions, setVersions] = useState([]);
  const [selectedId, setSelectedId] = useState("");
  const [values, setValues] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [reloadRequest, setReloadRequest] = useState(null);
  const selected = versions.find((version) => version.id === selectedId);
  const editable = Boolean(values && (!selected || selected.state === "draft"));
  const canSwitch = !loading && !busy && !dirty;

  useEffect(() => {
    const controller = new AbortController();
    api(`${ENDPOINT}?companyId=${encodeURIComponent(companyId)}`, { signal: controller.signal })
      .then(({ items }) => {
        if (controller.signal.aborted) return;
        setVersions(items || []);
        if (reloadRequest?.selectedId) {
          const current = items?.find((item) => item.id === reloadRequest.selectedId);
          setSelectedId(current?.id || "");
          setValues(current ? servicePresetEditorValues(current) : null);
        }
        setLoading(false);
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        setError(error.message);
        setLoading(false);
      });
    return () => controller.abort();
  }, [companyId, reloadRequest]);

  function select(version) {
    setSelectedId(version?.id || "");
    setValues(servicePresetEditorValues(version));
    setDirty(false);
    setArchiveOpen(false);
    setError("");
    setStatus("");
  }

  async function mutate(action) {
    setBusy(true);
    setError("");
    setStatus("");
    try {
      const definition = action === "save" || action === "publish" ? servicePresetEditorDefinition(values) : undefined;
      const versionUrl = selected ? `${ENDPOINT}/${encodeURIComponent(selected.id)}` : ENDPOINT;
      const result = await api(action === "save" ? versionUrl : `${versionUrl}/${action}`, {
        method: action === "save" && selected ? "PATCH" : "POST",
        body: JSON.stringify({ companyId, expectedVersion: selected?.optimisticVersion, definition }),
      });
      const version = result.version;
      const previousValues = values;
      select(version);
      // Keep selected master labels visible immediately after saving.
      if (definition && !version.catalogLabels) setValues({ ...previousValues, ...definition, labor: previousValues.labor, parts: previousValues.parts });
      setVersions((current) => [
        ...current.filter((item) => item.id !== version.id && !(item.templateId === version.templateId && (
          item.state === "archived" || (version.state === "published" && item.state === "published")
        ))),
        version,
      ]);
      setStatus(action === "publish" ? "Preset published." : action === "archive" ? "Preset archived." : "Draft saved.");
      try {
        const { items } = await api(`${ENDPOINT}?companyId=${encodeURIComponent(companyId)}`);
        setVersions(items || []);
        const savedVersion = items?.find((item) => item.id === version.id);
        if (savedVersion) setValues(servicePresetEditorValues(savedVersion));
      } catch {
        setError("The change was saved. Reload presets to refresh the list.");
      }
    } catch (error) {
      setError(error.status === 409 ? `${error.message} Reload the presets to continue with the latest version.` : error.message);
    } finally {
      setBusy(false);
    }
  }

  function reload() {
    setLoading(true);
    setError("");
    setReloadRequest({ selectedId });
  }

  return (
    <div className="service-preset-management">
      {companies.length > 1 ? <Dropdown aria-label="Company" disabled={!canSwitch} value={companyId} onChange={(event) => onCompanyChange(event.target.value)}>
        {companies.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </Dropdown> : null}
      <div className="service-preset-management-actions">
        <Button type="button" variant="primary" disabled={!canSwitch} onClick={() => select(null)}>New preset</Button>
        {versions.length ? <Dropdown aria-label="Saved service presets" value={selectedId} disabled={!canSwitch}
          onChange={(event) => {
            if (event.target.value) select(versions.find((version) => version.id === event.target.value));
            else { setSelectedId(""); setValues(null); setStatus(""); }
          }}>
          <option value="">Open a saved preset</option>
          {[...versions].sort((left, right) => left.definition.label.localeCompare(right.definition.label) || right.versionNumber - left.versionNumber)
            .map((version) => <option key={version.id} value={version.id}>
              {`${version.definition.label} · ${STATUS_LABELS[version.state]} · v${version.versionNumber}`}
            </option>)}
        </Dropdown> : null}
      </div>
      {loading ? <p role="status">Loading service presets…</p> : null}
      {error ? <div role="alert" className="service-preset-management-actions"><p>{error}</p>{!dirty ? <Button type="button" disabled={busy} onClick={reload}>Reload presets</Button> : null}</div> : null}
      {status ? <p role="status">{status}</p> : null}
      {!loading && !versions.length && !values && !error ? <p>No service presets yet.</p> : null}
      {values ? <>
        <PresetEditor values={values} locations={locations} disabled={!editable || busy} onChange={(patch) => {
          setValues((current) => ({ ...current, ...patch }));
          setDirty(true);
          setStatus("");
        }} />
        <div className="service-preset-management-actions">
          {editable ? <Button type="button" variant={selected ? "secondary" : "primary"} disabled={busy || (!dirty && Boolean(selected))} onClick={() => mutate("save")}>Save draft</Button> : null}
          {selected?.state === "draft" ? <Button type="button" variant="primary" disabled={busy} onClick={() => mutate("publish")}>Publish</Button> : null}
          {dirty || !selected ? <Button type="button" disabled={busy} onClick={() => {
            if (selected) select(selected);
            else { setValues(null); setDirty(false); setError(""); }
          }}>{selected ? "Discard edits" : "Cancel"}</Button> : null}
          {selected?.state === "published" ? <>
            <Button type="button" variant="primary" disabled={busy} onClick={() => mutate("revisions")}>Create revision</Button>
            <Button type="button" disabled={busy} onClick={() => setArchiveOpen(true)}>Archive</Button>
          </> : null}
        </div>
        {archiveOpen ? <div className="service-preset-management-actions">
          <p>Archive {selected?.definition.label}? It will be removed from the draft preset picker.</p>
          <Button type="button" disabled={busy} onClick={() => mutate("archive")}>Archive preset</Button>
          <Button type="button" disabled={busy} onClick={() => setArchiveOpen(false)}>Cancel</Button>
        </div> : null}
      </> : null}
    </div>
  );
}

export function ServicePresetsPage({ locations = [] }) {
  const scopedLocations = locations.map(locationValue).filter(({ companyId, id }) => companyId && id);
  const companies = [...new Map(scopedLocations.map(({ companyId, companyName }) => [companyId, companyName]))];
  const [selectedCompany, setSelectedCompany] = useState("");
  const companyId = companies.some(([id]) => id === selectedCompany) ? selectedCompany : companies[0]?.[0];

  return (
    <section className="admin-content service-presets-page">
      <h2>Service presets</h2>
      {companyId ? <CompanyPresets key={companyId} companyId={companyId} companies={companies} onCompanyChange={setSelectedCompany}
        locations={scopedLocations.filter((location) => location.companyId === companyId)} /> : <p>Add a repair location to manage service presets.</p>}
    </section>
  );
}
