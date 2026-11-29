import { PartCompatibilityChecklist } from "./PartCompatibilityChecklist.jsx";
import { MinusCircle, Plus } from "@untitledui/icons";
import { useEffect, useMemo, useState } from "react";
import { ActionFooter, FormErrorSummary, FormField, OperationalForm, textEntryProps } from "../../components/forms/index.js";
import { UnitOfMeasurePicker } from "../../components/forms/UnitOfMeasurePicker.jsx";
import { Dropdown } from "../../components/forms/Dropdown.jsx";
import { Button } from "../../components/ui/Button.jsx";
import { IconButton } from "../../components/ui/IconButton.jsx";
import { api } from "../../lib/api.js";
import { getUnitDefinition, UNITS_OF_MEASURE } from "../../../../shared/units-of-measure.js";
import { createPartIdentityDraft, MAX_REFERENCE_NUMBERS, partIdentityConflict, partIdentityPayload, trackingModeForUom, trackingModeLockedForUom, validatePartIdentityDraft } from "./part-identity-editor-model.js";

function fieldIsEditable(part, field) {
  return (part.editableFields || []).includes(field);
}

export function PartIdentityEditor({ part, readOnly = false, onEditStateChange, onReload, onSaved }) {
  const [draft, setDraft] = useState(() => createPartIdentityDraft(part));
  const [compatibilityKeys, setCompatibilityKeys] = useState(() => (part.compatibility || []).map(({ id }) => id));
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState(null);
  const [message, setMessage] = useState("");
  const [focusKey, setFocusKey] = useState(0);
  const providerManaged = Boolean(part.providerManaged);
  const uomEditable = fieldIsEditable(part, "uomCode");
  const canonicalUomCode = part.canonicalUomCode || part.uomCode;
  const restrictedToEquivalentUnit = Boolean(part.uomLocked);
  const trackingModeLocked = trackingModeLockedForUom(draft.uomCode);
  const allowedUomCodes = useMemo(() => {
    if (!restrictedToEquivalentUnit) return null;
    const canonical = getUnitDefinition(canonicalUomCode);
    return UNITS_OF_MEASURE.filter((unit) => unit.code === canonical.code || (
      canonical.referenceCode
      && canonical.conversionFactor !== null
      && unit.referenceCode === canonical.referenceCode
      && unit.conversionFactor === canonical.conversionFactor
      && unit.decimalScale === canonical.decimalScale
    )).map((unit) => unit.code);
  }, [canonicalUomCode, restrictedToEquivalentUnit]);
  const savedPayload = partIdentityPayload({
    ...createPartIdentityDraft(part),
    trackingMode: String(part.trackingMode || ""),
  }, part.version);
  const draftPayload = partIdentityPayload(draft, part.version);
  const savedCompatibility = part.compatibility || [];
  const compatibilityChanged = compatibilityKeys.length !== savedCompatibility.length
    || savedCompatibility.some(({ id }) => !compatibilityKeys.includes(id));
  const dirty = compatibilityChanged || JSON.stringify(draftPayload) !== JSON.stringify(savedPayload);

  useEffect(() => {
    onEditStateChange?.({ busy, dirty });
    return () => onEditStateChange?.({ busy: false, dirty: false });
  }, [busy, dirty, onEditStateChange]);

  useEffect(() => {
    setDraft(createPartIdentityDraft(part));
    setCompatibilityKeys((part.compatibility || []).map(({ id }) => id));
    setErrors({});
    setConflict(null);
    setMessage("");
  }, [part.catalogPartId, part.version]);

  const canAddReference = !readOnly && draft.referenceNumbers.length < MAX_REFERENCE_NUMBERS && fieldIsEditable(part, "referenceNumbers");
  const summaryErrors = useMemo(() => ({
    ...errors,
    ...(conflict ? { conflict: conflict.message } : {}),
  }), [conflict, errors]);

  function update(field, value) {
    setDraft((current) => field === "uomCode"
      ? { ...current, uomCode: value, trackingMode: trackingModeForUom(value, current.trackingMode) }
      : { ...current, [field]: value });
    setErrors((current) => field === "uomCode"
      ? { ...current, uomCode: undefined, trackingMode: undefined }
      : { ...current, [field]: undefined });
    setConflict(false);
  }

  function updateReference(id, value) {
    setDraft((current) => ({
      ...current,
      referenceNumbers: current.referenceNumbers.map((reference) => reference.id === id ? { ...reference, value } : reference),
    }));
    setErrors((current) => ({ ...current, [`reference-${id}`]: undefined, referenceNumbers: undefined }));
    setConflict(false);
  }

  function addReference() {
    setDraft((current) => current.referenceNumbers.length >= MAX_REFERENCE_NUMBERS ? current : ({
      ...current,
      referenceNumbers: [...current.referenceNumbers, { id: crypto.randomUUID(), value: "" }],
    }));
  }

  function removeReference(id) {
    setDraft((current) => ({ ...current, referenceNumbers: current.referenceNumbers.filter((reference) => reference.id !== id) }));
    setErrors((current) => ({ ...current, [`reference-${id}`]: undefined }));
  }

  function reset() {
    setDraft(createPartIdentityDraft(part));
    setCompatibilityKeys((part.compatibility || []).map(({ id }) => id));
    setErrors({});
    setConflict(null);
    setMessage("");
  }

  function reloadDetails() {
    setConflict(false);
    setMessage("Reloading current details.");
    onReload?.();
  }

  async function submit(event) {
    event.preventDefault();
    if (readOnly) return;
    const nextErrors = validatePartIdentityDraft(draft);
    if (Object.keys(nextErrors).length) {
      setErrors(nextErrors);
      setFocusKey((value) => value + 1);
      return;
    }
    setBusy(true);
    setMessage("");
    setConflict(false);
    try {
      const result = await api(`/api/office/inventory/parts/${encodeURIComponent(part.catalogPartId)}`, {
        method: "PATCH",
        body: JSON.stringify({ ...draftPayload, ...(compatibilityChanged ? {
          compatibilityKeys, compatibilityBaseKeys: savedCompatibility.map(({ id }) => id),
        } : {}) }),
      });
      onSaved?.(result.part || result);
    } catch (error) {
      if (error.status === 409) {
        setConflict(partIdentityConflict(error));
        setFocusKey((value) => value + 1);
      } else {
        setMessage(error.message || "Part details could not be saved.");
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <OperationalForm className="inventory-part-editor" busy={busy} noValidate onSubmit={submit}>
      <FormErrorSummary errors={summaryErrors} focusFirstField focusKey={focusKey} focusOnMount title="Check part details" />
      {message ? <p className="inventory-part-editor-message" role="alert">{message}</p> : null}
      {conflict ? <div className="inventory-part-editor-conflict" role="alert">
        <span>{conflict.message}</span>
        {conflict.kind === "stale" ? <Button type="button" onClick={reloadDetails} disabled={busy}>Reload details</Button> : null}
      </div> : null}
      <div className="inventory-part-editor-grid">
        <FormField id="inventory-part-name" label="Part name" error={errors.description} required>
          <input {...textEntryProps("name")} maxLength={1000} value={draft.description} onChange={(event) => update("description", event.target.value)} disabled={readOnly || busy || !fieldIsEditable(part, "description")} />
        </FormField>
        {!providerManaged ? <FormField id="inventory-primary-part-number" label="Primary part number" error={errors.partNumber} required>
          <input {...textEntryProps("identifier")} autoComplete="off" maxLength={200} value={draft.partNumber} onChange={(event) => update("partNumber", event.target.value)} disabled={readOnly || busy || !fieldIsEditable(part, "partNumber")} />
        </FormField> : null}
        <FormField id="inventory-manufacturer" label="Manufacturer">
          <input {...textEntryProps("name")} maxLength={240} value={draft.manufacturer} onChange={(event) => update("manufacturer", event.target.value)} disabled={readOnly || busy || !fieldIsEditable(part, "manufacturer")} />
        </FormField>
        {!providerManaged ? <FormField id="inventory-category" label="Category">
          <input {...textEntryProps("name")} maxLength={240} value={draft.category} onChange={(event) => update("category", event.target.value)} disabled={readOnly || busy || !fieldIsEditable(part, "category")} />
        </FormField> : null}
        <FormField id="inventory-tax-category" label="Tax category">
          <Dropdown aria-label="Tax category" value={draft.taxCategoryCode} onChange={(event) => update("taxCategoryCode", event.target.value)} disabled={readOnly || busy || !fieldIsEditable(part, "taxCategoryCode")}>
            <option value="">Review before billing</option><option value="replacement_part">Replacement part</option><option value="ordinary_repair_labor">Standard repair labor</option><option value="fabrication_labor">Fabrication labor</option><option value="core_charge">Core charge</option><option value="shop_supply">Shop supply</option><option value="fee">Fee</option><option value="other_review">Other — review</option>
          </Dropdown>
        </FormField>
        {!providerManaged ? <FormField id="inventory-catalog-barcode" label="Catalog barcode">
          <input {...textEntryProps("identifier")} autoComplete="off" maxLength={200} value={draft.barcode} onChange={(event) => update("barcode", event.target.value)} disabled={readOnly || busy || !fieldIsEditable(part, "barcode")} />
        </FormField> : null}
        <FormField id="inventory-unit" label="Stock unit">
          <UnitOfMeasurePicker uomCode={draft.uomCode} allowedUomCodes={allowedUomCodes} onChange={(value) => update("uomCode", value)} disabled={busy} readOnly={readOnly || !uomEditable} />
        </FormField>
        <FormField id="inventory-tracking-mode" label="Tracking" error={errors.trackingMode} required>
          <Dropdown value={draft.trackingMode} onChange={(event) => update("trackingMode", event.target.value)} disabled={readOnly || busy || trackingModeLocked || !fieldIsEditable(part, "trackingMode")}>
            <option value="">Choose tracking</option>
            <option value="quantity">Quantity</option>
            <option value="serialized">Serialized</option>
            <option value="measured_bulk">Measured or bulk</option>
            <option value="no_stock">No stock — service or non-inventory item</option>
          </Dropdown>
        </FormField>
      </div>
      <PartCompatibilityChecklist
        key={part.catalogPartId}
        catalogPartId={part.catalogPartId}
        companyId={part.companyId}
        saved={savedCompatibility}
        selected={compatibilityKeys}
        onChange={setCompatibilityKeys}
        disabled={busy}
        readOnly={readOnly}
      />
      <details className="inventory-part-editor-references">
        <summary><span><strong id="inventory-reference-numbers-title">Reference numbers</strong><small>{draft.referenceNumbers.length ? `${draft.referenceNumbers.length} added` : "Optional"}</small></span></summary>
        <div className="inventory-part-editor-reference-content" aria-labelledby="inventory-reference-numbers-title">
        <header>{canAddReference ? <Button type="button" icon={Plus} onClick={addReference} disabled={busy}>Add reference</Button> : null}</header>
        {draft.referenceNumbers.map((reference, index) => <div className="inventory-part-editor-reference-row" key={reference.id}>
          <FormField id={`inventory-reference-${reference.id}`} label={`Reference number ${index + 1}`} error={errors[`reference-${reference.id}`]}>
            <input {...textEntryProps("identifier")} autoComplete="off" maxLength={200} value={reference.value} onChange={(event) => updateReference(reference.id, event.target.value)} disabled={readOnly || busy || !fieldIsEditable(part, "referenceNumbers")} />
          </FormField>
          {!readOnly ? <IconButton className="inventory-part-editor-remove" icon={MinusCircle} tone="danger" onClick={() => removeReference(reference.id)} disabled={busy || !fieldIsEditable(part, "referenceNumbers")} label={`Remove reference number ${index + 1}`} /> : null}
        </div>)}
        </div>
      </details>
      {!readOnly ? <ActionFooter stickyOnMobile message={busy ? "Saving part details…" : ""}>
        <Button type="button" onClick={reset} disabled={busy || !dirty}>Reset</Button>
        <Button type="submit" variant="primary" disabled={busy || !dirty}>{busy ? "Saving" : "Save"}</Button>
      </ActionFooter> : null}
    </OperationalForm>
  );
}
