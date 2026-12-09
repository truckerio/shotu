import { WorkorderRepairCostsPanel } from "./WorkorderRepairCostsPanel.jsx";
import { WorkorderFitmentReview } from "./WorkorderFitmentReview.jsx";
import { laborProductSelectionPatch } from "../../../components/workorders/labor-product-selector-model.js";
import { PartRequestsPanel } from "../../../components/workorders/PartRequestsPanel.jsx";
import { SerializedPartsScanner } from "../../../components/workorders/part-requests/SerializedPartsScanner.jsx";
import { ProgressiveWorkorderSection } from "../../../components/workorders/WorkorderObjectPage.jsx";
import { interfaceText } from "../../../i18n/index.js";
import { WORKORDER_MODULE_ACCESS } from "../workorder-module-registry.js";
import { canScanWorkorderParts } from "./workorder-parts-model.js";

export function WorkorderPartsModule({
  access,
  activeWorkorder,
  actorId,
  actorRole,
  detailSection,
  filledPartCount,
  financialFooter = null,
  form,
  isMechanicDetail,
  isOfficeDetail,
  laborLogContent = null,
  locale,
  locationId,
  pendingPartCount,
  presentation = "panel",
  onChanged,
  onRegisterSerializedRepairFlush,
  onLaborHoursChange,
  onTaxFieldChange,
  onLaborRepairOrderChange,
  onPartsChange,
  onSaveParts,
  onSelect,
}) {
  const canScanSerializedParts = canScanWorkorderParts(activeWorkorder, isMechanicDetail, actorId);
  const partsVisible = access && access !== WORKORDER_MODULE_ACCESS.HIDDEN;
  if (!partsVisible && !canScanSerializedParts) return null;
  const t = (key) => interfaceText(locale, key);
  function renderPartsPanel(serializedParts = null) {
    if (!partsVisible) return null;
    return (
      <PartRequestsPanel
        key={activeWorkorder.workorder.id}
        actorId={actorId}
        financialFooter={financialFooter}
        presentation={presentation}
        role={isMechanicDetail || actorRole === "mechanic" ? "mechanic" : isOfficeDetail ? "office" : actorRole || "read"}
        detail={activeWorkorder}
        parts={form.parts}
        laborHours={form.laborHours || ""}
        laborProduct={form.laborProduct || null}
        locationId={locationId || activeWorkorder.workorder.locationId || activeWorkorder.workorder.location?.id || ""}
        laborRepairOrder={form.workPerformed || ""}
        laborRepairOrderDisabled={!activeWorkorder.allowedActions?.saveNotes}
        laborLogContent={laborLogContent}
        onLaborHoursChange={onLaborHoursChange}
        onLaborProductChange={value => Object.entries(laborProductSelectionPatch(form, value)).forEach(([field, next]) => onTaxFieldChange(field, next))}
        onLaborRepairOrderChange={onLaborRepairOrderChange}
        onPartsChange={onPartsChange}
        onSaveParts={onSaveParts}
        onChanged={onChanged}
        onRegisterSerializedRepairFlush={onRegisterSerializedRepairFlush}
        serializedParts={serializedParts}
        locale={locale}
      />
    );
  }
  return (
    <ProgressiveWorkorderSection
      id="parts"
      showTitle={presentation!=="one-page"}
      title={isMechanicDetail ? t("detail.parts") : "Parts"}
      summary={partsVisible
        ? (pendingPartCount
          ? `${pendingPartCount} ${isMechanicDetail ? t("parts.awaitingAction") : "awaiting action"}`
          : `${filledPartCount} ${isMechanicDetail ? t("parts.recorded") : "recorded"}`)
        : "Scan exact serialized parts"}
      activeSection={detailSection}
      onSelect={onSelect}
      attention={partsVisible && pendingPartCount > 0}
      displayMode="panel"
    >
      <div id={isMechanicDetail ? "mechanic-parts-section" : undefined}>
        {partsVisible && !isMechanicDetail && (isOfficeDetail || ["office", "admin"].includes(actorRole))
          && ["closed", "odoo_entered"].includes(activeWorkorder.workorder.status) ? (
          <WorkorderFitmentReview key={activeWorkorder.workorder.id} workorderId={activeWorkorder.workorder.id} />
        ) : null}
        {partsVisible && !isMechanicDetail && (isOfficeDetail || ["office", "admin"].includes(actorRole))
          && ["closed", "odoo_entered"].includes(activeWorkorder.workorder.status) ? (
          <WorkorderRepairCostsPanel key={`repair-costs:${activeWorkorder.workorder.id}`} workorderId={activeWorkorder.workorder.id} />
        ) : null}
        {activeWorkorder.workorder.formData?.servicePresetApplication ? <details><summary>Service preset used: {activeWorkorder.workorder.formData.servicePresetApplication.label}</summary><p>{activeWorkorder.workorder.formData.servicePresetApplication.instructions}</p></details> : null}
        {canScanSerializedParts ? (
          <SerializedPartsScanner
            key={`scanner:${activeWorkorder.workorder.id}`}
            workorderId={activeWorkorder.workorder.id}
            actorId={actorId}
            onChanged={onChanged}
            locale={locale}
          >
            {partsVisible ? renderPartsPanel : null}
          </SerializedPartsScanner>
        ) : renderPartsPanel()}
      </div>
    </ProgressiveWorkorderSection>
  );
}
