import { z } from "zod";
import { DATABASE_UUID_PATTERN } from "../../db/company.js";

const timezone = z.string().min(1).max(100).refine(value => {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch { return false; }
});
const threshold = z.number().min(0).max(999999999.999).refine(n => /^\d+(\.\d{1,3})?$/.test(String(n)));
const netDays = z.number().int().min(0).max(3650);
const scope = { companyId: z.string().regex(DATABASE_UUID_PATTERN), locationId: z.string().uuid(), timezone };

export const attentionRequestSchema = z.discriminatedUnion("metric", [
  z.object({ ...scope, metric: z.literal("low_stock"), threshold: threshold.optional() }).strict(),
  z.object({ ...scope, metric: z.literal("overdue_invoices"), netDays: netDays.optional() }).strict(),
]);

export function validAttentionOptions(plan) {
  if (plan.metric === "low_stock") return plan.netDays === undefined &&
    (plan.threshold === undefined || threshold.safeParse(plan.threshold).success);
  if (plan.metric === "overdue_invoices") return plan.threshold === undefined &&
    (plan.netDays === undefined || netDays.safeParse(plan.netDays).success);
  return plan.threshold === undefined && plan.netDays === undefined;
}
