import { AuthError, permissionDenied, resourceNotFound } from "../../auth/errors.js";
import { requireActor, requireLocationAccess } from "../../auth/authorize.js";
import { companyRoleScope, requireCompanyRole } from "../../auth/company-role.js";
import { getLocationById } from "../../db/repositories/locations.repo.js";
import { findActiveLocalLaborProduct } from "../../db/repositories/local-labor-products.repo.js";
import {
  archiveServicePreset,
  createServicePreset,
  listPublishedServicePresets,
  listServicePresetVersions,
  publishServicePreset,
  readPublishedServicePreset,
  readServicePresetCatalogParts,
  readServicePresetPublishLocation,
  reviseServicePreset,
  saveServicePresetDraft,
} from "../../db/repositories/service-presets.repo.js";
import { localLaborProductSnapshot, validLaborQuantity } from "../../../../shared/labor-product.js";
import { hasQuantityPrecision } from "../parts/quantity-uom.js";
import { servicePresetDefinitionSchema } from "./service-presets.schemas.js";

const managementRoles = ["admin"];
const selectionRoles = ["office", "admin"];

function requireStandardActor(context) {
  const actor = requireActor(context);
  if (context.sessionMode === "kiosk") throw permissionDenied();
  return actor;
}

function requireAdmin(context, companyId) {
  const actor = requireStandardActor(context);
  requireCompanyRole(context, companyId, managementRoles);
  return actor;
}

async function activeLocation(locationId, companyIds, dependencies) {
  const location = await (dependencies.getLocation || getLocationById)(locationId, companyIds);
  if (!location?.active || location.id !== locationId || !companyIds.includes(location.company_id)) {
    throw resourceNotFound("Location");
  }
  return location;
}

async function selectionLocation(context, locationId, dependencies) {
  requireStandardActor(context);
  const { companyIds } = companyRoleScope(context, selectionRoles);
  if (!companyIds.length) throw permissionDenied();
  const location = await activeLocation(locationId, companyIds, dependencies);
  requireLocationAccess(context, location.id, location.company_id);
  return location;
}

function ineligible(message, code = "SERVICE_PRESET_CATALOG_CHANGED") {
  return new AuthError(422, code, message);
}

async function resolveLines(definition, { companyId, locationId }, dependencies, execute) {
  const labor = definition.labor ? await (dependencies.findLabor || findActiveLocalLaborProduct)({
    productId: definition.labor.productId, companyId, locationId,
  }, execute) : null;
  const product = localLaborProductSnapshot(labor);
  if (definition.labor && (!product || !validLaborQuantity(definition.labor.quantity, product.uomCode))) {
    throw ineligible("Preset labor is unavailable or its unit changed.");
  }
  const catalog = await (dependencies.loadParts || readServicePresetCatalogParts)({
    companyId, catalogPartIds: [...new Set(definition.parts.map((line) => line.catalogPartId))],
  }, execute);
  const partsById = new Map(catalog.map((part) => [part.id, part]));
  const parts = definition.parts.map((line) => {
    const part = partsById.get(line.catalogPartId);
    if (!part || part.uom_code !== line.uomCode
      || !hasQuantityPrecision(line.quantity, Number(part.decimal_scale))
      || (part.tracking_mode === "serialized" && !Number.isInteger(line.quantity))) {
      throw ineligible("A preset part is unavailable or its unit or quantity changed.");
    }
    return {
      catalogPartId: part.id,
      partNo: part.part_number,
      qty: line.quantity,
      uomCode: part.uom_code,
      trackingMode: part.tracking_mode,
      repairOrder: part.repair_template || "",
      presetLineId: line.id,
    };
  });
  return { labor: product ? { product, quantity: definition.labor.quantity } : null, parts };
}

export async function readAdminServicePresets(context, companyId, dependencies = {}) {
  requireAdmin(context, companyId);
  return { items: await (dependencies.listAdmin || listServicePresetVersions)({ companyId }) };
}

export async function addServicePreset(context, { companyId, definition }, dependencies = {}) {
  const actor = requireAdmin(context, companyId);
  if (definition.locationId) await activeLocation(definition.locationId, [companyId], dependencies);
  return (dependencies.create || createServicePreset)({ companyId, actorId: actor.id, definition });
}

export async function changeServicePresetDraft(context, versionId, input, dependencies = {}) {
  const actor = requireAdmin(context, input.companyId);
  if (input.definition.locationId) await activeLocation(input.definition.locationId, [input.companyId], dependencies);
  return (dependencies.save || saveServicePresetDraft)({ ...input, versionId, actorId: actor.id });
}

export async function makeServicePresetAvailable(context, versionId, input, dependencies = {}) {
  const { companyId } = input;
  const actor = requireAdmin(context, companyId);
  return (dependencies.publish || publishServicePreset)({ ...input, versionId, actorId: actor.id },
    async (rawDefinition, execute) => {
      const definition = servicePresetDefinitionSchema.parse(rawDefinition);
      if (!definition.instructions && !definition.labor && !definition.parts.length) {
        throw ineligible("Add instructions, labor, or parts before publishing.", "SERVICE_PRESET_EMPTY");
      }
      let locationId = definition.locationId;
      if (locationId || definition.labor) {
        const location = await (dependencies.readPublishLocation || readServicePresetPublishLocation)({
          companyId, locationId,
        }, execute);
        if (!location?.active || location.company_id !== companyId || (locationId && location.id !== locationId)) {
          throw ineligible("Select an active workorder location before publishing this preset.");
        }
        locationId = location.id;
      }
      await resolveLines(definition, { companyId, locationId }, dependencies, execute);
    });
}

export function addServicePresetRevision(context, versionId, input, dependencies = {}) {
  const actor = requireAdmin(context, input.companyId);
  return (dependencies.revise || reviseServicePreset)({ ...input, versionId, actorId: actor.id });
}

export function retireServicePreset(context, versionId, input, dependencies = {}) {
  const actor = requireAdmin(context, input.companyId);
  return (dependencies.archive || archiveServicePreset)({ ...input, versionId, actorId: actor.id });
}

export async function readAvailableServicePresets(context, input, dependencies = {}) {
  const location = await selectionLocation(context, input.locationId, dependencies);
  return { items: await (dependencies.listPublished || listPublishedServicePresets)({
    ...input, companyId: location.company_id,
  }) };
}

export async function resolveServicePreset(context, versionId, input, dependencies = {}) {
  const { locationId, unitType, variant } = input;
  const location = await selectionLocation(context, locationId, dependencies);
  const scope = { companyId: location.company_id, locationId };
  const version = await (dependencies.readPublished || readPublishedServicePreset)({ ...scope, versionId });
  if (!version || version.state !== "published") throw resourceNotFound("Service preset");
  const definition = servicePresetDefinitionSchema.parse(version.definition);
  if (definition.locationId && definition.locationId !== locationId) throw resourceNotFound("Service preset");
  if ((definition.unitType && definition.unitType !== unitType)
    || (definition.variant && definition.variant.toLowerCase() !== (variant || "").trim().toLowerCase())) {
    throw ineligible("Service preset does not match this unit type or variant.", "SERVICE_PRESET_APPLICABILITY_MISMATCH");
  }
  const lines = await resolveLines(definition, scope, dependencies);
  return {
    versionId: version.id,
    templateId: version.templateId,
    versionNumber: version.versionNumber,
    label: definition.label,
    instructions: definition.instructions,
    ...lines,
  };
}
