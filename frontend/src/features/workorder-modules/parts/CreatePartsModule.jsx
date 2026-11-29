import { Plus, Trash01 } from "@untitledui/icons";
import { useEffect, useRef, useState } from "react";
import { QuantityUnitInput } from "../../../components/forms/index.js";
import { formatQuantityUnit } from "../../../components/forms/quantity-unit-model.js";
import { textEntryProps } from "../../../components/forms/text-entry-policy.js";
import { quantityAfterCatalogSelection, repairOrderAfterCatalogSelection } from "../../../components/workorders/part-requests/catalog-parts-model.js";
import { PartCatalogCombobox } from "../../../components/workorders/part-requests/PartCatalogCombobox.jsx";
import { PartRepairOrderField } from "../../../components/workorders/part-requests/PartRepairOrderField.jsx";
import { LaborProductSelector } from "../../../components/workorders/LaborProductSelector.jsx";
import { WorkorderPricingFooter } from "../../../components/workorders/WorkorderPricingFooter.jsx";
import {
  usedPartQuantityAfterPartNumberChange,
} from "../../../components/workorders/used-parts-model.js";
import { ProgressiveWorkorderSection } from "../../../components/workorders/WorkorderObjectPage.jsx";
import { SectionHelpDisclosure } from "../../../components/workorders/SectionHelpDisclosure.jsx";
import {
  WORKORDER_PARTS_COLUMNS,
  WorkorderPartsActions,
  WorkorderPartsRow,
} from "../../../components/workorders/WorkorderPartsTable.jsx";
import { WorkorderPartsEntryTable } from "../../../components/workorders/WorkorderPartsEntryTable.jsx";
import { Button } from "../../../components/ui/Button.jsx";
import { IconButton } from "../../../components/ui/IconButton.jsx";
import { useMediaQuery } from "../../../hooks/useMediaQuery.js";
import { DEFAULT_UOM_CODE } from "../../../../../shared/units-of-measure.js";
import { laborProductLabel } from "../../../../../shared/labor-product.js";
import { interfaceText } from "../../../i18n/index.js";
import { createPartPreviewsBySourceIndex } from "../../create-workorder/create-workorder-pricing.js";
import {
  catalogPartRequiresSerializedUnits,
  catalogPartRequiresSourcePosition,
  createPartHasContent,
  createPartRequiresSerializedUnits,
  createPartRenderIndexes,
  filledCreatePartIndexes,
  firstBlankCreatePartIndex,
  invalidCreatePartIndex,
  serializedUnitIdsOutsidePart,
  serializedUnitSlots,
} from "./create-parts-model.js";
import { CreatePartScanner } from "./CreatePartScanner.jsx";
import { CreateSerializedUnitPicker } from "./CreateSerializedUnitPicker.jsx";
import { CreateStockDropdown } from "./CreateStockDropdown.jsx";
import { CreateLaborPriceCell, CreatePartPriceCell } from "./CreateWorkorderPriceCell.jsx";
import "./create-parts-module.css";

const COMPACT_PARTS_QUERY = "(max-width: 700px)";

const SERIAL_LABEL = { en: "Serial", es: "Serie", pa: "ਸੀਰੀਅਲ" };

function serializedPartSummary(part, locale = "en") {
  const serials = [...new Set((Array.isArray(part?.serializedSerialNumbers) ? part.serializedSerialNumbers : [])
    .map((serial) => String(serial || "").trim())
    .filter(Boolean))];
  return serials.length ? `${SERIAL_LABEL[locale] || SERIAL_LABEL.en}: ${serials.join(", ")}` : "";
}

function partHasExactInventorySource(part) {
  if (!part?.catalogPartId || part.purchaseRequested === true) return false;
  if (part.trackingMode === "no_stock") return true;
  if (createPartRequiresSerializedUnits(part)) return Array.isArray(part.serializedUnitIds) && part.serializedUnitIds.length > 0;
  if (catalogPartRequiresSourcePosition(part)) return Boolean(part.sourcePositionId);
  return false;
}

function catalogPartSelection(part, catalogPart, quotation) {
  const serializationRequired = catalogPartRequiresSerializedUnits(catalogPart);
  return {
    catalogPartId: catalogPart.id,
    servicePresetSource: null,
    quoteLineId: part.catalogPartId === catalogPart.id && part.quoteLineId ? part.quoteLineId : crypto.randomUUID(),
    partNo: catalogPart.partNumber,
    qty: serializationRequired && !quotation ? "" : quantityAfterCatalogSelection(part.qty, part.uomCode, catalogPart.uomCode),
    uomCode: catalogPart.uomCode || part.uomCode,
    repairOrder: repairOrderAfterCatalogSelection(part.repairOrder, catalogPart, part.catalogPartId),
    serializationRequired,
    trackingMode: catalogPart.trackingMode || null,
    sourcePositionId: null,
    sourcePositionPath: "",
    serializedUnitIds: [],
    serializedSerialNumbers: [],
    priceSelection: "",
    customUnitPrice: "",
  };
}

function SerializedSelectionDropdown({ canViewPrices, loadPricingPreview, active, excludedUnitIds, index, locationId, locale, maxSelected, onCommit, onPartChange, onClose, part }) {
  if (part.trackingMode === "no_stock") return null;
  if (!createPartRequiresSerializedUnits(part)) return active && part.catalogPartId
    ? <CreateStockDropdown canViewPrices={canViewPrices} loadPricingPreview={loadPricingPreview} locationId={locationId} part={part} onChange={(patch) => onPartChange(index, patch)} onClose={onClose} /> : null;
  return (
    <>
      {serializedPartSummary(part, locale) ? <small className="create-part-serial-summary">{serializedPartSummary(part, locale)}</small> : null}
      <CreateSerializedUnitPicker
        canViewPrices={canViewPrices}
        loadPricingPreview={loadPricingPreview}
        excludedUnitIds={excludedUnitIds}
        locationId={locationId}
        locale={locale}
        maxSelected={maxSelected}
        onClose={onClose}
        onSelectionChange={(selection) => onCommit(index, selection)}
        open={active}
        part={part}
      />
    </>
  );
}

function LegacyCreatePartsEditor({
  assetId,
  historyEnabled = false,
  quotation,
  errors,
  laborHours,
  laborLabel,
  laborProduct,
  laborRepairOrder,
  laborPriceSelection,
  laborCustomUnitPrice,
  locale,
  locationId,
  onAdd,
  onChange,
  onLaborHoursChange,
  onLaborProductChange,
  onLaborRepairOrderChange,
  onLaborPriceSelectionChange,
  onLaborCustomUnitPriceChange,
  onRemove,
  onOpenSerialPicker,
  onReplaceSerializedUnits,
  parts = [],
  pricing,
  partPreviews,
  serialPickerIndex,
  t,
}) {
  const canViewPrices = pricing?.enabled === true;
  const laborUomCode = laborProduct?.uomCode === "ea" ? "ea" : "hr";
  return (
    <div className="create-known-parts-content workorder-parts-surface">
      {errors?.parts ? <p className="operational-form-field-error" role="alert">{errors.parts}</p> : null}
      <WorkorderPartsEntryTable
        id="create-known-parts-editor"
        tabIndex={-1}
        showPrice={canViewPrices}
        labels={{
          [WORKORDER_PARTS_COLUMNS.PRODUCT]: t("create.parts.part"),
          [WORKORDER_PARTS_COLUMNS.QUANTITY_UOM]: t("parts.quantityUnit"),
          [WORKORDER_PARTS_COLUMNS.REPAIR_ORDER]: t("create.parts.repairOrder"),
          [WORKORDER_PARTS_COLUMNS.PRICE]: "Price",
        }}
        laborAction={<IconButton className="create-part-remove-icon" icon={Trash01} tone="danger" label="Remove labor selection" onClick={() => onLaborProductChange?.(null)} disabled={!onLaborProductChange || !laborProduct} />}
        laborProduct={<div className="operational-part-labor-name">{onLaborProductChange
            ? <LaborProductSelector canViewPrices={canViewPrices} locationId={locationId} value={laborProduct} onChange={onLaborProductChange} locale={locale} />
            : <strong>{laborLabel}</strong>}</div>}
        laborQuantity={<QuantityUnitInput
            id="create-workorder-labor-hours"
            quantity={laborHours}
            uomCode={laborUomCode}
            onValueChange={({ quantity }) => onLaborHoursChange(quantity)}
            quantityLabel={laborUomCode === "ea" ? "Service quantity" : t("create.parts.laborHours")}
            unitLabel={t("create.parts.unit")}
            locale={locale}
            unitReadOnly
            compact
            max={9999}
          />}
        laborRepair={<input
            {...textEntryProps("narrative")}
            className="operational-part-labor-repair"
            value={laborRepairOrder}
            onChange={(event) => onLaborRepairOrderChange(event.target.value)}
            aria-label={t("create.parts.repairWork")}
            placeholder={t("create.parts.repairWork")}
          />}
        laborPrice={canViewPrices ? <CreateLaborPriceCell
            quotation={quotation}
            productId={laborProduct?.productId} locationId={locationId} laborLabel={laborLabel} onRatesSaved={pricing?.refresh}
            uomCode={laborUomCode}
            selection={laborPriceSelection}
            customUnitPrice={laborCustomUnitPrice}
            preview={pricing?.preview?.labor}
            previewStatus={pricing?.status}
            onChange={onLaborPriceSelectionChange}
            onCustomUnitPriceChange={onLaborCustomUnitPriceChange}
          /> : null}
      >
        {parts.map((part, index) => (
          <WorkorderPartsRow key={index}>
            <strong>{index + 2}</strong>
            <div className="create-part-identity-field"><PartCatalogCombobox
              locationId={locationId}
              assetId={assetId}
            purpose="workorder_assignment"
              value={part.partNo}
              onChange={(value) => onChange(index, {
                catalogPartId: null,
                servicePresetSource: null,
                quoteLineId: null,
                partNo: value,
                qty: part.catalogPartId
                ? quantityAfterCatalogSelection(part.qty, part.uomCode, DEFAULT_UOM_CODE)
                : usedPartQuantityAfterPartNumberChange(part, value),
              uomCode: part.catalogPartId ? DEFAULT_UOM_CODE : part.uomCode,
                serializationRequired: false,
                serializedUnitIds: [],
                serializedSerialNumbers: [],
                trackingMode: null,
                sourcePositionId: null,
                sourcePositionPath: "",
                priceSelection: "",
                customUnitPrice: "",
              })}
              onSelect={(catalogPart) => {
                onChange(index, catalogPartSelection(part, catalogPart, quotation));
                if (!quotation && catalogPart.trackingMode !== "no_stock") onOpenSerialPicker(index);
              }}
              onSelectedValueClose={() => onOpenSerialPicker(-1)}
              onSelectedValueOpen={part.catalogPartId && part.trackingMode !== "no_stock" ? () => onOpenSerialPicker(index) : undefined}
              selectedValueOpen={part.trackingMode !== "no_stock" && serialPickerIndex === index}
              label=""
              inputAriaLabel={`${t("create.parts.partNumber")} ${index + 1}`}
              placeholder={t("create.parts.numberOrDescription")}
              inputPolicy="identifier"
              locale={locale}
            /><SerializedSelectionDropdown
              canViewPrices={canViewPrices}
              loadPricingPreview={(patch) => pricing?.previewPartSelection?.(part, patch)}
              active={serialPickerIndex === index}
              excludedUnitIds={serializedUnitIdsOutsidePart(parts, index)}
              index={index}
              locationId={locationId}
              locale={locale}
              maxSelected={serializedUnitSlots(parts, index)}
              onCommit={onReplaceSerializedUnits}
              onPartChange={onChange}
              onClose={() => onOpenSerialPicker(-1)}
              part={part}
            /></div>
            <QuantityUnitInput id={`known-part-quantity-${index}`} quantity={part.qty} uomCode={part.uomCode} onQuantityChange={(value) => onChange(index, { qty: value, serializedUnitIds: [], serializedSerialNumbers: [], sourcePositionId: null, sourcePositionPath: "", priceSelection: "", customUnitPrice: "" })} quantityLabel={`${t("create.parts.quantity")} ${index + 1}`} unitLabel={`${t("create.parts.unit")} ${index + 1}`} locale={locale} quantityReadOnly={!quotation && createPartRequiresSerializedUnits(part)} unitReadOnly compact />
            <PartRepairOrderField
              historyEnabled={historyEnabled}
              locationId={locationId}
              catalogPartId={part.catalogPartId}
              partNumber={part.partNo}
              currentRepairOrder={part.repairOrder}
              onApply={(text) => onChange(index, "repairOrder", text)}
              locale={locale}
            >
              <input {...textEntryProps("narrative")} value={part.repairOrder} onChange={(event) => onChange(index, "repairOrder", event.target.value)} aria-label={`${t("create.parts.repairOrder")} ${index + 1}`} placeholder={t("create.parts.repairOrder")} />
            </PartRepairOrderField>
            {canViewPrices ? <CreatePartPriceCell
              catalogPartId={part.catalogPartId} partLabel={part.partNo} locationId={locationId} uomCode={part.uomCode} onRatesSaved={pricing?.refresh}
              customUnitPrice={part.customUnitPrice}
              eligible={quotation ? Boolean(part.catalogPartId) : partHasExactInventorySource(part)}
              trackingMode={part.trackingMode}
              quotation={quotation}
              selection={part.priceSelection}
              preview={partPreviews.get(index)}
              previewStatus={pricing?.status}
              onChange={(selection) => onChange(index, { priceSelection: selection, customUnitPrice: "" })}
              onCustomUnitPriceChange={(customUnitPrice) => onChange(index, quotation ? { priceSelection: "selling_price", customUnitPrice } : { customUnitPrice })}
            /> : null}
            <IconButton className="create-part-remove-icon" icon={Trash01} tone="danger" onClick={() => onRemove(index)} disabled={parts.length <= 1} label={`${t("create.parts.remove")} ${t("create.parts.partNumber")} ${index + 1}`} title={t("create.parts.remove")} />
          </WorkorderPartsRow>
        ))}
      </WorkorderPartsEntryTable>
      <WorkorderPartsActions className="create-parts-actions">
        <Button type="button" className="create-parts-compact-action" variant="secondary" icon={Plus} onClick={() => onAdd()} disabled={parts.length >= 18}>
          {t("parts.addPart")}
        </Button>
      </WorkorderPartsActions>
    </div>
  );
}

export function CreatePartsModule({
  assetId,
  actorId,
  actorRole,
  customerEstimateProjection = null,
  servicePresetControl = null,
  discountControl = null,
  historyEnabled = false,
  access,
  activeSection,
  errors,
  laborHours = "",
  laborProduct = null,
  laborRepairOrder = "",
  laborPriceSelection = "",
  laborCustomUnitPrice = "",
  locationId,
  locale = "en",
  parts = [],
  pricing,
  quotation = false,
  onAdd,
  onChange,
  onLaborHoursChange,
  onLaborProductChange,
  onLaborRepairOrderChange,
  onLaborPriceSelectionChange,
  onLaborCustomUnitPriceChange,
  onRemove,
  onReplaceSerializedUnits,
}) {
  const compactLayout = useMediaQuery(COMPACT_PARTS_QUERY);
  const rootRef = useRef(null);
  const summaryRefs = useRef({});
  const pendingReturnFocusRef = useRef(null);
  const previousLocationRef = useRef(locationId);
  const [editingPartIndex, setEditingPartIndex] = useState(-1);
  const [laborOpen, setLaborOpen] = useState(false);
  const [serialPickerIndex, setSerialPickerIndex] = useState(-1);
  const [requestMessage,setRequestMessage]=useState('');
  const requestPartButton=['office','admin'].includes(actorRole)?<Button type="button" className="create-parts-compact-action" icon={Plus} disabled={!locationId} title={!locationId?'Choose a work order location first':undefined} onClick={()=>{
    const index=parts.findIndex(part=>String(part.partNo||'').trim()&&!part.catalogPartId);
    if(index<0){setRequestMessage('Enter the missing part and quantity first.');startAddingPart();return;}
    onChange(index,{purchaseRequested:true,sourcePositionId:null,sourcePositionPath:'',serializedUnitIds:[],serializedSerialNumbers:[],priceSelection:"",customUnitPrice:""});
    setRequestMessage(`${parts[index].partNo}: Part request will be created when this Workorder is saved.`);
  }}>Request part</Button>:null;

  const t = (key) => interfaceText(locale, key);
  const configuredLaborLabel = laborProductLabel(laborProduct);
  const laborUomCode = laborProduct?.uomCode === "ea" ? "ea" : "hr";
  const laborLabel = configuredLaborLabel === "Labor hours" && !laborProduct?.code
    ? t("create.parts.laborHours")
    : configuredLaborLabel;
  const filledIndexes = filledCreatePartIndexes(parts);
  const firstBlankIndex = firstBlankCreatePartIndex(parts);
  const renderIndexes = createPartRenderIndexes(parts, editingPartIndex);
  const hasLabor = Boolean(String(laborHours || "").trim() || String(laborRepairOrder || "").trim());
  const canAddPart = parts.length < 18 || firstBlankIndex >= 0;
  const canViewPrices = pricing?.enabled === true;
  const partPreviews = createPartPreviewsBySourceIndex(parts, pricing?.preview);

  useEffect(() => {
    if (previousLocationRef.current === locationId) return;
    previousLocationRef.current = locationId;
    parts.forEach((part, index) => {
      if (part.serializedUnitIds?.length) {
        onChange(index, { qty: "", serializedUnitIds: [], serializedSerialNumbers: [], priceSelection: "", customUnitPrice: "" });
      }
      if (part.sourcePositionId) onChange(index, { sourcePositionId: null, sourcePositionPath: "", priceSelection: "", customUnitPrice: "" });
    });
    setSerialPickerIndex(-1);
  }, [locationId, onChange, parts]);

  useEffect(() => {
    if (!compactLayout || !errors?.parts) return;
    const invalidIndex = invalidCreatePartIndex(parts, { requiresExactStock: !quotation });
    if (invalidIndex >= 0) {
      setLaborOpen(false);
      setEditingPartIndex(invalidIndex);
    }
  }, [compactLayout, errors?.parts, parts, quotation]);

  useEffect(() => {
    if (!compactLayout || editingPartIndex < 0 || editingPartIndex >= parts.length) return undefined;
    const frame = window.requestAnimationFrame(() => {
      rootRef.current
        ?.querySelector(`[data-part-editor-index="${editingPartIndex}"] .part-catalog-field input`)
        ?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [compactLayout, editingPartIndex, parts.length]);

  useEffect(() => {
    if (editingPartIndex >= 0 || pendingReturnFocusRef.current === null) return;
    const targetIndex = pendingReturnFocusRef.current;
    pendingReturnFocusRef.current = null;
    const frame = window.requestAnimationFrame(() => {
      const addButton = rootRef.current?.querySelector(".create-parts-add-button");
      if (targetIndex === "add") addButton?.focus();
      else (summaryRefs.current[targetIndex] || addButton)?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [editingPartIndex, parts]);

  function startAddingPart() {
    const targetIndex = firstBlankIndex >= 0 ? firstBlankIndex : parts.length;
    if (targetIndex >= 18) return;
    if (firstBlankIndex < 0) onAdd();
    setLaborOpen(false);
    setEditingPartIndex(targetIndex);
  }

  function finishEditingPart(index) {
    if (!quotation && catalogPartRequiresSourcePosition(parts[index]) && !parts[index].sourcePositionId) {
      setSerialPickerIndex(index);
      return;
    }
    pendingReturnFocusRef.current = createPartHasContent(parts[index]) ? index : "add";
    setEditingPartIndex(-1);
  }

  function removePart(index) {
    if (parts.length <= 1) {
      onChange(index, {
        catalogPartId: null,
        servicePresetSource: null,
        quoteLineId: null,
        partNo: "",
        qty: "",
        repairOrder: "",
        serializationRequired: false,
        serializedUnitIds: [],
        serializedSerialNumbers: [],
        trackingMode: null,
        sourcePositionId: null,
        sourcePositionPath: "",
        priceSelection: "",
        customUnitPrice: "",
      });
    } else {
      onRemove(index);
    }
    pendingReturnFocusRef.current = "add";
    setEditingPartIndex(-1);
  }

  function addScannedPart(unit) {
    const targetIndex = firstBlankIndex >= 0 ? firstBlankIndex : parts.length;
    onAdd({
      catalogPartId: unit.catalogPartId,
      partNo: unit.partNumber,
      qty: "1",
      uomCode: unit.uomCode,
      repairOrder: repairOrderAfterCatalogSelection("", unit),
      serializedUnitIds: [unit.id],
      serializedSerialNumbers: [unit.serialNumber],
      serializationRequired: true,
    });
    setLaborOpen(false);
    setEditingPartIndex(targetIndex);
  }

  function addScannedPartFromHeader(unit) {
    if (compactLayout) {
      addScannedPart(unit);
      return;
    }
    onAdd({
      catalogPartId: unit.catalogPartId,
      partNo: unit.partNumber,
      qty: "1",
      uomCode: unit.uomCode,
      repairOrder: repairOrderAfterCatalogSelection("", unit),
      serializedUnitIds: [unit.id],
      serializedSerialNumbers: [unit.serialNumber],
      serializationRequired: true,
    });
  }

  function renderCompactPart(part, index, ordinal) {
    if (editingPartIndex !== index) {
      const quantity = String(part.qty || "").trim()
        ? formatQuantityUnit(part.qty, part.uomCode)
        : t("create.parts.quantityMissing");
      const serialSummary = serializedPartSummary(part, locale);
      const sourceSummary = catalogPartRequiresSourcePosition(part) ? String(part.sourcePositionPath || "").trim() : "";
      return (
        <button
          className="create-part-summary"
          key={index}
          type="button"
          onClick={() => {
            setLaborOpen(false);
            setEditingPartIndex(index);
          }}
          ref={(element) => { summaryRefs.current[index] = element; }}
          aria-label={`${t("create.parts.edit")} ${part.partNo || `${t("create.parts.part")} ${ordinal}`}`}
        >
          <span className="create-part-summary-main">
            <strong>{part.partNo || `${t("create.parts.part")} ${ordinal}`}</strong>
            <small>{[quantity, serialSummary, sourceSummary].filter(Boolean).join(" · ")}</small>
          </span>
          <span className={`create-part-summary-repair ${part.repairOrder ? "" : "is-missing"}`.trim()}>
            {part.repairOrder || t("create.parts.repairOrderMissing")}
          </span>
          <span className="create-part-summary-edit">{t("create.parts.edit")}</span>
        </button>
      );
    }

    return (
      <article className="create-part-editor operational-part-row" data-part-editor-index={index} key={index}>
        <header className="create-part-editor-header">
          <div>
            <span>{t("create.parts.approvedPart")}</span>
            <strong>{t("create.parts.part")} {ordinal}</strong>
          </div>
        </header>
        <div className="create-part-editor-fields">
          <div className="create-part-identity-field"><PartCatalogCombobox
            locationId={locationId}
            assetId={assetId}
            purpose="workorder_assignment"
            value={part.partNo}
            onChange={(value) => onChange(index, {
              catalogPartId: null,
              servicePresetSource: null,
              quoteLineId: null,
              partNo: value,
              qty: part.catalogPartId
                ? quantityAfterCatalogSelection(part.qty, part.uomCode, DEFAULT_UOM_CODE)
                : usedPartQuantityAfterPartNumberChange(part, value),
              uomCode: part.catalogPartId ? DEFAULT_UOM_CODE : part.uomCode,
              serializationRequired: false,
              serializedUnitIds: [],
              serializedSerialNumbers: [],
              trackingMode: null,
              sourcePositionId: null,
              sourcePositionPath: "",
              priceSelection: "",
              customUnitPrice: "",
            })}
            onSelect={(catalogPart) => {
              onChange(index, catalogPartSelection(part, catalogPart, quotation));
              if (!quotation && catalogPart.trackingMode !== "no_stock") setSerialPickerIndex(index);
            }}
            onSelectedValueClose={() => setSerialPickerIndex(-1)}
            onSelectedValueOpen={part.catalogPartId && part.trackingMode !== "no_stock" ? () => setSerialPickerIndex(index) : undefined}
            selectedValueOpen={part.trackingMode !== "no_stock" && serialPickerIndex === index}
            label={t("create.parts.numberOrDescription")}
            inputAriaLabel={`${t("create.parts.partNumber")} ${ordinal}`}
            placeholder={t("create.parts.numberOrDescription")}
            inputPolicy="identifier"
            locale={locale}
          /><SerializedSelectionDropdown
            canViewPrices={canViewPrices}
            loadPricingPreview={(patch) => pricing?.previewPartSelection?.(part, patch)}
            active={serialPickerIndex === index}
            excludedUnitIds={serializedUnitIdsOutsidePart(parts, index)}
            index={index}
            locationId={locationId}
            locale={locale}
            maxSelected={serializedUnitSlots(parts, index)}
            onCommit={onReplaceSerializedUnits}
            onPartChange={onChange}
            onClose={() => setSerialPickerIndex(-1)}
            part={part}
          /></div>
          <QuantityUnitInput
            id={`known-part-quantity-${index}`}
            quantity={part.qty}
            uomCode={part.uomCode}
            onQuantityChange={(value) => onChange(index, { qty: value, serializedUnitIds: [], serializedSerialNumbers: [], sourcePositionId: null, sourcePositionPath: "", priceSelection: "", customUnitPrice: "" })}
            quantityLabel={t("create.parts.quantity")}
            unitLabel={t("create.parts.unit")}
            locale={locale}
            quantityReadOnly={!quotation && createPartRequiresSerializedUnits(part)}
            unitReadOnly
          />
          <div className="create-part-repair-field">
            <span>{t("create.parts.repairOrder")}</span>
            <PartRepairOrderField
              historyEnabled={historyEnabled}
              locationId={locationId}
              catalogPartId={part.catalogPartId}
              partNumber={part.partNo}
              currentRepairOrder={part.repairOrder}
              onApply={(text) => onChange(index, "repairOrder", text)}
              locale={locale}
            >
            <input
              {...textEntryProps("identifier")}
              value={part.repairOrder}
              onChange={(event) => onChange(index, "repairOrder", event.target.value)}
              aria-label={`${t("create.parts.repairOrder")} ${ordinal}`}
              placeholder={t("create.parts.repairOrder")}
            />
            </PartRepairOrderField>
          </div>
          {canViewPrices ? <CreatePartPriceCell
              catalogPartId={part.catalogPartId} partLabel={part.partNo} locationId={locationId} uomCode={part.uomCode} onRatesSaved={pricing?.refresh}
            customUnitPrice={part.customUnitPrice}
            eligible={quotation ? Boolean(part.catalogPartId) : partHasExactInventorySource(part)}
            trackingMode={part.trackingMode}
            quotation={quotation}
            selection={part.priceSelection}
            preview={partPreviews.get(index)}
            previewStatus={pricing?.status}
            onChange={(selection) => onChange(index, { priceSelection: selection, customUnitPrice: "" })}
            onCustomUnitPriceChange={(customUnitPrice) => onChange(index, quotation ? { priceSelection: "selling_price", customUnitPrice } : { customUnitPrice })}
          /> : null}
        </div>
        <footer className="create-part-editor-actions">
          <Button type="button" variant="primary" onClick={() => finishEditingPart(index)}>{t("common.done")}</Button>
          {createPartHasContent(part) ? (
            <IconButton className="create-part-remove create-part-remove-icon" icon={Trash01} tone="danger" onClick={() => removePart(index)} label={`${t("create.parts.remove")} ${t("create.parts.partNumber")} ${index + 1}`} title={t("create.parts.remove")} />
          ) : null}
        </footer>
      </article>
    );
  }

  if (!access) return null;

  const partsHelp = (
    <SectionHelpDisclosure label={t("create.parts.summary")}>
      <p>{t("create.parts.summary")}</p>
      <p>{t("create.parts.laborHelp")}</p>
      <p>{t("create.parts.noPartsHelp")}</p>
      <p>{t("create.parts.scanDraftHelp")}</p>
    </SectionHelpDisclosure>
  );
  const partsHeaderActions = (
    <div className="create-parts-header-actions">
      {requestPartButton}
      <CreatePartScanner
        disabled={!canAddPart}
        locationId={locationId}
        locale={locale}
        onScanned={addScannedPartFromHeader}
      />
      {partsHelp}
    </div>
  );

  return (
    <ProgressiveWorkorderSection id="parts" className="create-parts-card" title={t("create.parts.title")} headerAction={partsHeaderActions} activeSection={activeSection} onSelect={() => {}} displayMode="panel" keepMounted>
      {servicePresetControl}
      {compactLayout ? (
        <div className="create-known-parts-content create-parts-compact" id="create-known-parts-editor" ref={rootRef} tabIndex={-1}>
          {errors?.parts ? <p className="operational-form-field-error" role="alert">{errors.parts}</p> : null}

          <section className="create-parts-group" aria-labelledby="create-parts-labor-title">
            <div className="create-parts-group-heading">
              <div>
                <h3 id="create-parts-labor-title">{t("create.parts.laborAndWork")}</h3>
              </div>
            </div>
            {laborOpen ? (
              <div className="create-labor-editor">
                <div className="create-labor-editor-header">
                  <strong>{laborLabel}</strong>
                  <IconButton icon={Trash01} tone="danger" label="Remove labor selection" onClick={() => onLaborProductChange?.(null)} disabled={!onLaborProductChange || !laborProduct} />
                  <button type="button" onClick={() => setLaborOpen(false)}>{t("common.done")}</button>
                </div>
                <div className="create-labor-editor-fields">
                  {onLaborProductChange ? <LaborProductSelector canViewPrices={canViewPrices} locationId={locationId} value={laborProduct} onChange={onLaborProductChange} locale={locale} /> : null}
                  <QuantityUnitInput
                    id="create-workorder-labor-hours"
                    quantity={laborHours}
                    uomCode={laborUomCode}
                    onValueChange={({ quantity }) => onLaborHoursChange(quantity)}
                    quantityLabel={laborUomCode === "ea" ? "Service quantity" : t("create.parts.laborHours")}
                    unitLabel={t("create.parts.unit")}
                    locale={locale}
                    unitReadOnly
                    max={9999}
                  />
                  <label className="create-part-repair-field">
                    <span>{t("create.parts.repairWork")}</span>
                    <input
                      {...textEntryProps("narrative")}
                      value={laborRepairOrder}
                      onChange={(event) => onLaborRepairOrderChange(event.target.value)}
                      aria-label={t("create.parts.repairWork")}
                      placeholder={t("create.parts.repairWork")}
                    />
                  </label>
                  {canViewPrices ? <CreateLaborPriceCell
                    quotation={quotation}
            productId={laborProduct?.productId} locationId={locationId} laborLabel={laborLabel} onRatesSaved={pricing?.refresh}
                    uomCode={laborUomCode}
                    selection={laborPriceSelection}
                    customUnitPrice={laborCustomUnitPrice}
                    preview={pricing?.preview?.labor}
                    previewStatus={pricing?.status}
                    onChange={onLaborPriceSelectionChange}
                    onCustomUnitPriceChange={onLaborCustomUnitPriceChange}
                  /> : null}
                </div>
              </div>
            ) : (
              <button
                className={`create-labor-summary${hasLabor ? "" : " is-empty"}`}
                type="button"
                aria-expanded={false}
                onClick={() => {
                  setEditingPartIndex(-1);
                  setLaborOpen(true);
                }}
              >
                <span>
                  <strong>{laborLabel}</strong>
                  <small>{hasLabor
                    ? [laborHours ? `${laborHours} ${laborUomCode}` : "", laborRepairOrder].filter(Boolean).join(" · ")
                    : t("create.parts.notEntered")}</small>
                </span>
                <span>{t(hasLabor ? "create.parts.edit" : "create.parts.addLabor")}</span>
              </button>
            )}
          </section>

          <section className={`create-parts-group${renderIndexes.length ? "" : " is-empty"}`} aria-labelledby="create-parts-approved-title">
            <div className="create-parts-group-heading">
              <div>
                <h3 id="create-parts-approved-title">{t("create.parts.approvedParts")}</h3>
              </div>
              <span className="create-parts-count" aria-label={`${filledIndexes.length} ${t("create.parts.approvedParts")}`}>{filledIndexes.length}</span>
            </div>

            {!renderIndexes.length ? (
              <div className="create-parts-empty">
                <strong>{t("create.parts.noParts")}</strong>
              </div>
            ) : (
              <div className="create-parts-list">
                {renderIndexes.map((index, position) => renderCompactPart(parts[index], index, position + 1))}
              </div>
            )}

            <WorkorderPartsActions className="create-parts-actions">
              <Button type="button" className="create-parts-compact-action create-parts-add-button" variant="primary" icon={Plus} onClick={startAddingPart} disabled={!canAddPart}>
                {t("parts.addPart")}
              </Button>
            </WorkorderPartsActions>
          </section>
        </div>
      ) : (
        <LegacyCreatePartsEditor
          assetId={assetId}
          historyEnabled={historyEnabled}
          quotation={quotation}
          errors={errors}
          laborHours={laborHours}
          laborLabel={laborLabel}
          laborProduct={laborProduct}
          laborRepairOrder={laborRepairOrder}
          laborPriceSelection={laborPriceSelection}
          laborCustomUnitPrice={laborCustomUnitPrice}
          locale={locale}
          locationId={locationId}
          onAdd={onAdd}
          onChange={onChange}
          onLaborHoursChange={onLaborHoursChange}
          onLaborProductChange={onLaborProductChange}
          onLaborRepairOrderChange={onLaborRepairOrderChange}
          onLaborPriceSelectionChange={onLaborPriceSelectionChange}
          onLaborCustomUnitPriceChange={onLaborCustomUnitPriceChange}
          onRemove={onRemove}
          onOpenSerialPicker={setSerialPickerIndex}
          onReplaceSerializedUnits={onReplaceSerializedUnits}
          parts={parts}
          pricing={pricing}
          partPreviews={partPreviews}
          serialPickerIndex={serialPickerIndex}
          t={t}
        />
      )}
      {canViewPrices ? <div className="create-pricing-footer-shell">
        {pricing.status === "error" ? <p className="create-pricing-error" role="alert">{pricing.message}</p> : null}
        <WorkorderPricingFooter
          pricing={pricing?.preview?.summary}
          projection={customerEstimateProjection}
          discountControl={discountControl}
          message={pricing.hasPriceableRows && pricing.status !== "ready" && pricing.status !== "error" ? "Updating prices…" : ""}
        />
      </div> : null}
      {requestMessage?<p role="status">{requestMessage}</p>:null}
      {requestPartButton&&!locationId?<p>Choose a location to request a part.</p>:null}
    </ProgressiveWorkorderSection>
  );
}
