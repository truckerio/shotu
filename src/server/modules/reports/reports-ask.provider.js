import { InventoryError } from "../inventory/inventory.errors.js";
import { reportInterpretationSchema } from "./reports.schemas.js";

const DEFAULT_ENDPOINT = "https://api.openai.com/v1/responses";
const DEFAULT_MAX_BYTES = 100_000;

function providerEndpoint(env) {
  const configured = String(env.REPORTS_OPENAI_BASE_URL || env.OPENAI_API_BASE_URL || "https://api.openai.com/v1").trim();
  try {
    const base = new URL(configured.endsWith("/") ? configured : `${configured}/`);
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname);
    if (base.username || base.password || base.search || base.hash) return null;
    if (base.protocol !== "https:" && !(env.NODE_ENV !== "production" && base.protocol === "http:" && loopback)) return null;
    return new URL("responses", base).toString();
  } catch { return null; }
}

const interpretationJsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["intent", "period", "entitySearch", "minUnitPrice", "currency", "sort", "display", "clarification"],
  properties: {
    intent: { type: "string", enum: ["received_purchase_lines", "received_purchase_trend", "expensive_received_purchases", "part_price_history"] },
    period: {
      type: "object",
      additionalProperties: false,
      required: ["preset", "from", "to"],
      properties: {
        preset: { type: "string", enum: ["this_month", "last_month", "this_year", "last_30_days", "custom", "unchanged"] },
        from: { anyOf: [{ type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" }, { type: "null" }] },
        to: { anyOf: [{ type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" }, { type: "null" }] },
      },
    },
    entitySearch: {
      type: "array",
      maxItems: 5,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["kind", "text"],
        properties: { kind: { type: "string", enum: ["part", "supplier", "truck", "location"] }, text: { type: "string", minLength: 1, maxLength: 160 } },
      },
    },
    minUnitPrice: { anyOf: [{ type: "string", pattern: "^\\d{1,12}(?:\\.\\d{1,4})?$" }, { type: "null" }] },
    currency: { anyOf: [{ type: "string", pattern: "^[A-Za-z]{3}$" }, { type: "null" }] },
    sort: { anyOf: [{ type: "string", enum: ["newest", "oldest", "highest_unit_cost"] }, { type: "null" }] },
    display: { anyOf: [{ type: "string", enum: ["table", "chart"] }, { type: "null" }] },
    clarification: { anyOf: [{ type: "string", minLength: 1, maxLength: 240 }, { type: "null" }] },
  },
};

function providerError(message, code = "REPORT_ASK_UNAVAILABLE") {
  return new InventoryError(message, { code, statusCode: 503, retryable: true });
}

function semanticDefinition(definition) {
  return {
    kind: definition.kind,
    period: definition.period,
    timezone: definition.timezone,
    filters: {
      ...(definition.filters?.currency ? { currency: definition.filters.currency } : {}),
      ...(definition.filters?.minUnitPrice ? { minUnitPrice: definition.filters.minUnitPrice } : {}),
      hasSupplierFilter: Boolean(definition.filters?.supplierId),
      hasPartFilter: Boolean(definition.filters?.catalogPartId),
    },
    sort: definition.sort,
  };
}

function outputText(body) {
  if (typeof body?.output_text === "string") return body.output_text;
  for (const item of body?.output || []) {
    for (const content of item?.content || []) if (typeof content?.text === "string") return content.text;
  }
  return "";
}

async function boundedText(response, maximumBytes) {
  const declared = Number(response.headers?.get?.("content-length") || 0);
  if (declared > maximumBytes) {
    await response.body?.cancel().catch(() => {});
    throw providerError("The report interpreter returned too much data.", "REPORT_ASK_RESPONSE_TOO_LARGE");
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maximumBytes) {
        await reader.cancel().catch(() => {});
        throw providerError("The report interpreter returned too much data.", "REPORT_ASK_RESPONSE_TOO_LARGE");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

export async function interpretReportQuestion({ question, definition }, dependencies = {}) {
  const env = dependencies.env || process.env;
  const apiKey = env.REPORTS_OPENAI_API_KEY || env.OPENAI_API_KEY;
  if (!apiKey) throw providerError("Ask Reports is not configured.", "REPORT_ASK_NOT_CONFIGURED");
  const endpoint = dependencies.endpoint || providerEndpoint(env);
  if (!endpoint || (dependencies.endpoint && endpoint !== DEFAULT_ENDPOINT && !dependencies.allowCustomEndpoint)) throw providerError("Ask Reports has an invalid provider configuration.", "REPORT_ASK_NOT_CONFIGURED");
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), dependencies.timeoutMs || 15_000);
  const body = {
    model: env.REPORTS_OPENAI_MODEL || env.OPENAI_MODEL || "gpt-5-mini",
    store: false,
    max_output_tokens: 1_200,
    reasoning: { effort: "low" },
    input: [
      {
        role: "system",
        content: "Interpret a purchase-receipt report request. Only select the approved intent and filters in the schema. Do not answer the question, calculate money, invent IDs, change company scope, or infer a location not named by the user. Truck, tire, card, bill, expense, and complete-spending requests are unsupported; add a short clarification and include a truck entity search when relevant.",
      },
      { role: "user", content: JSON.stringify({ question, currentReport: semanticDefinition(definition) }) },
    ],
    text: { format: { type: "json_schema", name: "report_interpretation", strict: true, schema: interpretationJsonSchema } },
  };
  try {
    const response = await (dependencies.fetchImpl || globalThis.fetch)(endpoint, {
      method: "POST",
      redirect: "error",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const raw = await boundedText(response, dependencies.maximumBytes || DEFAULT_MAX_BYTES);
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) throw providerError("Ask Reports provider authentication is not configured.", "REPORT_ASK_NOT_CONFIGURED");
      throw providerError("The report interpreter is temporarily unavailable.");
    }
    let decoded;
    try { decoded = JSON.parse(raw); } catch { throw providerError("The report interpreter returned an invalid response.", "REPORT_ASK_INVALID_RESPONSE"); }
    if (decoded?.status === "incomplete") throw providerError("The report interpreter could not complete this request.", "REPORT_ASK_INCOMPLETE");
    if ((decoded?.output || []).some((item) => (item?.content || []).some((content) => content?.type === "refusal"))) {
      throw providerError("The report interpreter could not interpret this request.", "REPORT_ASK_REFUSED");
    }
    const text = outputText(decoded);
    let interpretation;
    try { interpretation = JSON.parse(text); } catch { throw providerError("The report interpreter returned an invalid response.", "REPORT_ASK_INVALID_RESPONSE"); }
    const normalized = {
      ...interpretation,
      period: { ...interpretation?.period },
    };
    for (const key of ["minUnitPrice", "currency", "sort", "display"]) if (normalized[key] === null) delete normalized[key];
    for (const key of ["from", "to"]) if (normalized.period[key] === null) delete normalized.period[key];
    const parsed = reportInterpretationSchema.safeParse(normalized);
    if (!parsed.success) throw providerError("The report interpreter returned an invalid request.", "REPORT_ASK_INVALID_RESPONSE");
    return parsed.data;
  } catch (error) {
    if (error instanceof InventoryError) throw error;
    if (error?.name === "AbortError") throw providerError("The report interpreter timed out.", "REPORT_ASK_TIMEOUT");
    throw providerError("The report interpreter is temporarily unavailable.");
  } finally {
    clearTimeout(timeout);
  }
}

export const reportAskProviderInternals = { interpretationJsonSchema, providerEndpoint, semanticDefinition };
