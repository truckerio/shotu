import test from "node:test";
import assert from "node:assert/strict";
import { interpretReportQuestion, reportAskProviderInternals } from "./reports-ask.provider.js";

const companyId = "10000000-0000-4000-8000-000000000001";
const locationId = "20000000-0000-4000-8000-000000000001";
const supplierId = "70000000-0000-4000-8000-000000000001";
const definition = { version: 1, companyId, locationIds: [locationId], period: { from: "2026-01-01", to: "2026-01-31", dateBasis: "received_at" }, timezone: "America/Los_Angeles", filters: { supplierId }, page: 1, pageSize: 50, kind: "received_purchase_lines", sort: "newest" };
const output = { intent: "received_purchase_trend", period: { preset: "this_month", from: null, to: null }, entitySearch: [], minUnitPrice: null, currency: null, sort: null, display: "chart", clarification: null };

test("uses strict Responses structured output without sending tenant IDs or financial records", async () => {
  let request;
  const fetchImpl = async (url, options) => {
    request = { url, options, body: JSON.parse(options.body) };
    return new Response(JSON.stringify({ output_text: JSON.stringify(output) }), { status: 200, headers: { "content-type": "application/json" } });
  };
  const result = await interpretReportQuestion({ question: "Chart this month", definition }, { env: { OPENAI_API_KEY: "secret" }, fetchImpl });
  assert.equal(result.intent, "received_purchase_trend");
  assert.equal(request.body.model, "gpt-5-mini");
  assert.equal(request.body.store, false);
  assert.equal(request.body.reasoning.effort, "low");
  assert.equal(request.body.text.format.strict, true);
  assert.equal("tools" in request.body, false);
  const sent = request.options.body;
  assert.equal(sent.includes(companyId), false);
  assert.equal(sent.includes(locationId), false);
  assert.equal(sent.includes(supplierId), false);
  assert.equal(request.options.redirect, "error");
});

test("uses a trusted environment base URL and rejects unsafe production HTTP", async () => {
  let requested;
  await interpretReportQuestion({ question: "chart", definition }, {
    env: { OPENAI_API_KEY: "x", REPORTS_OPENAI_BASE_URL: "http://127.0.0.1:54321/v1", NODE_ENV: "test" },
    fetchImpl: async (url) => { requested = url; return new Response(JSON.stringify({ output_text: JSON.stringify(output) })); },
  });
  assert.equal(requested, "http://127.0.0.1:54321/v1/responses");
  await assert.rejects(interpretReportQuestion({ question: "chart", definition }, { env: { OPENAI_API_KEY: "x", REPORTS_OPENAI_BASE_URL: "http://example.com/v1", NODE_ENV: "production" } }), (error) => error.code === "REPORT_ASK_NOT_CONFIGURED");
});

test("fails closed for missing configuration, invalid output, and oversized responses", async () => {
  await assert.rejects(interpretReportQuestion({ question: "chart", definition }, { env: {} }), (error) => error.code === "REPORT_ASK_NOT_CONFIGURED");
  await assert.rejects(interpretReportQuestion({ question: "chart", definition }, { env: { OPENAI_API_KEY: "x" }, fetchImpl: async () => new Response("{}") }), (error) => error.code === "REPORT_ASK_INVALID_RESPONSE");
  await assert.rejects(interpretReportQuestion({ question: "chart", definition }, { env: { OPENAI_API_KEY: "x" }, maximumBytes: 4, fetchImpl: async () => new Response("12345") }), (error) => error.code === "REPORT_ASK_RESPONSE_TOO_LARGE");
});

test("cancels an unannounced streaming response as soon as it exceeds the byte limit", async () => {
  let cancelled = false;
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("123"));
      controller.enqueue(new TextEncoder().encode("456"));
    },
    cancel() { cancelled = true; },
  });
  await assert.rejects(
    interpretReportQuestion({ question: "chart", definition }, {
      env: { OPENAI_API_KEY: "x" }, maximumBytes: 4,
      fetchImpl: async () => new Response(stream, { headers: { "content-type": "application/json" } }),
    }),
    (error) => error.code === "REPORT_ASK_RESPONSE_TOO_LARGE",
  );
  assert.equal(cancelled, true);
});

test("cancels the response body when Content-Length already exceeds the byte limit", async () => {
  let cancelled = false;
  const stream = new ReadableStream({ cancel() { cancelled = true; } });
  await assert.rejects(
    interpretReportQuestion({ question: "chart", definition }, {
      env: { OPENAI_API_KEY: "x" }, maximumBytes: 4,
      fetchImpl: async () => new Response(stream, { headers: { "content-length": "5" } }),
    }),
    (error) => error.code === "REPORT_ASK_RESPONSE_TOO_LARGE",
  );
  assert.equal(cancelled, true);
});

test("the strict output schema requires every property recursively", () => {
  function check(schema) {
    if (schema.type === "object") {
      assert.equal(schema.additionalProperties, false);
      assert.deepEqual([...schema.required].sort(), Object.keys(schema.properties).sort());
      Object.values(schema.properties).forEach(check);
    }
    if (schema.type === "array") check(schema.items);
    for (const branch of schema.anyOf || []) check(branch);
  }
  check(reportAskProviderInternals.interpretationJsonSchema);
});

test("maps provider authentication, incomplete, and refusal responses to sanitized errors", async () => {
  const run = (body, status = 200) => interpretReportQuestion({ question: "chart", definition }, { env: { OPENAI_API_KEY: "not-printed" }, fetchImpl: async () => new Response(JSON.stringify(body), { status }) });
  await assert.rejects(run({ error: { message: "secret provider detail" } }, 401), (error) => error.code === "REPORT_ASK_NOT_CONFIGURED" && !error.message.includes("secret provider detail"));
  await assert.rejects(run({ status: "incomplete", incomplete_details: { reason: "max_output_tokens" } }), (error) => error.code === "REPORT_ASK_INCOMPLETE");
  await assert.rejects(run({ status: "completed", output: [{ content: [{ type: "refusal", refusal: "no" }] }] }), (error) => error.code === "REPORT_ASK_REFUSED");
});
