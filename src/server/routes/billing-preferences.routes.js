import { z } from "zod";
import { requireCompanyAccess } from "../auth/authorize.js";
import { requireCompanyRole } from "../auth/company-role.js";
import { permissionDenied } from "../auth/errors.js";
import { readPreferences, savePreferences } from "../db/repositories/billing-preferences.repo.js";

const id = z.string().regex(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
const decimal = z.string().trim().regex(/^\d{1,7}(?:\.\d{1,4})?$/);
const preferences = z.object({
  companyId: id, expectedVersion: z.number().int().nonnegative(), idempotencyKey: z.string().trim().min(8).max(120),
  laborRate: z.union([decimal,z.literal("")]), locationLaborRates: z.record(id,decimal),
  partsPricing: z.enum(["saved","manual","markup"]), markupPercent: z.union([decimal,z.literal("")]),
  invoiceTerms: z.string().trim().min(2).max(2000),
  authorizationMode: z.enum(["estimate","authorized"]), authorizationText: z.string().trim().min(2).max(2000),
  fillMissing: z.string().regex(/^[0-9a-f]{64}$/).optional()
}).strict().refine(p => (p.partsPricing === "markup") === Boolean(p.markupPercent));

export async function handleBillingPreferences(req, res, url, helpers, dependencies) {
  const get = req.method === "GET";
  const input = get ? { companyId: id.parse(url.searchParams.get("companyId")) } : preferences.parse(await helpers.readBody(req));
  const context = helpers.requestContext;
  requireCompanyAccess(context, input.companyId);
  requireCompanyRole(context, input.companyId, ["admin"]);
  if (context.sessionMode === "kiosk") throw permissionDenied();
  const result = get ? await (dependencies.readPreferences || readPreferences)(input.companyId)
    : await (dependencies.savePreferences || savePreferences)(input, context.actor.id);
  helpers.sendJson(res, 200, result);
  return true;
}
