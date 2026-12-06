import test from "node:test";
import assert from "node:assert/strict";
import { handleCustomerRepairPortalApi } from "./customer-repair-portal.routes.js";
import { permissionForRequest } from "../auth/policy.js";
import { PERMISSION } from "../auth/permissions.js";
const emptyResponse = () => ({ setHeader() {} });
const id = "30000000-0000-4000-8000-000000000001";
test("only explicit repair portal read/response/chat/export operations are public", () => {
  for (const [method, path] of [
    ["GET", "/api/customer-repair/portal"],
    ["POST", "/api/customer-repair/portal/responses"],
    ["GET", "/api/customer-repair/portal/chat"],
    ["POST", "/api/customer-repair/portal/chat"],
    ["GET", "/api/customer-repair/export"],
    ["GET", "/api/customer-repair/portal/truck-report"],
    ["GET", "/api/customer-repair/portal/truck-report/export"],
    ["GET", `/api/customer-repair/portal/truck-report/documents/${id}`],
    ["GET", `/api/customer-repair/portal/truck-report/documents/${id}/export`],
  ])
    assert.equal(permissionForRequest(method, path), null);
  for (const [method, path] of [
    ["POST", `/api/customer-repair/workorders/${id}/links`],
    ["POST", `/api/customer-repair/links/${id}/revoke`],
    ["POST", `/api/customer-repair/links/${id}/email`],
    ["GET", `/api/customer-repair/workorders/${id}/chat`],
    ["POST", "/api/customer-repair/portal"],
    ["DELETE", "/api/customer-repair/portal/chat"],
  ])
    assert.equal(
      permissionForRequest(method, path),
      PERMISSION.CUSTOMER_DOCUMENT_WRITE,
    );
});
test("public repair routes use header capability, never URL or session identity", async () => {
  let captured;
  const helpers = {
    requestContext: { actor: { id } },
    readBody: async () => ({ revisionId: id }),
    sendJson: (_, status, result) => {
      assert.equal(status, 200);
      assert.equal(result.ok, true);
    },
  };
  await handleCustomerRepairPortalApi(
    { method: "GET", headers: { "x-customer-repair-grant": "header-token" } },
    emptyResponse(),
    new URL(
      "https://example.test/api/customer-repair/portal?token=query-token",
    ),
    helpers,
    {
      readCustomerRepairPortal: async (token) => (
        (captured = token),
        { ok: true }
      ),
    },
  );
  assert.equal(captured, "header-token");
});
test("staff link routes pass authenticated context and exact workorder to service", async () => {
  const context = { actor: { id } };
  let captured;
  let status;
  await handleCustomerRepairPortalApi(
    { method: "POST" },
    emptyResponse(),
    new URL(`https://example.test/api/customer-repair/workorders/${id}/links`),
    {
      requestContext: context,
      readBody: async () => ({ companyId: "company" }),
      sendJson: (_, code) => (status = code),
    },
    {
      createCustomerRepairLink: async (...args) => {
        captured = args;
        return {};
      },
    },
  );
  assert.equal(status, 201);
  assert.deepEqual(captured, [context, id, { companyId: "company" }]);
});
test("unmatched repair routes remain unhandled", async () => {
  assert.equal(
    await handleCustomerRepairPortalApi(
      { method: "DELETE" },
      emptyResponse(),
      new URL("https://example.test/api/customer-repair/portal"),
      {},
    ),
    false,
  );
});
test("truck report and historical document reads use only the repair capability header", async () => {
  const seen = [];
  const helpers = { sendJson: (_, status) => assert.equal(status, 200) };
  const deps = {
    readCustomerTruckReport: async (token, page) => (seen.push(["report", token, page]), {}),
    readCustomerTruckReportDocument: async (token, revisionId) => (seen.push(["document", token, revisionId]), {}),
  };
  const req = { method: "GET", headers: { "x-customer-repair-grant": "report-secret" } };
  await handleCustomerRepairPortalApi(req, emptyResponse(), new URL("https://example.test/api/customer-repair/portal/truck-report?limit=10"), helpers, deps);
  await handleCustomerRepairPortalApi(req, emptyResponse(), new URL(`https://example.test/api/customer-repair/portal/truck-report/documents/${id}`), helpers, deps);
  assert.deepEqual(seen, [
    ["report", "report-secret", { limit: "10" }],
    ["document", "report-secret", id],
  ]);
});

test('customer portal JSON disables caching on success and unavailable links', async () => {
  for (const path of ['/api/customer-repair/portal', '/api/customer-repair/portal/truck-report', `/api/customer-repair/portal/truck-report/documents/${id}`]) {
    const headers = new Map();
    const response = { setHeader: (name, value) => headers.set(name.toLowerCase(), value) };
    const deps = { readCustomerRepairPortal: async () => ({}), readCustomerTruckReport: async () => ({}), readCustomerTruckReportDocument: async () => ({}) };
    const helpers = { sendJson: () => {} };
    await handleCustomerRepairPortalApi({ method: 'GET', headers: {} }, response, new URL(`https://example.test${path}`), helpers, deps);
    assert.equal(headers.get('cache-control'), 'private, no-store');
    for (const key of Object.keys(deps)) deps[key] = async () => { throw new Error('Unavailable link'); };
    headers.clear();
    await assert.rejects(handleCustomerRepairPortalApi({ method: 'GET', headers: {} }, response, new URL(`https://example.test${path}`), helpers, deps), /Unavailable link/);
    assert.equal(headers.get('cache-control'), 'private, no-store', 'Error responses keep the same cache protection');
  }
  const headers = new Map();
  await handleCustomerRepairPortalApi({ method: 'POST' }, { setHeader: (name, value) => headers.set(name, value) }, new URL(`https://example.test/api/customer-repair/workorders/${id}/links`), { readBody: async () => ({}), sendJson: () => {} }, { createCustomerRepairLink: async () => ({}) });
  assert.equal(headers.has('cache-control'), false, 'The public-route policy does not alter unrelated staff routes');
});
