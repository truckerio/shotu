import { z } from "zod";

export const fillId = z.string().uuid().transform((value) => value.toLowerCase());
const key = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{7,127}$/);
const decimal = z.union([z.string(), z.number().finite().transform(String)])
  .pipe(z.string().regex(/^\d{1,8}(?:\.\d{1,3})?$/))
  .refine((value) => Number(value) > 0, "Enter a positive measured quantity.")
  .transform((value) => String(Number(value)));
const uomCode = z.string().regex(/^[a-z_]{1,20}$/);
const occurredAt = z.string().datetime({ offset: true })
  .refine((value) => Number.isFinite(Date.parse(value)) && Date.parse(value) <= Date.now(), "Enter a valid fill time no later than now.")
  .transform((value) => new Date(value).toISOString());

const fillSource = z.enum(["standalone", "workorder"]);
const commonFill = { quantity: decimal, uomCode, occurredAt, idempotencyKey: key };
export const createBulkFillSchema = z.union([
  z.object({ ...commonFill, source: z.literal("standalone").optional(), assetId: fillId, sourcePositionId: fillId }).strict(),
  z.object({ ...commonFill, source: z.literal("workorder"), aggregateUsageId: fillId }).strict(),
]);

const correction = { reason: z.string().trim().min(1).max(500), idempotencyKey: key };
export const voidBulkFillSchema = z.union([
  z.object({ ...correction, source: z.literal("standalone").optional(), restoreStock: z.literal(true) }).strict(),
  z.object({ ...correction, source: z.literal("workorder"), restoreStock: z.literal(false) }).strict(),
]);

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0,10) === value;
});
const timezone = z.string().min(1).max(80).refine((value) => {
  try { new Intl.DateTimeFormat("en", { timeZone: value }); return true; }
  catch { return false; }
});

export const listBulkFillsSchema = z.object({
  locationId: fillId.optional(),
  source: fillSource.optional(),
  catalogPartId: fillId.optional(),
  fillEventId: fillId.optional(),
  assetId: fillId.optional(),
  from: date.optional(),
  to: date.optional(),
  timezone: timezone.default("UTC"),
  uomCode: uomCode.optional(),
  activeOnly: z.enum(["true", "false"]).transform((value) => value === "true").optional(),
  page: z.coerce.number().int().min(1).max(200).default(1),
}).strict().refine((value) => !value.from || !value.to || value.from <= value.to, "Choose a valid fill date range.");

export const bulkFillOptionsSchema = z.object({ search: z.string().trim().max(80).default(""), source: fillSource.optional() }).strict();
