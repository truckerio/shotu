import { ZodError } from "zod";
import { AuthError } from "../auth/errors.js";
import {
  servicePresetCreateSchema,
  servicePresetCompanyIdSchema,
  servicePresetIdSchema,
  servicePresetPublishSchema,
  servicePresetResolveSchema,
  servicePresetSaveSchema,
  servicePresetSelectionSchema,
  servicePresetVersionCommandSchema,
} from "../modules/service-presets/service-presets.schemas.js";
import {
  addServicePreset,
  addServicePresetRevision,
  changeServicePresetDraft,
  makeServicePresetAvailable,
  readAdminServicePresets,
  readAvailableServicePresets,
  resolveServicePreset,
  retireServicePreset,
} from "../modules/service-presets/service-presets.service.js";

const adminPath = "/api/admin/service-presets";
const selectionPath = "/api/service-presets";
const adminDetail = /^\/api\/admin\/service-presets\/([^/]+)(?:\/(publish|revisions|archive))?$/;
const resolveDetail = /^\/api\/service-presets\/([^/]+)\/resolve$/;
const commands = {
  "PATCH draft": { schema: servicePresetSaveSchema, action: changeServicePresetDraft, status: 200 },
  "POST publish": { schema: servicePresetPublishSchema, action: makeServicePresetAvailable, status: 200 },
  "POST revisions": { schema: servicePresetVersionCommandSchema, action: addServicePresetRevision, status: 201 },
  "POST archive": { schema: servicePresetVersionCommandSchema, action: retireServicePreset, status: 200 },
};

export async function handleServicePresetsApi(req, res, url, helpers, dependencies = {}) {
  const { requestContext, readBody, sendJson } = helpers;
  const { pathname } = url;
  try {
    if (req.method === "GET" && pathname === adminPath) {
      const companyId = servicePresetCompanyIdSchema.parse(url.searchParams.get("companyId"));
      sendJson(res, 200, await readAdminServicePresets(requestContext, companyId, dependencies));
      return true;
    }
    if (req.method === "POST" && pathname === adminPath) {
      const input = servicePresetCreateSchema.parse(await readBody(req));
      const version = await addServicePreset(requestContext, input, dependencies);
      sendJson(res, 201, { version });
      return true;
    }
    if (req.method === "GET" && pathname === selectionPath) {
      const input = servicePresetSelectionSchema.parse(Object.fromEntries(url.searchParams));
      sendJson(res, 200, await readAvailableServicePresets(requestContext, input, dependencies));
      return true;
    }
    const resolve = resolveDetail.exec(pathname);
    if (req.method === "POST" && resolve) {
      const versionId = servicePresetIdSchema.parse(resolve[1]);
      const input = servicePresetResolveSchema.parse(await readBody(req));
      sendJson(res, 200, await resolveServicePreset(requestContext, versionId, input, dependencies));
      return true;
    }
    const detail = adminDetail.exec(pathname);
    if (!detail) return false;
    const command = commands[`${req.method} ${detail[2] || "draft"}`];
    if (!command) return false;
    const versionId = servicePresetIdSchema.parse(detail[1]);
    const input = command.schema.parse(await readBody(req));
    const version = await command.action(requestContext, versionId, input, dependencies);
    sendJson(res, command.status, { version });
    return true;
  } catch (error) {
    if (!(error instanceof ZodError)) throw error;
    throw new AuthError(400, "SERVICE_PRESET_INVALID", error.issues[0]?.message || "Invalid service preset request.");
  }
}
