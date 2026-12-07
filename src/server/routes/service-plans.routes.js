import { z } from "zod";
import { invalidRequest } from "../auth/errors.js";
import {
  readVehicleServicePlans, readWorkorderServicePlans, readWorkorderServicePlanPresets, saveWorkorderServicePlan,
} from "../modules/service-plans/service-plans.service.js";

const id = z.string().uuid().transform(value => value.toLowerCase());
const miles = z.number().min(0).max(99_999_999.9).nullable().optional();
const policy = z.object({
  nextVisit:z.boolean(),
  dueDate:z.string().max(10).nullable().optional(),
  dueMiles:miles,
  additionalMiles:miles,
  baselineMiles:miles,
  earlyMiles:z.number().min(0).max(10_000).optional(),
  mileageVersion:z.number().int().nonnegative().optional(),
}).strict();
const key = z.string().trim().min(8).max(120);
const reason = z.string().trim().min(2).max(2000);
const expectedScope = z.object({ assetId:id, customerId:id.nullable(), locationId:id }).strict();
const create = z.object({
  idempotencyKey:key, expectedScope, policy, description:z.string().trim().max(2000).optional(),
  presetVersionId:id.nullable().optional(),
}).strict();
const versioned = z.object({ idempotencyKey:key, expectedScope, expectedVersion:z.number().int().positive().max(2_147_483_647) });
const commands = {
  link:versioned.strict(),
  defer:versioned.extend({ reason, policy }).strict(),
  resolve:versioned.extend({ reason }).strict(),
  cancel:versioned.extend({ reason }).strict(),
  reopen:versioned.extend({ reason }).strict(),
};
const vehicleContext = z.object({ locationId:id, customerId:id.optional() });

function parse(schema, raw) {
  const result = schema.safeParse(raw);
  if (!result.success) throw invalidRequest(result.error.issues[0]?.message || "Invalid service plan request.");
  return result.data;
}

export async function handleServicePlansApi(req, res, url, { requestContext, readBody, sendJson }, deps = {}) {
  const vehicle = /^\/api\/service-plans\/vehicles\/([^/]+)$/.exec(url.pathname);
  if (vehicle && req.method === "GET") {
    const context = parse(vehicleContext, {
      locationId:url.searchParams.get("locationId"), customerId:url.searchParams.get("customerId") ?? undefined,
    });
    sendJson(res, 200, await readVehicleServicePlans(requestContext, parse(id, vehicle[1]), context, deps));
    return true;
  }
  const workorder = /^\/api\/service-plans\/workorders\/([^/]+)(?:\/(presets)|\/([^/]+)\/(link|defer|resolve|cancel|reopen))?$/.exec(url.pathname);
  if (!workorder) return false;
  const workorderId = parse(id, workorder[1]);
  const [, , presets, planId, action] = workorder;
  if (req.method === "GET" && !planId) {
    const read = presets ? readWorkorderServicePlanPresets : readWorkorderServicePlans;
    sendJson(res, 200, await read(requestContext, workorderId, deps));
    return true;
  }
  if (req.method === "POST" && !presets) {
    const body = parse(action ? commands[action] : create, await readBody(req));
    const command = action ? { ...body, action, planId:parse(id, planId) } : { ...body, action:"create" };
    const result = await saveWorkorderServicePlan(requestContext, workorderId, command, deps);
    sendJson(res, action || result.replayed ? 200 : 201, result);
    return true;
  }
  return false;
}
