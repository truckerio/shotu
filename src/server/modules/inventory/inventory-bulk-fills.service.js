import { resolveEffectiveWorkorderModuleAccess } from "../../../../shared/workorder-modules.js";
import { effectiveCompanyRole } from "../../auth/company-role.js";
import { getNormalizedLocationModulePolicies, getNormalizedModulePolicy } from "../../db/repositories/module-access-rules.repo.js";
import { listProductModuleAccessRules } from "../../db/repositories/product-module-access.repo.js";
import * as workorderRepo from "../../db/repositories/inventory-workorder-bulk-fills.repo.js";
import { authorizeReportScope } from "../reports/reports-scope.js";
import * as repo from "../../db/repositories/inventory-bulk-fills.repo.js";
import { authorizeProductModule } from "../access/product-module-access.service.js";
import { resolveInventoryLocationScope } from "./inventory-effective-scope.js";
import { InventoryError } from "./inventory.errors.js";
import { bulkFillOptionsSchema, createBulkFillSchema, fillId, listBulkFillsSchema, voidBulkFillSchema } from "./inventory-bulk-fills.schemas.js";

async function fillScope(context, locationId, dependencies) {
  if (context?.sessionMode !== "standard") {
    throw new InventoryError("Bulk fill access requires an Office or Admin staff session.", {
      code: "INVENTORY_FILL_FORBIDDEN", statusCode: 403,
    });
  }
  const scope = await (dependencies.resolveLocationScope || resolveInventoryLocationScope)(context, fillId.parse(locationId), {
    code: "INVENTORY_FILL_FORBIDDEN",
    message: "Bulk fill access requires an Office or Admin staff session.",
  });
  try {
    await (dependencies.authorizeFillVehicleRead || authorizeProductModule)(context, {
      companyId: scope.companyId, locationId: scope.locationId, moduleKey: "workorders",
    }, "read");
  } catch (error) {
    if ([403,404].includes(error.statusCode)) {
      throw new InventoryError(error.message, { code: "INVENTORY_FILL_FORBIDDEN", statusCode: error.statusCode });
    }
    throw error;
  }
  return { companyId: scope.companyId, locationId: scope.locationId, actorId: context.actor.id };
}

async function readablePartsLocations({ companyId, locationIds }, context, { client } = {}) {
  const role = effectiveCompanyRole(context, companyId);
  const query = client ? client.query.bind(client) : undefined;
  const [companyPolicy, locationPolicies] = await Promise.all([
    getNormalizedModulePolicy({ companyId }, { query }),
    getNormalizedLocationModulePolicies(locationIds, { query }),
  ]);
  return new Set(locationIds.filter((locationId) => resolveEffectiveWorkorderModuleAccess({
    role, surface: "detail", moduleKey: "parts", companyPolicy, locationPolicy: locationPolicies.get(locationId),
    userId: context.actor.id,
  }).access !== "hidden"));
}

const deniedParts = () => new InventoryError("Workorder-linked fills require readable Parts access at each selected yard.", {
  code: "INVENTORY_FILL_WORKORDER_FORBIDDEN", statusCode: 403,
});

export async function authorizeWorkorderFillReportAccess(scope, context, dependencies = {}) {
  const { client } = dependencies;
  const authorized = await (dependencies.authorizeScope || authorizeReportScope)(scope, context, { client });
  const query = client.query.bind(client);
  for (const locationId of authorized.locationIds) {
    await (dependencies.authorizeModule || authorizeProductModule)(context, {
      companyId: authorized.companyId, locationId, moduleKey: "workorders",
    }, "read", { listRules: (params) => listProductModuleAccessRules(params, { query }) });
  }
  const readable = await (dependencies.workorderFillReadableLocations || readablePartsLocations)(authorized, context, { client });
  if (authorized.locationIds.some((locationId) => !readable.has(locationId))) throw deniedParts();
  return authorized;
}

async function includeWorkorderEvidence(scope, context, dependencies) {
  const readable = await (dependencies.workorderFillReadableLocations || readablePartsLocations)(
    { companyId: scope.companyId, locationIds: [scope.locationId] }, context,
  );
  return readable.has(scope.locationId);
}

export async function recordInventoryBulkFill(catalogPartId, locationId, raw, context, dependencies = {}) {
  const input = createBulkFillSchema.parse(raw);
  const scope = await fillScope(context, locationId, dependencies);
  const command = { ...input, ...scope, catalogPartId: fillId.parse(catalogPartId) };
  if (input.source === "workorder") {
    if (!await includeWorkorderEvidence(scope, context, dependencies)) throw deniedParts();
    return (dependencies.createWorkorderBulkFill || workorderRepo.createWorkorderBulkFill)(command);
  }
  return (dependencies.createBulkFill || repo.createBulkFill)(command);
}

export async function voidInventoryBulkFill(catalogPartId, locationId, fillEventId, raw, context, dependencies = {}) {
  const input = voidBulkFillSchema.parse(raw);
  const scope = await fillScope(context, locationId, dependencies);
  const command = { ...input, ...scope, catalogPartId: fillId.parse(catalogPartId), fillEventId: fillId.parse(fillEventId) };
  if (input.source === "workorder") {
    if (!await includeWorkorderEvidence(scope, context, dependencies)) throw deniedParts();
    return (dependencies.voidWorkorderBulkFill || workorderRepo.voidWorkorderBulkFill)(command);
  }
  return (dependencies.voidBulkFill || repo.voidBulkFill)(command);
}

export async function listInventoryBulkFills(catalogPartId, locationId, params, context, dependencies = {}) {
  const input = listBulkFillsSchema.parse(Object.fromEntries(params));
  const scope = await fillScope(context, locationId ?? input.locationId, dependencies);
  const includeWorkorder = input.source !== "standalone" && await includeWorkorderEvidence(scope, context, dependencies);
  if (input.source === "workorder" && !includeWorkorder) throw deniedParts();
  const result = await (dependencies.listBulkFills || repo.listBulkFills)({
    ...input, ...scope, catalogPartId: catalogPartId ? fillId.parse(catalogPartId) : input.catalogPartId, includeWorkorder,
  });
  return { ...result, ...(input.source !== "standalone" && !includeWorkorder ? { linkedEvidenceUnavailable: true } : {}) };
}

export async function readInventoryBulkFillOptions(catalogPartId, locationId, params, context, dependencies = {}) {
  const input = bulkFillOptionsSchema.parse(Object.fromEntries(params));
  const scope = await fillScope(context, locationId, dependencies);
  const command = { ...input, ...scope, catalogPartId: fillId.parse(catalogPartId) };
  if (input.source === "workorder") {
    if (!await includeWorkorderEvidence(scope, context, dependencies)) throw deniedParts();
    return (dependencies.readWorkorderBulkFillOptions || workorderRepo.readWorkorderBulkFillOptions)(command);
  }
  return (dependencies.readBulkFillOptions || repo.readBulkFillOptions)(command);
}
