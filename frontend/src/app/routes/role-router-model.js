import { installedSerializedUsedParts, normalizeUsedParts, workorderPreviewParts } from "../../components/workorders/used-parts-model.js";
import { resolveMechanicProgressFields } from "../../features/mechanic/progress/mechanic-progress-fields.js";
import { splitSerial } from "../../features/create-workorder/create-workorder-utils.js";
import { canonicalApprovalName, canonicalPreviewTimes } from "../../features/workorder-detail/workorder-handoff.js";
import { canonicalDetailPreviewTemplate } from "../../features/workorder-detail/workorder-preview-template.js";
import { createInitialKnownParts } from "../../features/generator/create-known-parts.js";
import { todayIso } from "../../features/create-workorder/create-workorder-utils.js";
export { vehicleMileage, vehicleModelText } from "../../features/create-workorder/vehicle-lookup-model.js";

const DEFAULT_TEMPLATE = {
  headerTitle: "CHINO YARD WORKORDER",
  brandTop: "PRO TEC",
  brandBottom: "REPAIR",
  warrantyText: "NO WARRANTY ON PARTS SUPPLIED BY CUSTOMER",
  responsibilityText: "Not responsible for loss or damage to vehicle in case of fire, theft or any other cause beyond our control.",
  authorizationText: "I authorize the above repair to be completed along with necessary material(s). I grant you and/or your employees permission to operate the vehicle described herein on street, highways, or elsewhere for the purpose of testing and/or inspection. An express mechanic's lien is hereby acknowledged on above vehicle to secure the amount of repairs thereto.",
};

export function createInitialDraftBaseline(actor) {
  const date = todayIso();
  return {
    locationId: actor.locationIds?.[0] || "",
    workStartDate: date,
    workEndDate: date,
    formData: { ...DEFAULT_TEMPLATE },
  };
}

export function workorderPreviewForm(form, detail) {
  if (!detail) return form;
  const aggregateParts = detail?.modules?.parts?.data?.aggregatePartUsages || detail?.aggregatePartUsages || [];
  return { ...form, parts: workorderPreviewParts(form.parts, installedSerializedUsedParts(detail), aggregateParts.filter((usage) => ["consumed", "installed_pending_approval"].includes(usage.status)).map((usage) => ({
    evidenceId: usage.evidenceId,
    partNo: usage.partNumber,
    qty: String(usage.effectiveQuantity),
    uomCode: usage.uomCode,
    repairOrder: usage.repairOrder || "",
    pendingApproval: usage.status === "installed_pending_approval",
  }))) };
}

export function createInitialWorkorderForm(actor) {
  const date = todayIso();
  return {
    companyName: "",
    customerCompanyName: "",
    customerAccountId: "",
    customerContactId: "",
    customerAddress: "",
    customerContactName: "",
    customerContactEmail: "",
    locationId: actor.locationIds?.[0] || "",
    locationName: "",
    ...DEFAULT_TEMPLATE,
    prefix: "WO-",
    nextNumber: 1,
    digits: 6,
    copies: 1,
    workDate: date,
    workStartDate: date,
    workEndDate: date,
    unitNo: "",
    unitType: "",
    licenseNo: "",
    mileage: "",
    model: "",
    vinNo: "",
    mechanicConcern: "",
    diagnosis: "",
    workPerformed: "",
    laborHours: "",
    laborProduct: null,
    laborPriceSelection: "",
    laborCustomUnitPrice: "",
    mechanicName: actor.role === "mechanic" ? actor.name || "" : "",
    startTime: "",
    endTime: "",
    managerName: "",
    officeNotes: "",
    authorizationClassification: "approval_not_required",
    authorizationExceptionReason: "",
    customerSignature: "",
    authorizedBy: "",
    parts: createInitialKnownParts(),
  };
}

export function resetWorkorderFormForCreate(current, actor, date = todayIso()) {
  return {
    ...current,
    customerCompanyName: "",
    customerAccountId: "",
    customerContactId: "",
    customerAddress: "",
    customerContactName: "",
    customerContactEmail: "",
    unitNo: "",
    unitType: "",
    licenseNo: "",
    mileage: "",
    model: "",
    vinNo: "",
    mechanicConcern: "",
    diagnosis: "",
    workPerformed: "",
    laborHours: "",
    laborTaxKind: "",
    partsTaxKind: "",
    repairTaxConfirmed: false,
    laborProduct: current.laborProduct || null,
    laborPriceSelection: "",
    laborCustomUnitPrice: "",
    mechanicName: actor.role === "mechanic" ? actor.name || "" : "",
    startTime: "",
    endTime: "",
    managerName: "",
    officeNotes: "",
    authorizationClassification: "approval_not_required",
    authorizationExceptionReason: "",
    customerSignature: "",
    authorizedBy: "",
    workDate: date,
    workStartDate: date,
    workEndDate: date,
    parts: createInitialKnownParts(),
    servicePresetApplication: null,
  };
}

export function workorderDraftOwnerId(draft) {
  return draft?.owner?.id || draft?.ownerId || draft?.createdBy?.id || draft?.creator?.id || "";
}

export function createDraftBaselineFromForm(form) {
  return {
    locationId: form.locationId || "",
    workStartDate: form.workStartDate,
    workEndDate: form.workEndDate,
    formData: {
      headerTitle: form.headerTitle,
      brandTop: form.brandTop,
      brandBottom: form.brandBottom,
      warrantyText: form.warrantyText,
      responsibilityText: form.responsibilityText,
      authorizationText: form.authorizationText,
    },
  };
}

export function workorderFormValues({ detail, current, officeLocations }) {
  const workorder = detail.workorder;
  const asset = workorder.asset || {};
  const savedForm = workorder.formData || {};
  const serial = splitSerial(workorder.serial);
  const model = [asset.year, asset.make, asset.model].filter(Boolean).join(" ");
  const savedParts = normalizeUsedParts(savedForm.parts);
  const assignedMechanicName = workorder.mechanics?.map((mechanic) => mechanic.name).filter(Boolean).join(", ")
    || workorder.mechanic?.name
    || (detail.user?.role === "mechanic" ? detail.user.name : "");
  const approvalName = canonicalApprovalName(workorder);
  const mechanicProgressFields = resolveMechanicProgressFields(workorder, savedForm);
  const canonicalPreviewTemplate = canonicalDetailPreviewTemplate(workorder, officeLocations);

  return {
    ...current,
    ...savedForm,
    laborTaxKind: savedForm.laborTaxKind || "",
    partsTaxKind: savedForm.partsTaxKind || "",
    repairTaxConfirmed: savedForm.repairTaxConfirmed === true,
    ...canonicalPreviewTemplate,
    ...serial,
    copies: 1,
    locationId: workorder.locationId || workorder.location?.id || current.locationId,
    companyName: savedForm.customerCompanyName || savedForm.companyName || asset.ownerName || asset.owner_name || "",
    customerCompanyName: savedForm.customerCompanyName || savedForm.companyName || asset.ownerName || asset.owner_name || "",
    unitNo: savedForm.unitNo || asset.unitNo || asset.name || "",
    unitType: savedForm.unitType || asset.unitType || "",
    licenseNo: savedForm.licenseNo || asset.licensePlate || "",
    mileage: savedForm.mileage || (asset.lastOdometerMiles ? String(Math.round(Number(asset.lastOdometerMiles))) : ""),
    model: savedForm.model || model,
    vinNo: savedForm.vinNo || asset.vin || "",
    mechanicConcern: workorder.concern ?? savedForm.mechanicConcern ?? "",
    ...mechanicProgressFields,
    mechanicName: assignedMechanicName || savedForm.mechanicName,
    officeNotes: workorder.officeNotes || savedForm.officeNotes || "",
    managerName: approvalName || savedForm.managerName || "",
    authorizedBy: approvalName || savedForm.authorizedBy || "",
    ...canonicalPreviewTimes(workorder),
    parts: savedParts,
  };
}
