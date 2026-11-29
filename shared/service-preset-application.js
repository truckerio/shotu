import { emptyPart } from "./workorder-template.js";

export const SERVICE_PRESET_PART_LIMIT = 18;

function hasPartContent(part) {
  return [part?.catalogPartId, part?.partNo, part?.qty, part?.repairOrder]
    .some((value) => String(value ?? "").trim());
}

function partBelongsToApplication(part, application) {
  return Boolean(application?.applicationId && part.servicePresetSource?.applicationId === application.applicationId
    && part.servicePresetSource.versionId === application.versionId);
}

function laborMatches(productId, quantity, form) {
  return productId === form.laborProduct?.productId && Number(quantity) === Number(form.laborHours);
}

export function reviewServicePreset(form, preset) {
  const previous = form.servicePresetApplication;
  const parts = form.parts || [];
  const keptParts = parts.filter((part) => hasPartContent(part) && !partBelongsToApplication(part, previous));
  const replacedPartCount = parts.filter((part) => hasPartContent(part) && partBelongsToApplication(part, previous)).length;
  const incomingParts = preset.parts || [];
  const duplicateParts = [...new Set(incomingParts
    .filter((part) => keptParts.some((kept) => kept.catalogPartId === part.catalogPartId))
    .map((part) => part.partNo))];
  const ownsCurrentLabor = Boolean(previous?.labor && laborMatches(previous.labor.productId, previous.labor.quantity, form));
  const hasCurrentLabor = Boolean(form.laborProduct || String(form.laborHours || "").trim());
  const replacesManualLabor = Boolean(preset.labor && hasCurrentLabor && !ownsCurrentLabor
    && !laborMatches(preset.labor.product.productId, preset.labor.quantity, form));
  const replacesPreset = Boolean(previous?.versionId && previous.versionId !== preset.versionId);
  return {
    keptParts,
    ownsCurrentLabor,
    replacedPartCount,
    replacesPreset,
    replacesManualLabor,
    duplicateParts,
    needsConfirmation: replacesPreset || replacesManualLabor || duplicateParts.length > 0,
    alreadyApplied: previous?.versionId === preset.versionId,
    overCapacity: keptParts.length + incomingParts.length > SERVICE_PRESET_PART_LIMIT,
  };
}

export function buildServicePresetPatch(form, preset, { applicationId, confirmed = false } = {}) {
  const review = reviewServicePreset(form, preset);
  if (!applicationId || review.alreadyApplied || review.overCapacity || (review.needsConfirmation && !confirmed)) return null;
  const labor = preset.labor;
  const changesLabor = Boolean(labor && !laborMatches(labor.product.productId, labor.quantity, form));
  const application = {
    applicationId,
    versionId: preset.versionId,
    label: preset.label,
    instructions: preset.instructions,
    labor: labor && (changesLabor || review.ownsCurrentLabor) ? { productId: labor.product.productId, quantity: labor.quantity } : null,
  };
  const incomingParts = (preset.parts || []).map((part) => ({
    ...emptyPart(),
    catalogPartId: part.catalogPartId,
    partNo: part.partNo,
    qty: String(part.qty),
    uomCode: part.uomCode,
    trackingMode: part.trackingMode,
    ...(part.trackingMode === "serialized" ? { serializationRequired: true } : {}),
    servicePresetSource: { applicationId, versionId: preset.versionId, presetLineId: part.presetLineId },
    quoteLineId: `${applicationId}:${part.presetLineId}`,
  }));
  const nextParts = [...review.keptParts, ...incomingParts];
  const patch = { servicePresetApplication: application };
  if (incomingParts.length || review.replacedPartCount) {
    patch.parts = nextParts.length ? nextParts : [emptyPart()];
    patch.partsTaxKind = "";
    patch.repairTaxConfirmed = false;
  }
  if (changesLabor || (!labor && review.ownsCurrentLabor)) {
    patch.laborProduct = labor?.product || null;
    patch.laborHours = labor ? String(labor.quantity) : "";
    patch.laborPriceSelection = "";
    patch.laborCustomUnitPrice = "";
  }
  return patch;
}
