import { AuthError, permissionDenied, resourceNotFound } from "../../auth/errors.js";
import { requireActor } from "../../auth/authorize.js";
import { requireCompanyRole } from "../../auth/company-role.js";
import { requireWorkorderAccess } from "../../auth/resource-access.js";
import { readAssetMileage } from "../../db/repositories/asset-mileage.repo.js";
import { getLocationById } from "../../db/repositories/locations.repo.js";
import { listPublishedServicePresets, readPublishedServicePreset } from "../../db/repositories/service-presets.repo.js";
import {
  listServicePlans, readServicePlanAsset, readServicePlanCustomer, servicePlanConflict, writeServicePlan,
  SERVICE_PLAN_LINKABLE_WORKORDERS, SERVICE_PLAN_PERFORMED_WORKORDERS,
} from "../../db/repositories/service-plans.repo.js";
import { authorizeProductModule, productModuleBootstrap } from "../access/product-module-access.service.js";
import { canonicalizeMaintenancePolicy, evaluateMaintenancePolicy } from "../../../../shared/inspection-maintenance.js";
import { modeAllows } from "../../../../shared/product-modules.js";

const READ_ROLES = ["office", "admin", "mechanic"];
const WRITE_ROLES = ["office", "admin"];
const DUE_STATES = new Set(["due", "overdue", "due_soon"]);

function requireStandardActor(context) {
  const actor = requireActor(context);
  if (context.sessionMode === "kiosk") throw permissionDenied();
  return actor;
}

async function locationAccess(context, companyId, deps) {
  const access = await (deps.bootstrap || productModuleBootstrap)(context);
  const locations = access.companies.find(company => company.companyId === companyId)?.locations || [];
  return {
    locationIds: locations.filter(location => modeAllows(location.modules.workorders, "read")).map(location => location.locationId),
    writableOriginLocations: locations.filter(location => modeAllows(location.modules.workorders, "write")).map(location => location.locationId),
    inspectionLocationIds: locations.filter(location => modeAllows(location.modules.inspections, "read")).map(location => location.locationId),
  };
}

async function ensureWorkorderModule(context, scope, capability, deps) {
  await (deps.authorize || authorizeProductModule)(context, { ...scope, moduleKey:"workorders" }, capability);
}

async function workorderScope(context, workorderId, capability, deps) {
  const actor = requireStandardActor(context);
  const workorder = await (deps.requireWorkorder || requireWorkorderAccess)(context, workorderId, {
    requireLocationMembership:true, allowAvailable:true,
  });
  const { companyId, locationId, assetId } = workorder;
  const role = requireCompanyRole(context, companyId, capability === "write" ? WRITE_ROLES : READ_ROLES);
  const scope = { companyId, locationId, assetId, workorderId };
  await ensureWorkorderModule(context, scope, capability, deps);
  const asset = assetId ? await (deps.readAsset || readServicePlanAsset)(scope) : null;
  const customerId = workorder.formData?.customerAccountId || asset?.customerId || null;
  // An old workorder may still belong to a previous owner. Keep the job intact
  // and require current vehicle/customer agreement before showing future service.
  const customer = customerId ? await (deps.readCustomer || readServicePlanCustomer)({ companyId, customerId }) : null;
  const validScope = locationId && asset && (!customerId || customer) && (!asset.customerId || asset.customerId === customerId);
  if (capability === "write" && !validScope) {
    throw servicePlanConflict("SERVICE_PLAN_CONTEXT_UNAVAILABLE", "A saved vehicle and matching customer are required to plan service.");
  }
  return { ...scope, actorId:actor.id, role, workorder, asset:validScope ? asset : null, customer, customerId };
}

function planSummary(row) {
  return {
    id:row.id,
    description:row.work_description,
    version:row.version,
    status:row.state,
    policy:row.due_policy,
    preset:row.preset_version_id ? { id:row.preset_version_id, label:row.preset_label, versionNumber:row.preset_version_number } : null,
    createdAt:row.created_at,
    updatedAt:row.updated_at,
  };
}

function latestVisit(first, second) {
  if (!first) return second;
  if (!second) return first;
  return new Date(first) >= new Date(second) ? first : second;
}

function evaluate(row, { now, mileage, visitStartedAt = null }) {
  const plan = planSummary(row);
  if (["resolved", "cancelled"].includes(row.state)) return { ...plan, dueState:row.state, remainingMiles:null };
  return {
    ...plan,
    status:row.state === "linked" && (!row.linked_status || row.linked_status === "cancelled") ? "open" : row.state,
    ...evaluateMaintenancePolicy({
      policy:row.due_policy, mileage, now,
      visitStartedAt:latestVisit(row.visit_started_at, visitStartedAt),
      workorderStatus:row.linked_status,
    }),
  };
}

function planActions(plan, row, scope, writableLocations) {
  if (!scope.workorder || !writableLocations.includes(scope.locationId) || !writableLocations.includes(row.origin_location_id)) return [];
  if (scope.workorder.status === "cancelled") return [];
  if (plan.status === "open") {
    const canLink = scope.workorderId !== row.origin_workorder_id && SERVICE_PLAN_LINKABLE_WORKORDERS.includes(scope.workorder.status);
    return [...(canLink ? ["link"] : []), "defer", "resolve", "cancel"];
  }
  if (plan.status === "linked") {
    if (!writableLocations.includes(row.linked_location_id)) return [];
    const performedHere = scope.workorderId === row.linked_workorder_id && SERVICE_PLAN_PERFORMED_WORKORDERS.includes(row.linked_status);
    return [...(performedHere ? ["resolve"] : []), "defer", "cancel"];
  }
  return ["reopen"];
}

function visibleSource(scope, locationIds, workorderId, locationId, serial) {
  if (!workorderId || !locationIds.includes(locationId)) return null;
  if (scope.role === "mechanic" && scope.workorderId !== workorderId) return null;
  return { id:workorderId, serial };
}

async function readPlans(scope, access, deps) {
  const now = deps.now?.() || new Date();
  const [rows, mileage] = await Promise.all([
    (deps.list || listServicePlans)({ ...scope, ...access }),
    (deps.readMileage || readAssetMileage)(scope, { now:() => now }),
  ]);
  const writable = WRITE_ROLES.includes(scope.role) ? access.writableOriginLocations : [];
  const items = rows.map(row => {
    const plan = evaluate(row, { now, mileage });
    return {
      ...plan,
      source:visibleSource(scope, access.locationIds, row.origin_workorder_id, row.origin_location_id, row.origin_serial),
      linkedWorkorder:visibleSource(scope, access.locationIds, row.linked_workorder_id, row.linked_location_id, row.linked_serial),
      actions:planActions(plan, row, scope, writable),
    };
  });
  return { items, mileage };
}

export async function readWorkorderServicePlans(context, workorderId, deps = {}) {
  const scope = await workorderScope(context, workorderId, "read", deps);
  if (!scope.asset) return { items:[], canCreate:false, unavailable:true };
  const access = await locationAccess(context, scope.companyId, deps);
  const list = await readPlans(scope, access, deps);
  return {
    ...list,
    vehicleContext:{ assetId:scope.assetId, customerId:scope.customerId, locationId:scope.locationId },
    canCreate:WRITE_ROLES.includes(scope.role) && access.writableOriginLocations.includes(scope.locationId)
      && scope.workorder.status !== "cancelled",
    unitType:scope.asset.unitType || scope.workorder.formData?.unitType,
    unitName:scope.asset.unitName,
    customerName:scope.customer?.name || null,
  };
}

export async function readVehicleServicePlans(context, assetId, { locationId, customerId }, deps = {}) {
  requireStandardActor(context);
  const location = await (deps.getLocation || getLocationById)(locationId, [...(context.companyIds || [])]);
  if (!location?.active) throw resourceNotFound("Location");
  const companyId = location.company_id;
  const role = requireCompanyRole(context, companyId, READ_ROLES);
  const scope = { companyId, assetId, locationId, role };
  await ensureWorkorderModule(context, scope, "read", deps);
  const access = await locationAccess(context, companyId, deps);
  const asset = await (deps.readAsset || readServicePlanAsset)(scope);
  if (!asset || (asset.locationId && !access.locationIds.includes(asset.locationId))) throw resourceNotFound("Vehicle");
  if (asset.customerId && customerId && asset.customerId !== customerId) throw resourceNotFound("Vehicle");
  scope.customerId = customerId || asset.customerId || null;
  if (scope.customerId && !await (deps.readCustomer || readServicePlanCustomer)(scope)) throw resourceNotFound("Vehicle");
  return readPlans(scope, access, deps);
}

function presetApplicability(scope) {
  const form = scope.workorder.formData;
  return { unitType:scope.asset.unitType || form?.unitType };
}

export async function readWorkorderServicePlanPresets(context, workorderId, deps = {}) {
  const scope = await workorderScope(context, workorderId, "write", deps);
  const items = await (deps.listPresets || listPublishedServicePresets)({ ...scope, ...presetApplicability(scope) });
  return { items:items.map(preset => ({ id:preset.id, label:preset.definition.label, variant:preset.definition.variant, versionNumber:preset.versionNumber })) };
}

async function preparePolicy(input, scope, { client, asset }, deps) {
  const now = deps.now?.() || new Date();
  const unitType = asset.unitType || scope.workorder.formData?.unitType;
  if (String(unitType).toLowerCase() !== "truck" && [input.dueMiles, input.baselineMiles, input.additionalMiles].some(value => value != null)) {
    throw new AuthError(400, "SERVICE_PLAN_INVALID_TRIGGER", "This vehicle supports next visit or date triggers.");
  }
  let policy;
  try {
    policy = canonicalizeMaintenancePolicy({ ...input, reviewedAt:now }, { unitType });
  } catch (error) {
    throw new AuthError(400, "SERVICE_PLAN_INVALID_TRIGGER", error.message);
  }
  if (policy.additionalMiles != null) {
    const reading = await (deps.readMileage || readAssetMileage)(scope, { client, now:() => now });
    if (reading.state !== "fresh" || reading.miles !== policy.baselineMiles || reading.version !== input.mileageVersion) {
      throw servicePlanConflict("SERVICE_PLAN_MILEAGE_CHANGED", "The verified mileage changed. Reload before using additional miles.");
    }
    policy.baselineObservedAt = reading.observedAt;
    policy.mileageVersion = reading.version;
  } else if (policy.baselineMiles != null || input.mileageVersion != null) {
    throw new AuthError(400, "SERVICE_PLAN_INVALID_TRIGGER", "Use a starting reading only with an additional miles trigger.");
  }
  return policy;
}

async function prepareCreate(command, scope, state, deps) {
  const { asset, execute } = state;
  const policy = await preparePolicy(command.policy, scope, state, deps);
  const preset = command.presetVersionId
    ? await (deps.readPreset || readPublishedServicePreset)({ ...scope, versionId:command.presetVersionId }, execute)
    : null;
  const definition = preset?.definition;
  if (command.presetVersionId && (!definition
    || (definition.unitType && definition.unitType !== (asset.unitType || scope.workorder.formData?.unitType)))) {
    throw servicePlanConflict("SERVICE_PLAN_PRESET_UNAVAILABLE", "This preset version is no longer available for this vehicle.");
  }
  // Store the reference and label only. No part, labor, estimate or stock rows
  // are written when someone creates or includes a plan.
  const description = command.description || definition?.label;
  if (!description) throw new AuthError(400, "SERVICE_PLAN_DESCRIPTION_REQUIRED", "Enter the work to do or choose a service preset.");
  return { description, policy, preset:preset && { id:preset.id, label:definition.label, versionNumber:preset.versionNumber } };
}

async function prepareChange(command, scope, state, deps) {
  const { plan, workorder, linked, activeLink } = state;
  if (workorder.status === "cancelled") {
    throw servicePlanConflict("SERVICE_PLAN_WORKORDER_CANCELLED", "Use a workorder that has not been cancelled.");
  }
  const outstanding = plan.state === "open" || plan.state === "linked";
  if (command.action === "reopen" && !outstanding) return { state:"open", linkedWorkorderId:null };
  if (!outstanding || command.action === "reopen") {
    throw servicePlanConflict("SERVICE_PLAN_STATE_CHANGED", "This action is unavailable in the plan's current state.");
  }
  if (command.action === "link") {
    if (activeLink || workorder.id === plan.origin_workorder_id || !SERVICE_PLAN_LINKABLE_WORKORDERS.includes(workorder.status)) {
      throw servicePlanConflict("SERVICE_PLAN_LINK_UNAVAILABLE", "Include this plan on a different eligible active workorder.");
    }
    return { state:"linked", linkedWorkorderId:workorder.id };
  }
  if (command.action === "defer") {
    const policy = await preparePolicy(command.policy, scope, state, deps);
    return { state:"open", linkedWorkorderId:null, policy };
  }
  if (command.action === "cancel") return { state:"cancelled", linkedWorkorderId:plan.linked_workorder_id };
  if (activeLink && (linked.id !== workorder.id || !SERVICE_PLAN_PERFORMED_WORKORDERS.includes(linked.status))) {
    throw servicePlanConflict("SERVICE_PLAN_PERFORMANCE_UNCONFIRMED", "Confirm this service from its linked completed workorder.");
  }
  return { state:"resolved", linkedWorkorderId:activeLink ? linked.id : null };
}

export async function saveWorkorderServicePlan(context, workorderId, command, deps = {}) {
  const scope = await workorderScope(context, workorderId, "write", deps);
  if (["assetId", "customerId", "locationId"].some(field => command.expectedScope[field] !== scope[field])) {
    throw servicePlanConflict("SERVICE_PLAN_CONTEXT_CHANGED", "This workorder’s vehicle or customer changed. Reload before saving.");
  }
  const access = await locationAccess(context, scope.companyId, deps);
  const write = deps.write || writeServicePlan;
  const prepare = command.action === "create" ? prepareCreate : prepareChange;
  const { plan, replayed } = await write({ ...scope, ...access }, command, state => prepare(command, scope, state, deps), deps);
  return { plan:planSummary(plan), replayed };
}

// Internal arrival reader. A visit timestamp comes from a confirmed visit, never
// from a location assignment or an unstarted draft. Caller supplies its shop scope.
export async function listDueVehicleServicePlans({ companyId, assetId, customerId, locationIds, visitStartedAt, now = new Date() }, deps = {}) {
  const scope = { companyId, assetId, locationIds };
  const asset = await (deps.readAsset || readServicePlanAsset)(scope);
  if (!asset || (asset.customerId && customerId !== undefined && customerId !== asset.customerId)) return [];
  scope.customerId = customerId === undefined ? asset.customerId : customerId;
  const [rows, mileage] = await Promise.all([
    (deps.list || listServicePlans)(scope),
    (deps.readMileage || readAssetMileage)(scope, { now:() => now }),
  ]);
  return rows.map(row => evaluate(row, { now, mileage, visitStartedAt })).filter(plan => DUE_STATES.has(plan.dueState));
}
