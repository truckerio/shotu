import { z } from "zod";
import { DATABASE_UUID_PATTERN } from "../../db/company.js";
import { MAX_QUANTITY, UNITS_OF_MEASURE } from "../../../../shared/units-of-measure.js";
import { hasQuantityPrecision, validateQuantityUnit } from "../parts/quantity-uom.js";

export const servicePresetIdSchema = z.string().uuid().transform((value) => value.toLowerCase());
export const servicePresetCompanyIdSchema = z.string().regex(DATABASE_UUID_PATTERN, "Invalid company ID").transform((value) => value.toLowerCase());
const unitType = z.enum(["Truck", "Trailer"]);
const variant = z.string().trim().max(120);
const laborQuantity = z.number().positive().max(9999)
  .refine((value) => hasQuantityPrecision(value, 2), "Labor quantity can have at most two decimal places.");
const part = z.strictObject({
  id: servicePresetIdSchema,
  catalogPartId: servicePresetIdSchema,
  quantity: z.number().positive().max(MAX_QUANTITY),
  uomCode: z.enum(UNITS_OF_MEASURE.map((unit) => unit.code)),
}).superRefine((value, context) => validateQuantityUnit(value, context));

export const servicePresetDefinitionSchema = z.strictObject({
  schemaVersion: z.literal(1),
  label: z.string().trim().min(1, "Enter a preset name.").max(200),
  instructions: z.string().trim().max(2000),
  unitType: unitType.nullable(),
  variant,
  locationId: servicePresetIdSchema.nullable(),
  labor: z.strictObject({
    productId: servicePresetIdSchema,
    quantity: laborQuantity,
  }).nullable(),
  parts: z.array(part).max(18).refine(
    (parts) => new Set(parts.map((line) => line.id)).size === parts.length,
    "Each preset part line must have a unique ID.",
  ),
});

export const servicePresetCreateSchema = z.strictObject({
  companyId: servicePresetCompanyIdSchema,
  definition: servicePresetDefinitionSchema,
});

export const servicePresetVersionCommandSchema = z.strictObject({
  companyId: servicePresetCompanyIdSchema,
  expectedVersion: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
});

export const servicePresetSaveSchema = servicePresetVersionCommandSchema.extend({
  definition: servicePresetDefinitionSchema,
});

export const servicePresetPublishSchema = servicePresetVersionCommandSchema.extend({
  definition: servicePresetDefinitionSchema.optional(),
});

export const servicePresetSelectionSchema = z.strictObject({
  locationId: servicePresetIdSchema,
  unitType: unitType.optional(),
  variant: variant.optional(),
});

export const servicePresetResolveSchema = z.strictObject({
  locationId: servicePresetIdSchema,
  unitType,
  variant: variant.default(""),
});
