import { FormValidationDialog } from '../../components/forms/FormValidationDialog.jsx';
import { laborProductSelectionPatch } from "../../components/workorders/labor-product-selector-model.js";
import { ServicePresetPicker } from "../../components/workorders/ServicePresetPicker.jsx";
import { OperationalForm } from "../../components/forms/index.js";
import { WorkorderCreateModuleHost } from "../workorder-modules/WorkorderCreateModuleHost.jsx";
import { createWorkorderSummaryErrors } from "./create-workorder-validation.js";
import { createWorkorderUsesQuotation } from "./workorder-draft.js";
import { interfaceText } from "../../i18n/index.js";

export const CREATE_WORKORDER_FORM_ID = "create-workorder-form";

const SERIAL_SELECTION_ERROR = {
  en: "Choose one exact serial number for each countable inventory part.",
  es: "Elige un número de serie exacto para cada pieza de inventario contable.",
  pa: "ਹਰ ਗਿਣਤੀ ਵਾਲੇ ਇਨਵੈਂਟਰੀ ਪਾਰਟ ਲਈ ਇੱਕ ਸਹੀ ਸੀਰੀਅਲ ਨੰਬਰ ਚੁਣੋ।",
};

export function CreateWorkorderForm({
  actorId,
  actorRole,
  assignment,
  busy,
  errors,
  error,
  errorFocusKey,
  errorFocusReady = true,
  form,
  createPricing,
  customerEstimateProjection = null,
  locationLoadState,
  locations,
  locale = "en",
  mapsConfig,
  message,
  mobileSection = "location",
  mobileScrollRef,
  onErrorFocusTarget,
  onAddPart,
  onAssignmentChange,
  onFieldChange,
  onLocationChange,
  onOpenActiveWorkorder,
  onReloadLocations,
  onPartChange,
  onRemovePart,
  onReplacePartSerializedUnits,
  onSubmit,
  onUnitChange,
  onVehicleSelect,
  authorizationSection = null,
  customerControl = null,
  customerDiscountControl = null,
  presentation = "panel",
  sections = [],
  selectedVehicle,
  vehicleLookup,
}) {
  const t = (key) => interfaceText(locale, key);
  const localizedErrors = Object.fromEntries(Object.entries(errors || {}).map(([key, value]) => [
    key,
    key === "parts" && /exact serial/i.test(value)
      ? SERIAL_SELECTION_ERROR[locale] || SERIAL_SELECTION_ERROR.en
      : interfaceText(locale, `create.validation.${key}`) === `create.validation.${key}`
      ? value
      : interfaceText(locale, `create.validation.${key}`),
  ]));
  const summaryErrors = createWorkorderSummaryErrors(localizedErrors);
  const quotation = createWorkorderUsesQuotation(actorRole, form);
  const moduleProps = {
    assignment: { activeSection: mobileSection, assignment, locale, onChange: onAssignmentChange, presentation },
    concern: { activeSection: mobileSection, errors: localizedErrors, form, locale, onChange: onFieldChange, presentation },
    location: {
      activeSection: mobileSection,
      errors: localizedErrors,
      form,
      loadState: locationLoadState,
      locations,
      locale,
      mapsConfig,
      onChange: onLocationChange,
      onReload: onReloadLocations,
      selectedVehicle,
    },
    parts: {
      assetId: selectedVehicle?.id,
      actorId,
      actorRole,
      discountControl: customerDiscountControl,
      historyEnabled: presentation === "one-page",
      activeSection: mobileSection,
      errors: localizedErrors,
      locale,
      laborHours: form.laborHours,
      laborProduct: form.laborProduct,
      laborRepairOrder: form.workPerformed,
      locationId: form.locationId,
      parts: form.parts,
      pricing: createPricing,
      quotation,
      customerEstimateProjection,
      servicePresetControl: ["admin", "office"].includes(actorRole)
        ? <ServicePresetPicker form={form} onFieldChange={onFieldChange} disabled={busy} />
        : null,
      laborPriceSelection: form.laborPriceSelection,
      laborCustomUnitPrice: form.laborCustomUnitPrice,
      onAdd: onAddPart,
      onChange: onPartChange,
      onLaborHoursChange: (value) => onFieldChange("laborHours", value),
      onLaborPriceSelectionChange: (value) => {
        onFieldChange("laborPriceSelection", value);
        onFieldChange("laborCustomUnitPrice", "");
      },
      onLaborCustomUnitPriceChange: (value) => {
        if (quotation) onFieldChange("laborPriceSelection", "selling_price");
        onFieldChange("laborCustomUnitPrice", value);
      },
      onLaborProductChange: presentation === "one-page" ? (value) => Object.entries(laborProductSelectionPatch(form, value)).forEach(([field, next]) => onFieldChange(field, next)) : undefined,
      onLaborRepairOrderChange: (value) => onFieldChange("workPerformed", value),
      onRemove: onRemovePart,
      onReplaceSerializedUnits: onReplacePartSerializedUnits,
    },
    schedule: { activeSection: mobileSection, form, locale, onChange: onFieldChange, presentation },
    unit: { activeSection: mobileSection, actorRole, customerControl, errors: localizedErrors, form, locale, onChange: onFieldChange, onOpenActiveWorkorder, onUnitChange, onVehicleSelect, presentation, selectedVehicle, vehicleLookup },
  };

  return (
    <OperationalForm ref={mobileScrollRef} id={CREATE_WORKORDER_FORM_ID} className="create-workorder-form" data-mobile-section={mobileSection} busy={busy} onSubmit={onSubmit} noValidate>
      <FormValidationDialog errors={summaryErrors} focusKey={errorFocusKey} focusReady={errorFocusReady} onFocusTarget={onErrorFocusTarget} title={t("create.checkDetails")} />
      {message && !summaryErrors.length ? <p className="create-workorder-form-message" role={error ? "alert" : "status"}>{message}</p> : null}
      {authorizationSection}
      <WorkorderCreateModuleHost presentation={presentation} sections={sections} moduleProps={moduleProps} />
    </OperationalForm>
  );
}
