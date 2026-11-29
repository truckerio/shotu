import { useId, useState } from "react";
import { XClose } from "@untitledui/icons";
import { Heading } from "react-aria-components";
import { UnitOfMeasurePicker } from "../../components/forms/UnitOfMeasurePicker.jsx";
import { Dropdown } from "../../components/forms/Dropdown.jsx";
import { Button } from "../../components/ui/Button.jsx";
import { IconButton } from "../../components/ui/IconButton.jsx";
import { ModalFrame } from "../../components/ui/ModalFrame.jsx";
import { api } from "../../lib/api.js";
import { getUnitDefinition, normalizeUomCode } from "../../../../shared/units-of-measure.js";
import { trackingModeForUom, trackingModeLockedForUom } from "./part-identity-editor-model.js";
import "./create-inventory-part-dialog.css";

function initialDraft(defaults) {
  const proposedUnit = normalizeUomCode(defaults.uomCode || "ea");
  const uomCode = getUnitDefinition(proposedUnit) ? proposedUnit : "ea";
  return {
    partNumber: String(defaults.partNumber || "").trim(),
    description: String(defaults.description || "").trim(),
    uomCode,
    trackingMode: trackingModeForUom(uomCode),
    manufacturer: "",
    category: "",
    taxCategoryCode: "",
    referenceNumber: "",
  };
}

export function CreateInventoryPartDialog({ locationId = "", locations = [], defaults = {}, canEditTaxCategoryForLocation = () => false, onClose, onCreated }) {
  const titleId = useId();
  const descriptionId = useId();
  const partNumberId = useId();
  const partNameId = useId();
  const manufacturerId = useId();
  const categoryId = useId();
  const referenceId = useId();
  const locationInputId = useId();
  const [selectedLocationId, setSelectedLocationId] = useState(() => locationId || locations[0]?.id || "");
  const [draft, setDraft] = useState(() => initialDraft(defaults));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const canEditTaxCategory = canEditTaxCategoryForLocation(selectedLocationId) === true;

  function update(field, value) {
    setDraft((current) => field === "uomCode"
      ? { ...current, uomCode: value, trackingMode: trackingModeForUom(value, current.trackingMode) }
      : { ...current, [field]: value });
    setError("");
  }

  async function submit(event) {
    event.preventDefault();
    if (!selectedLocationId || !draft.partNumber.trim() || !draft.description.trim() || !draft.trackingMode) {
      setError("Choose a location, enter the part details, and choose how the part is tracked.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const result = await api("/api/office/inventory/parts", {
        method: "POST",
        body: JSON.stringify({
          locationId: selectedLocationId,
          partNumber: draft.partNumber,
          description: draft.description,
          uomCode: draft.uomCode,
          trackingMode: draft.trackingMode,
          manufacturer: draft.manufacturer,
          category: draft.category,
          ...(canEditTaxCategory ? { taxCategoryCode: draft.taxCategoryCode || null } : {}),
          barcode: "",
          referenceNumbers: draft.referenceNumber.trim() ? [draft.referenceNumber.trim()] : [],
        }),
      });
      await onCreated?.(result.part);
      onClose?.();
    } catch (nextError) {
      setError(nextError.message || "Part could not be created.");
    } finally {
      setBusy(false);
    }
  }

  return <ModalFrame overlayClassName="create-inventory-part-overlay" modalClassName="create-inventory-part-modal" dialogClassName="create-inventory-part-dialog" ariaLabelledBy={titleId} ariaDescribedBy={descriptionId} isDismissable={!busy} onOpenChange={(open) => { if (!open && !busy) onClose?.(); }}>
        <form onSubmit={submit} noValidate>
          <header>
            <div><Heading slot="title" id={titleId}>Create inventory part</Heading><p id={descriptionId}>Available now in local inventory. No quantity or Odoo record will be created.</p></div>
            <IconButton icon={XClose} label="Close create part" onClick={onClose} disabled={busy} />
          </header>
          {error ? <p className="create-inventory-part-error" role="alert" aria-live="assertive">{error}</p> : null}
          <div className="create-inventory-part-fields">
            {!locationId ? <label htmlFor={locationInputId}><span>Location</span><Dropdown id={locationInputId} value={selectedLocationId} onChange={(event) => { setSelectedLocationId(event.target.value); setError(""); }} disabled={busy} required><option value="">Choose location</option>{locations.map((location) => <option value={location.id} key={location.id}>{location.name}</option>)}</Dropdown></label> : null}
            <label htmlFor={partNumberId}><span>Part number</span><input id={partNumberId} autoFocus autoComplete="off" required maxLength={200} value={draft.partNumber} onChange={(event) => update("partNumber", event.target.value)} disabled={busy} /></label>
            <label htmlFor={partNameId}><span>Part name</span><input id={partNameId} autoComplete="off" required maxLength={1000} value={draft.description} onChange={(event) => update("description", event.target.value)} disabled={busy} /></label>
            <div className="create-inventory-part-unit"><span>Stock unit</span><UnitOfMeasurePicker uomCode={draft.uomCode} onChange={(value) => update("uomCode", value)} disabled={busy} /></div>
            <label><span>How do you track this part?</span><Dropdown value={draft.trackingMode} onChange={(event) => update("trackingMode", event.target.value)} disabled={busy || trackingModeLockedForUom(draft.uomCode)} required><option value="">Choose tracking</option><option value="quantity">Quantity — small interchangeable parts</option><option value="serialized">Serialized — one identity per physical unit</option><option value="measured_bulk">Measured or bulk — fluids and divisible material</option><option value="no_stock">No stock — service or non-inventory item</option></Dropdown><small>This applies at every location.</small></label>
          </div>
          <details>
            <summary>Optional details</summary>
            <div className="create-inventory-part-fields">
              {canEditTaxCategory ? <label><span>Tax category</span><Dropdown aria-label="Tax category" value={draft.taxCategoryCode} onChange={(event) => update("taxCategoryCode", event.target.value)} disabled={busy}><option value="">Review before billing</option><option value="replacement_part">Replacement part</option><option value="ordinary_repair_labor">Standard repair labor</option><option value="fabrication_labor">Fabrication labor</option><option value="core_charge">Core charge</option><option value="shop_supply">Shop supply</option><option value="fee">Fee</option><option value="other_review">Other — review</option></Dropdown><small>Used with this location’s saved tax setup.</small></label> : null}
              <label htmlFor={manufacturerId}><span>Manufacturer</span><input id={manufacturerId} autoComplete="off" maxLength={240} value={draft.manufacturer} onChange={(event) => update("manufacturer", event.target.value)} disabled={busy} /></label>
              <label htmlFor={categoryId}><span>Category</span><input id={categoryId} autoComplete="off" maxLength={240} value={draft.category} onChange={(event) => update("category", event.target.value)} disabled={busy} /></label>
              <label htmlFor={referenceId}><span>Odoo or supplier number</span><input id={referenceId} autoComplete="off" maxLength={200} value={draft.referenceNumber} onChange={(event) => update("referenceNumber", event.target.value)} disabled={busy} /><small>A later Odoo sync can match this unique reference.</small></label>
            </div>
          </details>
          <footer><Button type="button" onClick={onClose} disabled={busy}>Cancel</Button><Button type="submit" variant="primary" disabled={busy}>{busy ? "Creating…" : "Create part"}</Button></footer>
        </form>
  </ModalFrame>;
}
