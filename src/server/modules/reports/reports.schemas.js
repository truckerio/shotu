import { z } from "zod";
import { DATABASE_UUID_PATTERN } from "../../db/company.js";
import { isSupportedFinancialCurrency } from "../customer-documents/financial-money.js";

const uuid = z.string().uuid();
const companyId = z.string().regex(DATABASE_UUID_PATTERN, "Invalid company ID");
const date = z.iso.date();
const decimal = z.string().regex(/^\d{1,12}(?:\.\d{1,4})?$/, "Enter a nonnegative amount with up to four decimal places.");
const currency = z.string().length(3).transform((value) => value.toUpperCase()).refine(isSupportedFinancialCurrency, "Unsupported currency.");

function validTimezone(value) {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value }).format();
    return true;
  } catch {
    return false;
  }
}

const periodSchema = z.object({
  from: date,
  to: date,
  dateBasis: z.literal("received_at").default("received_at"),
}).strict().refine((value) => value.from <= value.to, { message: "Report start date must not be after the end date.", path: ["to"] });

const filtersSchema = z.object({
  supplierId: uuid.optional(),
  catalogPartId: uuid.optional(),
  minUnitPrice: decimal.optional(),
  currency: currency.optional(),
}).strict().default({});

const common = {
  version: z.literal(1).default(1),
  companyId,
  locationIds: z.array(uuid).min(1).max(100).transform((values) => [...new Set(values)].sort()),
  period: periodSchema,
  timezone: z.string().min(1).max(100).refine(validTimezone, "Unknown timezone."),
  filters: filtersSchema,
  page: z.coerce.number().int().min(1).max(100000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
};

export const reportDefinitionSchema = z.discriminatedUnion("kind", [
  z.object({ ...common, kind: z.literal("received_purchase_lines"), sort: z.enum(["newest", "oldest"]).default("newest") }).strict(),
  z.object({ ...common, kind: z.literal("received_purchase_trend"), sort: z.enum(["newest", "oldest"]).default("oldest") }).strict(),
  z.object({ ...common, kind: z.literal("expensive_received_purchases"), sort: z.enum(["highest_unit_cost", "newest", "oldest"]).default("highest_unit_cost") }).strict()
    .superRefine((value, context) => {
      if (!value.filters.minUnitPrice) context.addIssue({ code: "custom", path: ["filters", "minUnitPrice"], message: "Expensive purchases require a unit-price threshold." });
      if (!value.filters.currency) context.addIssue({ code: "custom", path: ["filters", "currency"], message: "Choose one currency for the unit-price threshold." });
    }),
  z.object({ ...common, kind: z.literal("part_price_history"), sort: z.enum(["newest", "oldest", "highest_unit_cost"]).default("oldest") }).strict()
    .superRefine((value, context) => {
      if (!value.filters.catalogPartId) context.addIssue({ code: "custom", path: ["filters", "catalogPartId"], message: "Price history requires one exact catalog part." });
      if (value.sort === "highest_unit_cost" && !value.filters.currency) context.addIssue({ code: "custom", path: ["filters", "currency"], message: "Choose one currency before sorting prices by amount." });
    }),
]);

export const reportAskInputSchema = z.object({
  question: z.string().trim().min(2).max(1000),
  definition: reportDefinitionSchema,
}).strict();

const entitySearchSchema = z.object({
  kind: z.enum(["part", "supplier", "truck", "location"]),
  text: z.string().trim().min(1).max(160),
}).strict();

export const reportInterpretationSchema = z.object({
  intent: z.enum(["received_purchase_lines", "received_purchase_trend", "expensive_received_purchases", "part_price_history"]),
  period: z.object({
    preset: z.enum(["this_month", "last_month", "this_year", "last_30_days", "custom", "unchanged"]),
    from: date.optional(),
    to: date.optional(),
  }).strict(),
  entitySearch: z.array(entitySearchSchema).max(5).default([]),
  minUnitPrice: decimal.optional(),
  currency: currency.optional(),
  sort: z.enum(["newest", "oldest", "highest_unit_cost"]).optional(),
  display: z.enum(["table", "chart"]).optional(),
  clarification: z.string().trim().min(1).max(240).nullable().default(null),
}).strict().superRefine((value, context) => {
  if (value.period.preset === "custom" && (!value.period.from || !value.period.to)) {
    context.addIssue({ code: "custom", path: ["period"], message: "A custom period needs both dates." });
  }
});

export const reportKinds = Object.freeze([
  "received_purchase_lines",
  "received_purchase_trend",
  "expensive_received_purchases",
  "part_price_history",
]);
