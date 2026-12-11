import { z } from "zod";
import { userRoleSchema } from "../../auth/roles.js";
import { DATABASE_UUID_PATTERN, DEFAULT_COMPANY_ID } from "../../db/company.js";
import { normalizeWorkorderFormData } from "../../../../shared/workorder-template.js";
import {
  DEFAULT_UOM_CODE,
  MAX_QUANTITY,
  getUnitDefinition,
  normalizeQuantity,
} from "../../../../shared/units-of-measure.js";
import { uomCodeSchema, validateQuantityUnit } from "../parts/quantity-uom.js";
import { laborTaxCategoryCodeSchema } from "../labor/labor-products.schemas.js";

export { userRoleSchema };

const inventoryUnitSelectionSchema = z.object({
  partIndex: z.number().int().min(0).max(17),
  catalogPartId: z.string().uuid(),
  unitIds: z.array(z.string().uuid()).length(1, "Each serialized unit must use its own part row.")
    .refine((ids) => new Set(ids).size === ids.length, "Choose each serialized unit once."),
}).strict();

const inventoryPositionSelectionSchema = z.object({
  partIndex: z.number().int().min(0).max(17),
  catalogPartId: z.string().uuid(),
  positionId: z.string().uuid(),
}).strict();

const customerCompanyNameSchema = z.string().trim().max(300, "Customer company must be 300 characters or less.");
export const laborProductSchema = z.object({
  productId: z.string().uuid().optional(),
  externalId: z.string().trim().max(200).optional(),
  code: z.string().trim().max(100).default(""),
  name: z.string().trim().min(1).max(300),
  description: z.string().trim().max(2000).optional(),
  uomCode: z.enum(["hr", "ea"]).default("hr"),
  pinned: z.boolean().optional(),
  taxCategoryCode: laborTaxCategoryCodeSchema.optional(),
}).strict().transform(({ pinned: _pinned, taxCategoryCode: _taxCategoryCode, ...product }) => product);

/**
 * Typed boundary for printable form snapshots.
 *
 * The remaining legacy/template keys stay open during the compatibility window,
 * while customerCompanyName has one explicit meaning: the customer or unit owner
 * captured for this workorder. It is never the tenant or repair location.
 */
export const workorderFormDataSchema = z.object({
  customerCompanyName: customerCompanyNameSchema.optional(),
  companyName: customerCompanyNameSchema.optional(),
  laborProduct: laborProductSchema.nullable().optional(),
  laborTaxKind: z.enum(["ordinary_repair", "fabrication", "other_unknown"]).nullable().optional(),
  partsTaxKind: z.enum(["replacement_parts", "needs_review"]).nullable().optional(),
  repairTaxConfirmed: z.boolean().optional(),
  workPerformed: z.string().trim().max(5000, "Repair order must be 5000 characters or less.").optional(),
  servicePresetApplication: z.object({
    applicationId:z.string().uuid(),versionId:z.string().uuid(),label:z.string().max(200),instructions:z.string().max(2000),
    labor:z.object({productId:z.string().uuid(),quantity:z.union([z.number(),z.string()])}).nullable(),
  }).strict().nullable().optional(),
  customerQuote: z.never().optional(),
  customerDocumentAdjustmentBaseRevisionId: z.union([z.string().uuid(), z.literal("")]).optional(),
}).catchall(z.unknown()).superRefine((formData, context) => {
  const quantity = String(formData.laborHours ?? "").trim();
  if (quantity && (!/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(quantity)
    || Number(quantity) <= 0 || Number(quantity) > 9999
    || (formData.laborProduct?.uomCode === "ea" && !Number.isInteger(Number(quantity))))) {
    context.addIssue({ code: "custom", path: ["laborHours"], message: "Enter a positive labor quantity; flat services require whole numbers." });
  }
  if (formData.parts === undefined) return;
  if (!Array.isArray(formData.parts)) {
    context.addIssue({ code: "custom", path: ["parts"], message: "Parts must be a list." });
    return;
  }
  const quoteIds=formData.parts.map(p=>p?.quoteLineId).filter(Boolean);
  if(new Set(quoteIds).size!==quoteIds.length) context.addIssue({code:"custom",path:["parts"],message:"Each quotation line must have a unique identity."});
  if (formData.parts.length > 18) {
    context.addIssue({ code: "custom", path: ["parts"], message: "A workorder can contain at most 18 part rows." });
  }
  formData.parts.forEach((part, index) => {
    if (!part || typeof part !== "object" || Array.isArray(part)) {
      context.addIssue({ code: "custom", path: ["parts", index], message: "Part row is invalid." });
      return;
    }
    if(part.quoteLineId !== undefined && (typeof part.quoteLineId !== "string" || !part.quoteLineId.trim() || part.quoteLineId.length>200)) context.addIssue({code:"custom",path:["parts",index,"quoteLineId"],message:"Invalid quotation line identity."});
    const hasContent = Boolean(part.partNo || part.qty || part.repairOrder || part.requestId);
    if (!hasContent) return;
    const code = String(part.uomCode || DEFAULT_UOM_CODE).trim().toLowerCase();
    if (!getUnitDefinition(code)) {
      context.addIssue({ code: "custom", path: ["parts", index, "uomCode"], message: "Select a valid unit." });
      return;
    }
    if (!normalizeQuantity(part.qty, code)) {
      context.addIssue({
        code: "custom",
        path: ["parts", index, "qty"],
        message: "Enter a valid quantity for the selected unit.",
      });
    }
  });
}).transform((formData) => normalizeWorkorderFormData(formData));

const customUnitPriceSchema = z.string().trim()
  .regex(/^(?:0|[1-9]\d{0,9})(?:\.\d{1,4})?$/, "Enter a valid custom unit price with up to four decimals.");

export const createWorkorderPricingSchema = z.object({
  mode: z.enum(["inventory", "quotation"]).optional(),
  parts: z.array(z.object({
    partIndex: z.number().int().min(0).max(17),
    selection: z.enum(["batch_cost", "internal_cost", "selling_price"]),
    customUnitPrice: customUnitPriceSchema.optional(),
  }).strict()).max(18).default([]),
  labor: z.object({
    selection: z.enum(["internal_cost", "selling_price"]),
    customUnitPrice: customUnitPriceSchema.optional(),
  }).strict().optional(),
  expectedFingerprint: z.string().regex(/^[a-f0-9]{64}$/).optional(),
}).strict().refine((value) => new Set(value.parts.map((row) => row.partIndex)).size === value.parts.length,
  "Choose one price source per part row.");

export const createWorkorderSchema = z.object({
  companyId: z.string()
    .regex(DATABASE_UUID_PATTERN, "Select a valid company.")
    .default(DEFAULT_COMPANY_ID),
  assetId: z.string().uuid("Select a valid unit.").optional().nullable(),
  locationId: z.string().uuid("Select a valid location.").optional().nullable(),
  concern: z.string().trim().min(1, "Concern is required.").max(2000),
  officeNotes: z.string().trim().max(4000).default(""),
  mechanicUserIds: z.array(z.string().uuid()).max(10, "A workorder can have up to 10 mechanics.")
    .transform((ids) => [...new Set(ids)])
    .default([]),
  formData: workorderFormDataSchema.default({}),
  inventoryUnitSelections: z.array(inventoryUnitSelectionSchema).max(18).default([]),
  inventoryPositionSelections: z.array(inventoryPositionSelectionSchema).max(18).default([]),
  pricing: createWorkorderPricingSchema.optional(),
  authorizationClassification: z.enum(["approval_not_required", "required_external_customer", "internal_fleet", "exempt"]).optional(),
  authorizationExceptionReason: z.string().trim().min(2).max(1000).nullable().optional(),
}).superRefine((input, context) => {
  if (["internal_fleet", "exempt"].includes(input.authorizationClassification) && !input.authorizationExceptionReason) {
    context.addIssue({ code: "custom", path: ["authorizationExceptionReason"], message: "Provide an authorization exception reason." });
  }
  if (input.authorizationClassification === "required_external_customer" && input.authorizationExceptionReason) {
    context.addIssue({ code: "custom", path: ["authorizationExceptionReason"], message: "External customer authorization does not use an exception reason." });
  }
  const parts = Array.isArray(input.formData?.parts) ? input.formData.parts : [];
  for (const selection of input.pricing?.parts || []) {
    const part = parts[selection.partIndex];
    if (!part?.catalogPartId || (part.purchaseRequested === true && input.pricing?.mode !== "quotation")) {
      context.addIssue({ code: "custom", path: ["pricing", "parts"], message: "Prices require an inventory part row." });
    }
  }
  const selectionsByPartIndex = new Map(input.inventoryUnitSelections.map((selection) => [selection.partIndex, selection]));
  const allUnitIds = input.inventoryUnitSelections.flatMap((selection) => selection.unitIds);
  const positionsByPartIndex = new Map(input.inventoryPositionSelections.map((selection) => [selection.partIndex, selection]));
  if (new Set(allUnitIds).size !== allUnitIds.length) {
    context.addIssue({ code: "custom", path: ["inventoryUnitSelections"], message: "Choose each serialized unit once." });
  }
  if (selectionsByPartIndex.size !== input.inventoryUnitSelections.length) {
    context.addIssue({ code: "custom", path: ["inventoryUnitSelections"], message: "Each part row can have one serialized-unit selection." });
  }
  if (positionsByPartIndex.size !== input.inventoryPositionSelections.length) {
    context.addIssue({ code: "custom", path: ["inventoryPositionSelections"], message: "Each part row can have one pickup location." });
  }
  parts.forEach((part, partIndex) => {
    const definition = getUnitDefinition(String(part?.uomCode || DEFAULT_UOM_CODE).trim().toLowerCase());
    const selection = selectionsByPartIndex.get(partIndex);
    const positionSelection = positionsByPartIndex.get(partIndex);
    const allowsSerializedUnits = Boolean(part?.catalogPartId)
      && ["count", "packaging"].includes(definition?.category)
      && Number(definition?.decimalScale) === 0;
    const requiresPosition = Boolean(part?.catalogPartId)
      && ["quantity", "measured_bulk"].includes(part?.trackingMode);
    if (!allowsSerializedUnits && selection) {
      context.addIssue({ code: "custom", path: ["inventoryUnitSelections", partIndex], message: "Serialized units are only valid for countable inventory parts." });
      return;
    }
    if (positionSelection && positionSelection.catalogPartId !== part.catalogPartId) {
      context.addIssue({ code: "custom", path: ["inventoryPositionSelections", partIndex], message: "Pickup location must match this inventory part." });
    }
    if (requiresPosition && !positionSelection && input.pricing?.mode !== "quotation") {
      context.addIssue({ code: "custom", path: ["inventoryPositionSelections", partIndex], message: "Choose where this part will be picked up." });
    }
    if (!requiresPosition && positionSelection) {
      context.addIssue({ code: "custom", path: ["inventoryPositionSelections", partIndex], message: "Pickup locations are only valid for quantity-tracked inventory parts." });
    }
    if (selection && positionSelection) {
      context.addIssue({ code: "custom", path: ["inventoryPositionSelections", partIndex], message: "Choose exact units or a pickup location, not both." });
    }
    if (!selection) return;
    if (selection.catalogPartId !== part.catalogPartId) {
      context.addIssue({ code: "custom", path: ["formData", "parts", partIndex], message: "Selected serialized units must match this inventory part." });
    }
    const quantity = Number(normalizeQuantity(part.qty, definition.code));
    if (!Number.isInteger(quantity) || selection.unitIds.length !== quantity) {
      context.addIssue({ code: "custom", path: ["formData", "parts", partIndex], message: "Selected serial numbers must match the part quantity." });
    }
  });
  for (const selection of input.inventoryUnitSelections) {
    if (!parts[selection.partIndex]) {
      context.addIssue({ code: "custom", path: ["inventoryUnitSelections", selection.partIndex], message: "Serialized-unit selection does not match a part row." });
    }
  }
  for (const selection of input.inventoryPositionSelections) {
    if (!parts[selection.partIndex]) {
      context.addIssue({ code: "custom", path: ["inventoryPositionSelections", selection.partIndex], message: "Pickup location does not match a part row." });
    }
  }
});

export const updateOfficeWorkorderSchema = z.object({
  assetId: z.string().uuid().optional().nullable(),
  locationId: z.string().uuid().optional().nullable(),
  concern: z.string().trim().min(1, "Concern is required.").max(2000).optional(),
  officeNotes: z.string().trim().max(4000).optional(),
  formData: workorderFormDataSchema.optional(),
  expectedUpdatedAt: z.string().datetime().optional(),
});

export const acceptWorkorderSchema = z.object({});

export const releaseWorkorderSchema = z.object({
  reason: z.string().trim().min(2, "Release reason is required.").max(500),
});

const usedPartQuantitySchema = z.union([
  z.literal(""),
  z.number().positive().max(MAX_QUANTITY),
  z.string().trim()
    .regex(/^(?:0|[1-9]\d*)(?:\.\d{1,3})?$/, "Quantity must be positive with at most three decimals.")
    .refine((value) => Number(value) > 0 && Number(value) <= MAX_QUANTITY, "Quantity is outside the supported range."),
]);

const manualUsedPartValueSchema = z.object({
  partNo: z.string().trim().max(200).default(""),
  qty: usedPartQuantitySchema.refine((value) => value !== "", "Corrected quantity is required."),
  uomCode: uomCodeSchema,
  repairOrder: z.string().trim().max(2000).default(""),
}).strict().superRefine((part, context) => {
  if (part.qty === "") return;
  validateQuantityUnit({
    qty: Number(part.qty),
    uomCode: part.uomCode,
  }, context, ["qty"]);
}).transform((part) => ({
  ...part,
  qty: part.qty === "" ? "" : String(Number(part.qty)),
}));

export const updateMechanicUsedPartsSchema = z.object({
  laborHours: z.union([
    z.literal(""),
    z.number().positive().max(9999),
    z.string().trim()
      .regex(/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/, "Labor hours must be positive with at most two decimals.")
      .refine((value) => Number(value) > 0 && Number(value) <= 9999, "Labor hours must be greater than zero and within the supported range."),
  ]).optional().transform((value) => value === undefined || value === "" ? value : String(Number(value))),
  parts: z.array(z.object({
    evidenceId: z.string().uuid().optional(),
    noStockLineId: z.string().uuid().optional(),
    catalogPartId: z.string().uuid().optional(),
    trackingMode: z.enum(["quantity", "serialized", "measured_bulk", "no_stock"]).optional(),
    partNo: z.string().trim().max(200).default(""),
    qty: usedPartQuantitySchema.default(""),
    uomCode: uomCodeSchema,
    repairOrder: z.string().trim().max(2000).default(""),
  }).superRefine((part, context) => {
    if (part.qty === "") return;
    validateQuantityUnit({
      qty: Number(part.qty),
      uomCode: part.uomCode,
    }, context, ["qty"]);
  }).transform((part) => ({
    ...part,
    qty: part.qty === "" ? "" : String(Number(part.qty)),
  }))).max(18, "A workorder can contain at most 18 used-part rows."),
});

export const amendLegacyManualPartEvidenceSchema = z.object({
  operation: z.literal("legacyManualPartAmendment"),
  evidenceId: z.string().uuid(),
  action: z.enum(["corrected", "voided"]),
  replacementPart: manualUsedPartValueSchema.optional(),
  reason: z.string().trim().min(2, "Amendment reason is required.").max(1000),
  idempotencyKey: z.string().trim().min(8).max(160),
}).strict().superRefine((value, context) => {
  if (value.action === "corrected" && !value.replacementPart) {
    context.addIssue({ code: "custom", path: ["replacementPart"], message: "A corrected part value is required." });
  }
  if (value.action === "voided" && value.replacementPart) {
    context.addIssue({ code: "custom", path: ["replacementPart"], message: "A void amendment cannot include replacement values." });
  }
});

export const markDoneSchema = z.object({
  diagnosis: z.string().trim().max(5000).default(""),
  workPerformed: z.string().trim().max(5000).default(""),
  confirmationName: z.string().trim().max(200).optional(),
  confirmPartsInstalled: z.boolean().optional().default(false),
});

const chatAttachmentSchema = z.object({
  dataUrl: z.string().min(1).max(14_100_000),
  fileName: z.string().trim().min(1).max(255),
});

export const sendMessageSchema = z.object({
  clientMessageId: z.uuid().optional(),
  messageType: z.enum(["normal", "part_request", "help_request"]).default("normal"),
  body: z.string().trim().max(5000).optional().default(""),
  attachment: chatAttachmentSchema.optional(),
}).superRefine((value, context) => {
  if (!value.body && !value.attachment) {
    context.addIssue({ code: "custom", path: ["body"], message: "Message or photo is required." });
  }
});

export const closeWorkorderSchema = z.object({
  note: z.string().trim().max(1000).default(""),
});

export const returnWorkorderSchema = z.object({
  reason: z.string().trim().min(2, "Return reason is required.").max(1000),
  categories: z.array(z.enum(["diagnosis", "work_performed", "parts", "photos", "other"]))
    .transform((categories) => [...new Set(categories)])
    .default([]),
});

export const cancelWorkorderSchema = z.object({
  reason: z.string().trim().min(2, "Cancellation reason is required.").max(1000),
});

export const reassignWorkorderSchema = z.object({
  mechanicUserId: z.string().uuid().nullable(),
  reason: z.string().trim().min(2, "Reassignment reason is required.").max(500),
});

export const assignMechanicsSchema = z.object({
  mechanicUserIds: z.array(z.string().uuid()).max(10, "A workorder can have up to 10 mechanics.")
    .transform((ids) => [...new Set(ids)]),
  reason: z.string().trim().min(2, "Assignment reason is required.").max(500),
});
