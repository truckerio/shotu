import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";
import { handleInventoryApi as handleInventoryRoute, inventoryRouteInternals } from "./inventory.routes.js";
import { resolveInventoryLocationScope, resolveInventoryReadLocationScope, resolveInventoryResourceScope } from "./inventory-effective-scope.js";
import { PRODUCT_FAMILIES } from "../../../../shared/product-families.js";
import { permissionForRequest } from "../../auth/policy.js";
import { PERMISSION } from "../../auth/permissions.js";

const COMPANY_ID = "00000000-0000-4000-8000-000000000001";
const LOCATION_ID = "00000000-0000-4000-8000-000000000002";
const ACTOR_ID = "00000000-0000-4000-8000-000000000003";
const RUN_ID = "00000000-0000-4000-8000-000000000004";
const BATCH_ID = "00000000-0000-4000-8000-000000000007";
const COUNT_ID = "00000000-0000-4000-8000-000000000008";
const COUNT_LINE_ID = "00000000-0000-4000-8000-000000000009";
const AUTHORITY_EXCEPTION_ID = "00000000-0000-4000-8000-000000000010";
const CATALOG_PART_ID = "00000000-0000-4000-8000-000000000014";

function context() {
  return {
    actor: { id: ACTOR_ID, role: "office" },
    companyIds: new Set([COMPANY_ID]),
    companyRoles: new Map([[COMPANY_ID, "office"]]),
    locationIds: new Set([LOCATION_ID]),
  };
}
function adminContext() {
  return { ...context(), actor: { id: ACTOR_ID, role: "admin" }, companyRoles: new Map([[COMPANY_ID, "admin"]]) };
}

const trustedResources = new Map([
  ["labelBatch", BATCH_ID],
  ["serializedUnit", RUN_ID],
  ["countImport", COUNT_ID],
]);
const trustedLocation = async (id, companyIds) =>
  id === LOCATION_ID && companyIds.includes(COMPANY_ID)
    ? { id: LOCATION_ID, company_id: COMPANY_ID }
    : null;
const trustedResourceScope = (requestContext, type, id, options) => resolveInventoryResourceScope(requestContext, type, id, {
  ...options,
  query: async (sql, [resourceId, companyIds]) => {
    assert.match(sql, /company_id=any\(\$2::uuid\[\]\)/);
    return { rows: trustedResources.get(type) === resourceId && companyIds.includes(COMPANY_ID)
      ? [{ company_id: COMPANY_ID, location_id: LOCATION_ID }]
      : [] };
  },
});
const trustedLocationScope = (requestContext, id, options) => resolveInventoryLocationScope(requestContext, id, { ...options, loadLocation: trustedLocation });
const trustedReadLocationScope = (requestContext, id, options) => resolveInventoryReadLocationScope(requestContext, id, { ...options, loadLocation: trustedLocation });
const handleInventoryApi = (req, res, url, routeHelpers, dependencies = {}) => handleInventoryRoute(req, res, url, routeHelpers, {
  resolveResourceScope: trustedResourceScope,
  resolveLocationScope: trustedLocationScope,
  resolveReadLocationScope: trustedReadLocationScope,
  loadLocation: trustedLocation,
  ...dependencies,
});

function helpers(body, requestContext = context()) {
  return {
    requestContext,
    readBody: async () => body,
    sendJson: (res, status, payload) => Object.assign(res, { status, payload }),
  };
}

test("reporting family route applies the current company role and strict input schema", async () => {
  const headers = new Map();
  const partPath = `/api/office/inventory/parts/${CATALOG_PART_ID}/reporting-family`;
  const command = { familyId: PRODUCT_FAMILIES[0].id, expectedVersion: 0, requestId: randomUUID() };
  const resolvePart = async (sql, params) => {
    if (sql.includes("company_id=any")) {
      const [id, companies] = params;
      assert.ok(Array.isArray(companies));
      return { rows: id === CATALOG_PART_ID && companies.includes(COMPANY_ID)
        ? [{ company_id: COMPANY_ID, location_id: null }] : [] };
    }
    assert.match(sql, /left join parts_catalog_reporting_families/);
    assert.deepEqual(params, [COMPANY_ID, CATALOG_PART_ID]);
    return { rows: [{ tracking_mode: "measured_bulk", family_code: "def", version: 1 }] };
  };
  const pool = {
    query: resolvePart,
    connect: async () => ({
      query: async (sql, params) => {
        if (["begin", "rollback", "set local lock_timeout='5s'"].includes(sql)) return {};
        assert.match(sql, /company_id=any/, "denied writes never reach the catalog lock or audit writes");
        return resolvePart(sql, params);
      },
      release() {},
    }),
  };
  async function request(method, input, actorContext, path = partPath) {
    const response = { setHeader: (name, value) => headers.set(name, value) };
    assert.equal(await handleInventoryApi({ method }, response, new URL(path, "http://localhost"),
      helpers(input, actorContext), { pool }), true);
    return response;
  }
  assert.equal(permissionForRequest("GET", partPath), PERMISSION.WORKORDER_OFFICE);
  assert.equal(permissionForRequest("PATCH", partPath), PERMISSION.WORKORDER_OFFICE);
  const officeRead = await request("GET", undefined, context());
  assert.equal(officeRead.status, 200);
  assert.equal(officeRead.payload.canEdit, false);
  assert.equal(officeRead.payload.familyId, command.familyId);
  assert.equal(headers.get("cache-control"), "private, no-store");
  const adminWithRevokedRole = { ...adminContext(), sessionMode: "standard", companyRoles: new Map() };
  assert.equal((await request("GET", undefined, adminWithRevokedRole)).status, 403);
  assert.equal((await request("PATCH", command, context())).status, 403);
  const otherCompanyOnly = { ...adminContext(), companyIds: new Set([randomUUID()]) };
  assert.equal((await request("GET", undefined, otherCompanyOnly)).status, 404);
  assert.equal((await request("PATCH", command, otherCompanyOnly)).status, 404);
  const malformed = await request("PATCH", { ...command, companyId: COMPANY_ID }, adminContext());
  assert.equal(malformed.status, 400);
  assert.equal(malformed.payload.code, "validation_error");
  const unknown = await request("PATCH", { ...command, familyId: randomUUID() }, adminContext());
  assert.equal(unknown.status, 422);
  assert.equal(unknown.payload.code, "INVENTORY_FAMILY_INVALID");
});

test("part movement route validates and forwards a shop-scoped Workorder projection", async () => {
  const response = {};
  let received;
  const dependencies = {
    loadLocation: async () => ({ id: LOCATION_ID, company_id: COMPANY_ID }),
    findPart: async () => ({ id: CATALOG_PART_ID }),
    listMovements: async (input) => { received = input; return { page: input.page, hasMore: false, items: [] }; },
  };
  const handled = await handleInventoryApi(
    { method: "GET" }, response,
    new URL(`http://localhost/api/office/inventory/parts/${CATALOG_PART_ID}/movements?locationId=${LOCATION_ID}&view=workorder&page=2`),
    helpers(), dependencies,
  );
  assert.equal(handled, true);
  assert.equal(response.status, 200);
  assert.equal(received.view, "workorder");
  assert.equal(received.locationId, LOCATION_ID);
  assert.equal(received.page, 2);
  const invalidResponse = {};
  await handleInventoryApi(
    { method: "GET" }, invalidResponse,
    new URL(`http://localhost/api/office/inventory/parts/${CATALOG_PART_ID}/movements?view=usage`),
    helpers(), { ...dependencies, loadPartScope: async () => ({ companyId: COMPANY_ID }) },
  );
  assert.equal(invalidResponse.status, 400);
  assert.equal(invalidResponse.payload.code, "validation_error");
});

test("direct no-PO approval decision route keeps the durable request as the mutation owner", async () => {
  const requestId = "00000000-0000-4000-8000-000000000011";
  const response = {};
  const handled = await handleInventoryApi(
    { method: "POST" },
    response,
    new URL(`http://localhost/api/office/inventory/direct-receipt-approvals/${requestId}/decision`),
    helpers({ action: "reject", expectedVersion: 1, reason: "Invoice evidence required" }),
    {
      loadApprovalRequest: async () => ({ id: requestId, locationId: LOCATION_ID, status: "pending", version: 1 }),
      loadLocation: async () => ({ id: LOCATION_ID, company_id: COMPANY_ID }),
      closeApprovalRequest: async (command) => ({ kind: "closed", request: { id: command.requestId, status: "rejected", version: 2 } }),
    },
  );
  assert.equal(handled, true);
  assert.equal(response.status, 200);
  assert.deepEqual(response.payload, { status: "rejected", approvalRequest: { id: requestId, status: "rejected", version: 2 } });
});

test("direct no-PO approval detail route returns only the authorized durable projection", async () => {
  const requestId = "00000000-0000-4000-8000-000000000011";
  const response = {};
  const detail = { approvalRequest: { id: requestId, status: "pending", version: 1 }, arrival: { quantity: 2, uomCode: "ea" } };
  const handled = await handleInventoryApi(
    { method: "GET" }, response,
    new URL(`http://localhost/api/office/inventory/direct-receipt-approvals/${requestId}`),
    helpers(),
    {
      loadApprovalRequest: async () => ({ id: requestId, locationId: LOCATION_ID }),
      loadLocation: async () => ({ id: LOCATION_ID, company_id: COMPANY_ID }),
      readApprovalDetail: async () => ({ kind: "found", detail }),
    },
  );
  assert.equal(handled, true);
  assert.equal(response.status, 200);
  assert.deepEqual(response.payload, detail);
});

test("task queue routes preserve normalized read and assignment command owners", async () => {
  const sourceId = "00000000-0000-4000-8000-000000000012";
  const listResponse = {};
  assert.equal(await handleInventoryApi(
    { method: "GET" }, listResponse,
    new URL(`http://localhost/api/office/inventory/task-queue?locationId=${LOCATION_ID}&view=my_work`),
    helpers(), { getInventoryTaskQueue: async (params) => ({ items: [], page: Number(params.get("page") || 1), pageSize: 25, hasMore: false, capabilities: { canClaim: true } }) },
  ), true);
  assert.equal(listResponse.status, 200);
  assert.equal(listResponse.payload.pageSize, 25);

  const detailResponse = {};
  await handleInventoryApi(
    { method: "GET" }, detailResponse,
    new URL(`http://localhost/api/office/inventory/task-queue/position_recount/${sourceId}?locationId=${LOCATION_ID}`),
    helpers(), { getInventoryTask: async (sourceType, id) => ({ item: { id: `${sourceType}:${id}` } }) },
  );
  assert.equal(detailResponse.payload.item.id, `position_recount:${sourceId}`);

  const commandResponse = {};
  const command = { action: "claim", locationId: LOCATION_ID, sourceType: "position_recount", sourceId, sourceVersion: "1", expectedAssignmentVersion: 0, idempotencyKey: "route-claim-001", reason: "Count this position" };
  await handleInventoryApi(
    { method: "POST" }, commandResponse,
    new URL("http://localhost/api/office/inventory/task-queue/assignments"),
    helpers(command), { postInventoryTaskAssignment: async (body) => ({ task: { id: `${body.sourceType}:${body.sourceId}`, assignmentVersion: 1 } }) },
  );
  assert.equal(commandResponse.status, 200);
  assert.equal(commandResponse.payload.task.assignmentVersion, 1);
});

test("exact stock-task route preserves id, shop and kind for off-page reads", async () => {
  const taskId = "00000000-0000-4000-8000-000000000013";
  const response = {};let received;
  const handled = await handleInventoryApi(
    { method: "GET" }, response,
    new URL(`http://localhost/api/office/inventory/stock-tasks/${taskId}?locationId=${LOCATION_ID}&kind=transfer`),
    helpers(),
    { getStockTask: async (id, params) => (received={id,locationId:params.get("locationId"),kind:params.get("kind")},{task:{id,kind:"transfer"}}) },
  );
  assert.equal(handled,true);assert.equal(response.status,200);
  assert.deepEqual(received,{id:taskId,locationId:LOCATION_ID,kind:"transfer"});
  assert.deepEqual(response.payload,{task:{id:taskId,kind:"transfer"}});
});

test.skip("legacy: receive route crosses the real handler boundary and returns a confirmed receipt", async () => {
  const response = {};
  const handled = await handleInventoryApi(
    { method: "POST" },
    response,
    new URL(`http://localhost/api/office/invoice-extractions/${RUN_ID}/receive`),
    helpers({ idempotencyKey: "route-receive-1" }),
    {
      loadInvoice: async () => ({
        id: RUN_ID,
        company_id: COMPANY_ID,
        location_id: LOCATION_ID,
        status: "reviewed",
        reviewed_draft: {
          documentType: { value: "invoice", confidence: 100, evidence: "test" },
          vendorName: { value: "QA", confidence: 100, evidence: "test" },
          vendorAccount: { value: "", confidence: 100, evidence: "test" },
          invoiceNumber: { value: "QA-1", confidence: 100, evidence: "test" },
          invoiceDate: { value: "2026-08-25", confidence: 100, evidence: "test" },
          purchaseOrderNumber: { value: "", confidence: 100, evidence: "test" },
          currency: { value: "USD", confidence: 100, evidence: "test" },
          subtotal: { value: 10, confidence: 100, evidence: "test" },
          tax: { value: 0, confidence: 100, evidence: "test" },
          shipping: { value: 0, confidence: 100, evidence: "test" },
          total: { value: 10, confidence: 100, evidence: "test" },
          lines: [{
            id: "line-1",
            catalogPartId: RUN_ID,
            partNumber: { value: "QA-1", confidence: 100, evidence: "test" },
            description: { value: "QA serialized unit", confidence: 100, evidence: "test" },
            quantity: { value: 1, confidence: 100, evidence: "test" },
            unitOfMeasure: { value: "ea", confidence: 100, evidence: "test" },
            unitPrice: { value: 10, confidence: 100, evidence: "test" },
            lineTotal: { value: 10, confidence: 100, evidence: "test" },
          }],
          warnings: [],
        },
      }),
      loadMappings: async () => [{
        catalog_part_id: "00000000-0000-4000-8000-000000000005",
        normalized_part_number: "QA1",
        product_external_id: "99",
        uom_code: "ea",
      }],
      loadLocations: async () => ["471"],
      readConfiguration: async () => ({ database: "qa" }),
      createClient: () => ({}),
      inspectProvider: async (_client, { lines }) => ({
        pickingTypeId: 245,
        sourceLocationId: 4,
        destinationLocationId: 471,
        products: lines.map((line) => ({ ...line, productExternalId: 99, productName: line.description, uomExternalId: 1 })),
      }),
      stageReceipt: async (input) => ({
        inserted: true,
        providerRoute: input.providerRoute,
        receipt: {
          id: input.receiptId,
          invoiceRunId: RUN_ID,
          locationId: LOCATION_ID,
          locationName: "Chino Yard",
          status: "pending",
          version: 1,
          provider: "odoo",
          providerPickingName: "",
          lines: input.lines,
          units: input.units.map((unit) => ({ ...unit, status: "pending", partNumber: "QA-1", description: "QA serialized unit" })),
        },
      }),
      claimCommand: async () => true,
      ensureProviderReceipt: async (_client, { context: providerContext }) => ({
        pickingExternalId: "800",
        pickingName: "CHI/IN/QA",
        state: "done",
        lots: providerContext.products.flatMap((line) => line.serials.map((serial) => ({ externalId: "900", serialNumber: serial }))),
      }),
      confirmReceipt: async ({ providerResult }) => ({
        id: "00000000-0000-4000-8000-000000000006",
        status: "confirmed",
        providerPickingName: providerResult.pickingName,
        lines: [],
        units: [],
      }),
      qrOptions: { signingKey: Buffer.alloc(32, 7).toString("base64"), origin: "https://example.test" },
    },
  );

  assert.equal(handled, true);
  assert.equal(response.status, 200);
  assert.equal(response.payload.receipt.status, "confirmed");
  assert.equal(response.payload.receipt.providerPickingName, "CHI/IN/QA");
});

test("retired receive route exposes the stable 410 inventory error", async () => {
  const response = {};
  const handled = await handleInventoryApi(
      { method: "POST" },
      response,
      new URL(`http://localhost/api/office/invoice-extractions/${RUN_ID}/receive`),
      helpers({ idempotencyKey: "retired-route" }),
      { loadInvoice: async () => assert.fail("retired route must not read receipt state") },
  );
  assert.equal(handled, true);
  assert.equal(response.status, 410);
  assert.equal(response.payload.code, "LEGACY_ODOO_RECEIPT_INGRESS_RETIRED");
});

test("scan route hides malformed or tampered identities behind a stable 404", async () => {
  const response = {};
  await handleInventoryApi(
    { method: "POST" },
    response,
    new URL("http://localhost/api/inventory/resolve"),
    helpers({ code: "not-a-valid-signed-code" }),
    { qrOptions: { signingKey: Buffer.alloc(32, 7).toString("base64") } },
  );
  assert.equal(response.status, 404);
  assert.deepEqual(response.payload, {
    error: "Inventory identity was not found.",
    code: "inventory_not_found",
    retryable: false,
  });
});

test("Admin authority queue routes bounded reads and no-stock-change acknowledgement", async () => {
  const denied = {};
  await handleInventoryApi(
    { method: "GET" }, denied,
    new URL("http://localhost/api/office/inventory/authority-exceptions"),
    helpers(null),
    { listAuthorityExceptions: async () => assert.fail("Office request reached repository") },
  );
  assert.equal(denied.status, 403);
  assert.equal(denied.payload.code, "INVENTORY_AUTHORITY_ADMIN_REQUIRED");

  const admin = adminContext();
  const listed = {};
  await handleInventoryApi(
    { method: "GET" }, listed,
    new URL("http://localhost/api/office/inventory/authority-exceptions?page=1&limit=25"),
    helpers(null, admin),
    { listAuthorityExceptions: async () => ({ items: [], total: 0 }) },
  );
  assert.equal(listed.status, 200);
  assert.deepEqual(listed.payload, { items: [], total: 0, page: 1, limit: 25 });

  const resolved = {};
  await handleInventoryApi(
    { method: "POST", requestId: "authority-route" }, resolved,
    new URL(`http://localhost/api/office/inventory/authority-exceptions/${AUTHORITY_EXCEPTION_ID}/resolve`),
    helpers({ action: "acknowledge", reason: "Evidence reviewed", idempotencyKey: "authority-route-1" }, admin),
    { acknowledgeAuthorityException: async () => ({ kind: "resolved", exceptionId: AUTHORITY_EXCEPTION_ID, outcome: "resolved_without_stock_mutation" }) },
  );
  assert.equal(resolved.status, 200);
  assert.equal(resolved.payload.outcome, "resolved_without_stock_mutation");
});

test("physical confirmation route returns an application-owned receipt without an Odoo call", async () => {
  const response = {};
  let posted = false;
  await handleInventoryApi(
    { method: "POST" },
    response,
    new URL(`http://localhost/api/office/invoice-extractions/${RUN_ID}/confirm-receipt`),
    helpers({
      idempotencyKey: "route-local-post-1",
      expectedVersion: 2,
      confirmation: "all_received_undamaged",
      postingRoute: "no_purchase_order",
      noPurchaseOrderReason: "Supplier invoice arrived without a purchase order.",
    }),
    {
      loadInvoice: async () => ({
        id: RUN_ID,
        company_id: COMPANY_ID,
        location_id: LOCATION_ID,
        status: "reviewed",
        version: 2,
        reviewed_draft: {
          documentType: { value: "invoice", confidence: 100, evidence: "test" },
          vendorName: { value: "QA", confidence: 100, evidence: "test" },
          vendorAccount: { value: "", confidence: 100, evidence: "test" },
          invoiceNumber: { value: "QA-LOCAL-1", confidence: 100, evidence: "test" },
          invoiceDate: { value: "2026-08-25", confidence: 100, evidence: "test" },
          purchaseOrderNumber: { value: "", confidence: 100, evidence: "test" },
          currency: { value: "USD", confidence: 100, evidence: "test" },
          subtotal: { value: 10, confidence: 100, evidence: "test" },
          tax: { value: 0, confidence: 100, evidence: "test" },
          shipping: { value: 0, confidence: 100, evidence: "test" },
          total: { value: 10, confidence: 100, evidence: "test" },
          lines: [{
            id: "line-1",
            catalogPartId: RUN_ID,
            partNumber: { value: "LOCAL-1", confidence: 100, evidence: "test" },
            description: { value: "Local part", confidence: 100, evidence: "test" },
            quantity: { value: 1, confidence: 100, evidence: "test" },
            unitOfMeasure: { value: "ea", confidence: 100, evidence: "test" },
            unitPrice: { value: 10, confidence: 100, evidence: "test" },
            lineTotal: { value: 10, confidence: 100, evidence: "test" },
          }],
          warnings: [],
        },
      }),
      loadTrackingModes: async () => [{ catalogPartId: RUN_ID, trackingMode: "quantity" }],
      postReceipt: async (input) => {
        posted = true;
        return { kind: "posted", receipt: { id: input.receiptId, status: "posted", lineCount: 1, units: [], labelBatch: null } };
      },
    },
  );
  assert.equal(response.status, 200);
  assert.equal(response.payload.receipt.status, "posted");
  assert.equal(response.payload.replayed, false);
  assert.equal(posted, true);
});

test("physical confirmation route rejects an absent delivery attestation", async () => {
  const response = {};
  await handleInventoryApi(
    { method: "POST" },
    response,
    new URL(`http://localhost/api/office/invoice-extractions/${RUN_ID}/confirm-receipt`),
    helpers({ idempotencyKey: "route-no-attestation", expectedVersion: 2 }),
    {},
  );
  assert.equal(response.status, 400);
  assert.equal(response.payload.code, "validation_error");
});

test("purchase receipt route records line quantities through the canonical receipt writer", async () => {
  const response = {};
  const orderId = "00000000-0000-4000-8000-000000000011";
  const purchaseLineId = "00000000-0000-4000-8000-000000000012";
  let posted;
  await handleInventoryApi(
    { method: "POST" }, response,
    new URL(`http://localhost/api/office/inventory/purchasing/${orderId}/receipts`),
    helpers({ locationId: LOCATION_ID, expectedVersion: 2, idempotencyKey: "route-purchase-receipt", reference: "Packing slip",
      lines: [{ purchaseLineId, acceptedQuantity: 2, heldQuantity: 0, rejectedQuantity: 0, notReceivedQuantity: 1, outcome: "short", notes: "One missing", holdLocation: "", serialNumbers: [] }] }),
    {
      loadLocation: async () => ({ id: LOCATION_ID, company_id: COMPANY_ID }),
      readPurchaseOrder: async () => ({ id: orderId, location_id: LOCATION_ID, status: "ordered", version: 2, currency: "USD", lines: [{
        id: purchaseLineId, catalog_part_id: RUN_ID, part_number: "ROUTE-PART", description: "Route part", uom_code: "ea", current_uom_code: "ea",
        tracking_mode: "quantity", part_version: 1, quantity: "3", received_quantity: "0", cancelled_quantity: "0", unit_price: "4.0000",
      }] }),
      postReceipt: async (input) => { posted = input; return { kind: "posted", receipt: { id: input.receiptId, status: "posted", units: [] } }; },
    },
  );
  assert.equal(response.status, 200);
  assert.equal(response.payload.recorded, true);
  assert.equal(posted.lines[0].acceptedQuantity, 2);
  assert.equal(posted.receiptOutcomes[0].notReceivedQuantity, 1);
});

test("durable label manifest route returns a bounded immutable page", async () => {
  const response = {};
  await handleInventoryApi(
    { method: "GET" },
    response,
    new URL(`http://localhost/api/office/inventory/label-batches/${BATCH_ID}/items?limit=1`),
    helpers(null),
    {
      getBatch: async () => ({ id: BATCH_ID, status: "ready", itemCount: 1, locationId: LOCATION_ID }),
      listItems: async () => [{ id: "label-1", unitId: "unit-1", ordinal: 1, serialNumber: "WG-L-1" }],
    },
  );
  assert.equal(response.status, 200);
  assert.equal(response.payload.batch.id, BATCH_ID);
  assert.equal(response.payload.items[0].ordinal, 1);
  assert.equal(response.payload.nextCursor, null);
});

test("bounded stock list route uses authenticated scope", async () => {
  const response = {};
  const inputs = [];
  await handleInventoryApi(
    { method: "GET" },
    response,
    new URL("http://localhost/api/office/inventory/stock?q=filter&limit=25&sort=low_stock_first"),
    helpers(null),
    { listStock: async (nextInput) => { inputs.push(nextInput); return []; } },
  );
  assert.equal(response.status, 200);
  assert.deepEqual(response.payload.items, []);
  assert.deepEqual(inputs[0].companyIds, [COMPANY_ID]);
  assert.deepEqual(inputs[0].locationIds, []);
  assert.equal(inputs[0].isAdmin, true);
  assert.equal(inputs[0].queryText, "filter");
  assert.equal(inputs[0].limit, 25);
  assert.equal(inputs[0].sort, "low_stock_first");
});

test("part-location routes read company-wide details and create auditable serialized children", async () => {
  const readResponse = {};
  let readInput;
  await handleInventoryApi(
    { method: "GET" },
    readResponse,
    new URL(`http://localhost/api/office/inventory/parts/${RUN_ID}/locations/${LOCATION_ID}/units`),
    helpers(null),
    {
      read: async (input) => {
        readInput = input;
        return { part: { catalogPartId: RUN_ID }, location: { locationId: LOCATION_ID }, units: [] };
      },
    },
  );
  assert.equal(readResponse.status, 200);
  assert.deepEqual(readInput.companyIds, [COMPANY_ID]);

  const createResponse = {};
  const events = [];
  await handleInventoryApi(
    { method: "POST", requestId: "serialize-route-1" },
    createResponse,
    new URL(`http://localhost/api/office/inventory/parts/${RUN_ID}/locations/${LOCATION_ID}/units`),
    {
      ...helpers({
        quantity: 2,
        confirmation: "physically_present_at_location",
        idempotencyKey: "serialize-route-two",
      }),
      emitAdministrativeAuditEvent: async (event) => { events.push(event); },
    },
    {
      qrOptions: { signingKey: Buffer.alloc(32, 4).toString("base64") },
      create: async () => ({ kind: "created", quantity: 2, replayed: false, batch: { id: BATCH_ID } }),
    },
  );
  assert.equal(createResponse.status, 201);
  assert.equal(createResponse.payload.quantity, 2);
  assert.deepEqual(events, [{
    type: "inventory_serialized_units_created",
    requestId: "serialize-route-1",
    actorId: ACTOR_ID,
    catalogPartId: RUN_ID,
    locationId: LOCATION_ID,
    quantity: 2,
    replayed: false,
  }]);
});

test("aggregate stock-intake route posts scoped physical inventory and audits the replay result", async () => {
  const response = {}; const events = []; let command;
  await handleInventoryApi(
    { method: "POST", requestId: "aggregate-intake-route-1" }, response,
    new URL(`http://localhost/api/office/inventory/parts/${RUN_ID}/locations/${LOCATION_ID}/stock-intake`),
    { ...helpers({ quantity: 4, uomCode: "ea", trackingMode: "quantity",
      confirmation: "physically_present_at_location", idempotencyKey: "aggregate-route-four" }),
    emitAdministrativeAuditEvent: async (event) => { events.push(event); } },
    { postIntake: async (input) => { command = input; return { kind: "posted", receiptId: BATCH_ID, quantity: 4 }; } },
  );
  assert.equal(response.status, 201);
  assert.equal(response.payload.replayed, false);
  assert.deepEqual(command.locationIds, [LOCATION_ID]);
  assert.deepEqual(events, [{ type: "inventory_aggregate_stock_received", requestId: "aggregate-intake-route-1",
    actorId: ACTOR_ID, catalogPartId: RUN_ID, locationId: LOCATION_ID, quantity: 4,
    trackingMode: "quantity", replayed: false }]);
});

test("inventory master route accepts only master-match purpose and preserves authorized scope", async () => {
  const response = {};
  let locationScope;
  let catalogSearch;
  const handled = await handleInventoryApi(
    { method: "GET" },
    response,
    new URL(`http://localhost/api/office/inventory/catalog?q=filter&locationId=${LOCATION_ID}&purpose=master_match`),
    helpers(null),
    {
      findLocation: async (scope) => {
        locationScope = scope;
        return { id: LOCATION_ID, company_id: COMPANY_ID };
      },
      searchCatalog: async (companyId, input) => {
        catalogSearch = { companyId, input };
        return { catalogAvailable: true, items: [{ id: "catalog-part-1" }] };
      },
    },
  );

  assert.equal(handled, true);
  assert.equal(response.status, 200);
  assert.deepEqual(locationScope.companyIds, [COMPANY_ID]);
  assert.deepEqual(locationScope.locationIds, [LOCATION_ID]);
  assert.deepEqual(catalogSearch, {
    companyId: COMPANY_ID,
    input: { text: "filter", locationId: LOCATION_ID, limit: 8, purpose: "master_match" },
  });

  const invalidResponse = {};
  let invalidSearched = false;
  await handleInventoryApi(
    { method: "GET" },
    invalidResponse,
    new URL(`http://localhost/api/office/inventory/catalog?q=filter&locationId=${LOCATION_ID}&purpose=request`),
    helpers(null),
    {
      findLocation: async () => {
        invalidSearched = true;
        return { id: LOCATION_ID, company_id: COMPANY_ID };
      },
    },
  );
  assert.equal(invalidResponse.status, 400);
  assert.equal(invalidResponse.payload.code, "validation_error");
  assert.equal(invalidSearched, false);
});

test("serialized-child detail route returns the canonical timeline projection", async () => {
  const response = {};
  let readInput;
  await handleInventoryApi(
    { method: "GET" },
    response,
    new URL(`http://localhost/api/office/inventory/units/${RUN_ID}`),
    helpers(null),
    {
      readUnit: async (input) => {
        readInput = input;
        return {
          id: RUN_ID,
          serialNumber: "WG-S-ROUTE-1",
          events: [{ type: "receipt_recorded", at: "2026-08-28T00:00:00.000Z" }],
        };
      },
    },
  );
  assert.equal(response.status, 200);
  assert.equal(response.payload.serialNumber, "WG-S-ROUTE-1");
  assert.deepEqual(readInput.companyIds, [COMPANY_ID]);
  assert.equal(readInput.isAdmin, true);
});

test("opening-count upload route forwards authenticated scope and preserves a reviewable draft", async () => {
  const response = {};
  let input;
  const events = [];
  const bytes = Buffer.from("test");
  await handleInventoryApi(
    { method: "POST" },
    response,
    new URL("http://localhost/api/office/inventory/count-imports"),
    {
      ...helpers({
      locationId: LOCATION_ID,
      sourceFileName: "opening-count.xlsx",
      sourceContentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      sourceSizeBytes: bytes.length,
      sourceFileBase64: bytes.toString("base64"),
      sourceSha256: createHash("sha256").update(bytes).digest("hex"),
      rows: [{ sourceRow: 4, partNumber: "PART-1", partName: "Part", quantity: "3" }],
      }),
      emitAdministrativeAuditEvent: async (event) => { events.push(event); },
    },
    {
      parseWorkbook: async () => [{ sourceRow: 4, partNumber: "PART-1", partName: "Part", quantity: "3" }],
      findLocation: async () => ({ id: LOCATION_ID, company_id: COMPANY_ID }),
      encryptFile: () => ({ ciphertext: bytes, iv: Buffer.alloc(12), authTag: Buffer.alloc(16), keyVersion: "test-v1" }),
      createImport: async (nextInput) => {
        input = nextInput;
        return { kind: "created", import: { id: COUNT_ID, locationId: LOCATION_ID, status: "draft", readyCount: 1, appliedCount: 0 } };
      },
    },
  );
  assert.equal(response.status, 201);
  assert.equal(response.payload.import.status, "draft");
  assert.equal(response.payload.import.appliedCount, 0);
  assert.deepEqual(input.companyIds, [COMPANY_ID]);
  assert.deepEqual(input.locationIds, [LOCATION_ID]);
  assert.equal(input.actorId, ACTOR_ID);
  assert.equal(input.rows[0].quantity, 3);
  assert.deepEqual(events, [{
    type: "inventory_count_upload",
    requestId: null,
    actorId: ACTOR_ID,
    importId: COUNT_ID,
    locationId: LOCATION_ID,
    replayed: false,
  }]);
});

test("opening-count apply route requires physical attestation and calls the scoped transaction", async () => {
  const response = {};
  let input;
  const events = [];
  await handleInventoryApi(
    { method: "POST" },
    response,
    new URL(`http://localhost/api/office/inventory/count-imports/${COUNT_ID}/apply`),
    {
      ...helpers({ expectedVersion: 2, confirmation: "physically_counted" }, adminContext()),
      emitAdministrativeAuditEvent: async (event) => { events.push(event); },
    },
    {
      applyImport: async (nextInput) => {
        input = nextInput;
        return { kind: "applied", import: { id: COUNT_ID, locationId: LOCATION_ID, status: "applied", appliedCount: 1 } };
      },
      qrOptions: { signingKey: Buffer.alloc(32, 4).toString("base64"), origin: "https://example.test" },
    },
  );
  assert.equal(response.status, 200);
  assert.equal(response.payload.import.status, "applied");
  assert.deepEqual(input.companyIds, [COMPANY_ID]);
  assert.deepEqual(input.locationIds, [LOCATION_ID]);
  assert.equal(input.actorId, ACTOR_ID);
  assert.equal(input.expectedVersion, 2);
  assert.deepEqual(events, [{
    type: "inventory_count_apply",
    requestId: null,
    actorId: ACTOR_ID,
    importId: COUNT_ID,
    locationId: LOCATION_ID,
    replayed: false,
  }]);
});

test("opening-count line review emits structured audit after successful resolution", async () => {
  const response = {};
  const events = [];
  await handleInventoryApi(
    { method: "PATCH", requestId: "request-123" },
    response,
    new URL(`http://localhost/api/office/inventory/count-imports/${COUNT_ID}/lines/${COUNT_LINE_ID}`),
    {
      ...helpers({ action: "ignore", expectedVersion: 2 }),
      emitAdministrativeAuditEvent: async (event) => { events.push(event); },
    },
    {
      resolveLine: async () => ({
        kind: "updated",
        import: { id: COUNT_ID, locationId: LOCATION_ID, version: 3 },
      }),
    },
  );
  assert.equal(response.status, 200);
  assert.deepEqual(events, [{
    type: "inventory_count_line_review",
    requestId: "request-123",
    actorId: ACTOR_ID,
    importId: COUNT_ID,
    lineId: COUNT_LINE_ID,
    locationId: LOCATION_ID,
    action: "ignore",
  }]);
});

test("opening-count line review refuses an unreviewed master part at the route boundary", async () => {
  const response = {};
  const events = [];
  await handleInventoryApi(
    { method: "PATCH", requestId: "request-unreviewed" },
    response,
    new URL(`http://localhost/api/office/inventory/count-imports/${COUNT_ID}/lines/${COUNT_LINE_ID}`),
    {
      ...helpers({
        action: "match",
        expectedVersion: 2,
        catalogPartId: RUN_ID,
        quantity: 4,
        binLocation: "A1",
        targetPositionId: "70000000-0000-4000-8000-000000000007",
      }),
      emitAdministrativeAuditEvent: async (event) => { events.push(event); },
    },
    { resolveLine: async () => ({ kind: "tracking_required" }) },
  );
  assert.equal(response.status, 409);
  assert.equal(response.payload.code, "INVENTORY_COUNT_TRACKING_REQUIRED");
  assert.deepEqual(events, []);
});

test("opening-count apply route rejects a missing physical attestation", async () => {
  const response = {};
  await handleInventoryApi(
    { method: "POST" },
    response,
    new URL(`http://localhost/api/office/inventory/count-imports/${COUNT_ID}/apply`),
    helpers({ expectedVersion: 2 }),
    { qrOptions: { signingKey: Buffer.alloc(32, 4).toString("base64") } },
  );
  assert.equal(response.status, 400);
  assert.equal(response.payload.code, "validation_error");
});

test("inventory workbook download keeps tenant scope and emits RFC 5987 Unicode filename", async () => {
  const response = {
    writeHead(status, headers) { this.status = status; this.headers = headers; },
    end(body) { this.body = body; },
  };
  let input;
  let audited;
  await handleInventoryApi(
    { method: "GET" },
    response,
    new URL(`http://localhost/api/office/inventory/count-imports/${COUNT_ID}/file`),
    helpers(null),
    {
      getImportFile: async (nextInput) => {
        input = nextInput;
        return {
          id: COUNT_ID,
          company_id: COMPANY_ID,
          source_file_name: "count-🚚.xlsx",
          source_sha256: "a".repeat(64),
          source_content_type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          source_size_bytes: 4,
        };
      },
      decryptFile: () => Buffer.from("test"),
      auditDownload: async (event) => { audited = event; },
    },
  );
  assert.equal(response.status, 200);
  assert.deepEqual(input.companyIds, [COMPANY_ID]);
  assert.deepEqual(input.locationIds, [LOCATION_ID]);
  assert.equal(input.actorId, ACTOR_ID);
  assert.deepEqual(audited, { companyId: COMPANY_ID, importId: COUNT_ID, actorId: ACTOR_ID });
  assert.match(response.headers["content-disposition"], /filename="count-__\.xlsx"/);
  assert.match(response.headers["content-disposition"], /filename\*=UTF-8''count-%F0%9F%9A%9A\.xlsx/);
  assert.deepEqual(response.body, Buffer.from("test"));
});

test("inventory workbook download hides out-of-scope imports as 404", async () => {
  const response = {};
  await handleInventoryApi(
    { method: "GET" },
    response,
    new URL(`http://localhost/api/office/inventory/count-imports/${COUNT_ID}/file`),
    helpers(null),
    { getImportFile: async () => null },
  );
  assert.equal(response.status, 404);
  assert.equal(response.payload.code, "inventory_not_found");
});

test("download disposition strips header injection while retaining encoded Unicode", () => {
  const value = inventoryRouteInternals.inventoryDownloadDisposition("bad\r\n🚚.xlsx");
  assert.doesNotMatch(value, /[\r\n]/);
  assert.match(value, /filename\*=UTF-8''bad__%F0%9F%9A%9A\.xlsx/);
});

test("structured inventory audit sink failures are reported without replaying committed mutations", async () => {
  const failures = [];
  const emitted = await inventoryRouteInternals.emitInventoryAudit({
    emitAdministrativeAuditEvent: async () => { throw new Error("sink unavailable"); },
    logAuditFailure: (failure) => { failures.push(failure); },
  }, { type: "inventory_count_apply", requestId: "request-audit-1" });
  assert.equal(emitted, false);
  assert.deepEqual(failures, [{
    type: "inventory_audit_sink_failed",
    auditType: "inventory_count_apply",
    requestId: "request-audit-1",
    message: "sink unavailable",
  }]);
});

test("invoice history route returns server pagination inside authenticated scope", async () => {
  const response = {};
  let input;
  const handled = await handleInventoryApi(
    { method: "GET" },
    response,
    new URL("http://localhost/api/office/inventory/invoices?q=Rush&status=reviewed&page=2&limit=20"),
    helpers(null),
    {
      listHistory: async (nextInput) => {
        input = nextInput;
        return { items: [{ id: RUN_ID }], total: 21 };
      },
    },
  );
  assert.equal(handled, true);
  assert.equal(response.status, 200);
  assert.deepEqual(input.companyIds, [COMPANY_ID]);
  assert.deepEqual(input.locationIds, [LOCATION_ID]);
  assert.equal(input.isAdmin, false);
  assert.equal(input.offset, 20);
  assert.deepEqual(response.payload, { invoices: [{ id: RUN_ID }], page: 2, limit: 20, total: 21, pageCount: 2 });
});

test("part edit route returns the committed projection and emits supplemental audit", async () => {
  const response = {};
  const events = [];
  const body = { expectedVersion: 2, description: "Air valve", partNumber: "A-1", manufacturer: "Bendix", category: "Air", barcode: "123", uomCode: "ea", referenceNumbers: ["BW-1"] };
  const routeHelpers = helpers(body, adminContext());
  routeHelpers.emitAdministrativeAuditEvent = async (event) => events.push(event);
  const handled = await handleInventoryApi(
    { method: "PATCH", requestId: "request-part-edit" }, response,
    new URL("http://localhost/api/office/inventory/parts/33333333-3333-4333-8333-333333333333"), routeHelpers,
    { updatePart: async (input) => {
      assert.equal(input.uomCode, "ea");
      return { kind: "updated", part: { catalogPartId: "33333333-3333-4333-8333-333333333333", version: 3 } };
    } },
  );
  assert.equal(handled, true);
  assert.equal(response.status, 200);
  assert.equal(response.payload.part.version, 3);
  assert.deepEqual(events, [{ type: "inventory_part_updated", requestId: "request-part-edit", actorId: ACTOR_ID, catalogPartId: "33333333-3333-4333-8333-333333333333", version: 3 }]);
});

test("part create route returns catalog identity and emits supplemental audit", async () => {
  const response = {};
  const events = [];
  const body = { locationId: LOCATION_ID, description: "Air valve", partNumber: "A-1", uomCode: "ea" };
  const routeHelpers = helpers(body);
  routeHelpers.emitAdministrativeAuditEvent = async (event) => events.push(event);
  const handled = await handleInventoryApi(
    { method: "POST", requestId: "request-part-create" }, response,
    new URL("http://localhost/api/office/inventory/parts"), routeHelpers,
    {
      findLocation: async () => ({ company_id: COMPANY_ID }),
      createPart: async () => ({ kind: "created", part: { id: RUN_ID, partNumber: "A-1", uomCode: "ea" } }),
    },
  );
  assert.equal(handled, true);
  assert.equal(response.status, 201);
  assert.equal(response.payload.part.id, RUN_ID);
  assert.deepEqual(events, [{ type: "inventory_part_created", requestId: "request-part-create", actorId: ACTOR_ID, catalogPartId: RUN_ID, locationId: LOCATION_ID }]);
});

test("catalog UOM trigger conflicts return an actionable retryable response", async () => {
  const response = {};
  const body = { expectedVersion: 2, description: "Air valve", partNumber: "A-1", manufacturer: "Bendix", category: "Air", barcode: "123", uomCode: "ea", referenceNumbers: [] };
  const handled = await handleInventoryApi(
    { method: "PATCH", requestId: "request-uom-conflict" }, response,
    new URL("http://localhost/api/office/inventory/parts/33333333-3333-4333-8333-333333333333"), helpers(body, adminContext()),
    { updatePart: async () => { throw Object.assign(new Error("database detail"), { constraint: "catalog_uom_activity_uom_mismatch" }); } },
  );
  assert.equal(handled, true);
  assert.equal(response.status, 409);
  assert.deepEqual(response.payload, {
    error: "The inventory unit changed. Refresh the part and try again.",
    code: "CATALOG_UOM_CHANGED",
    retryable: true,
  });
});

test("database no-stock guards return a stable physical-mutation conflict", async () => {
  const response = {};
  const body = { locationId: LOCATION_ID, minimumAvailable: 1, targetQuantity: 2, alertEnabled: true };
  const handled = await handleInventoryApi(
    { method: "PATCH" }, response,
    new URL(`http://localhost/api/office/inventory/parts/${CATALOG_PART_ID}/stock-rule`), helpers(body),
    { save: async () => { throw Object.assign(new Error("database detail"), { constraint: "inventory_no_stock_physical_mutation" }); } },
  );
  assert.equal(handled, true);
  assert.equal(response.status, 409);
  assert.deepEqual(response.payload, {
    error: "This catalog entry does not represent physical inventory.",
    code: "INVENTORY_NO_STOCK_MUTATION",
    retryable: false,
  });
});


test("stock route returns scoped price attention, validates inputs and denies other roles", async () => {
  const item = { catalogPartId: CATALOG_PART_ID, issues: ["missing_internal_price"], locations: [{ locationId: LOCATION_ID, issues: ["missing_internal_price"] }] };
  const stock = Object.assign([item], { total: 1, counts: { all: 1, available: 0, reserved: 0, out: 1 } });
  const url = new URL(`http://localhost/api/office/inventory/stock?sort=part_asc&limit=1&catalogPartId=${CATALOG_PART_ID}`);
  const response = {};
  await handleInventoryApi({ method: "GET" }, response, url, helpers(), { listStock: async (scope) => {
    assert.deepEqual(scope.companyIds, [COMPANY_ID]);
    assert.equal(scope.sort, "part_asc");
    assert.equal(scope.catalogPartId, CATALOG_PART_ID);
    return stock;
  } });
  assert.equal(response.status, 200);
  assert.deepEqual(response.payload.items[0].issues, ["missing_internal_price"]);
  assert.deepEqual(response.payload.items[0].locations[0].issues, ["missing_internal_price"]);
  const invalid = {};
  await handleInventoryApi({ method: "GET" }, invalid, new URL("http://localhost/api/office/inventory/stock?sort=raw_sql"), helpers(), { listStock: () => assert.fail("Invalid sort reached repository") });
  assert.equal(invalid.status, 400);
  const invalidId = {};
  await handleInventoryApi({ method: "GET" }, invalidId, new URL("http://localhost/api/office/inventory/stock?catalogPartId=bad-id"), helpers(), { listStock: () => assert.fail("Invalid identity reached repository") });
  assert.equal(invalidId.status, 400);
  for (const role of ["mechanic", "surveillance"]) {
    const forbidden = {};
    const ctx = { ...context(), actor: { id: ACTOR_ID, role }, companyRoles: new Map([[COMPANY_ID, role]]) };
    await handleInventoryApi({ method: "GET" }, forbidden, url, helpers(null, ctx), { listStock: () => assert.fail("Unauthorized stock read") });
    assert.equal(forbidden.status, 403);
  }
});

test("standalone fill route records canonical measured evidence for assigned Office staff", async () => {
  const url = new URL(`http://localhost/api/office/inventory/parts/${CATALOG_PART_ID}/locations/${LOCATION_ID}/fill-events`);
  const body = { assetId: RUN_ID, sourcePositionId: BATCH_ID, occurredAt: "2026-10-02T12:00:00Z", quantity: "1.250", uomCode: "gal", idempotencyKey: "test-fill-01" };
  const response = {};
  const handled = await handleInventoryApi({ method: "POST" }, response, url, helpers(body, { ...context(), sessionMode: "standard" }), {
    authorizeFillVehicleRead: async () => {},
    createBulkFill: async (input) => {
      assert.equal(input.quantity, "1.25");
      assert.equal(input.actorId, ACTOR_ID);
      assert.equal(input.companyId, COMPANY_ID);
      assert.equal(input.locationId, LOCATION_ID);
      assert.equal(input.assetId, RUN_ID);
      return { event: { id: RUN_ID }, replayed: false };
    },
  });
  assert.equal(handled, true);
  assert.equal(response.status, 201);
  assert.equal(response.payload.event.id, RUN_ID);
});

test("fill evidence route enforces staff, shop and vehicle access and preserves cross-part filters", async () => {
  const url = new URL(`http://localhost/api/office/inventory/fill-events?locationId=${LOCATION_ID}&assetId=${RUN_ID}&activeOnly=true&uomCode=gal&from=2026-10-01&to=2026-10-31`);
  const office = { ...context(), sessionMode: "standard" };
  let queries = 0;
  const dependencies = {
    authorizeFillVehicleRead: async (_ctx, scope) => {
      assert.deepEqual(scope, { companyId: COMPANY_ID, locationId: LOCATION_ID, moduleKey: "workorders" });
    },
    workorderFillReadableLocations: async () => new Set([LOCATION_ID]),
    listBulkFills: async (input) => {
      queries += 1;
      assert.equal(input.catalogPartId, undefined);
      assert.equal(input.assetId, RUN_ID);
      assert.equal(input.activeOnly, true);
      assert.equal(input.includeWorkorder, true);
      assert.equal(input.uomCode, "gal");
      assert.equal(input.from, "2026-10-01");
      return { items: [], page: 1, hasMore: false };
    },
  };
  const approved = {};
  assert.equal(await handleInventoryApi({ method: "GET" }, approved, url, helpers({}, office), dependencies), true);
  assert.equal(approved.status, 200);
  for (const [roleContext, expected] of [
    [{ ...office, sessionMode: "kiosk" }, 403],
    [{ ...office, companyRoles: new Map([[COMPANY_ID, "mechanic"]]) }, 403],
    [{ ...office, locationIds: new Set() }, 404],
  ]) {
    const response = {};
    await handleInventoryApi({ method: "GET" }, response, url, helpers({}, roleContext), dependencies);
    assert.equal(response.status, expected);
  }
  const deniedVehicle = {};
  await handleInventoryApi({ method: "GET" }, deniedVehicle, url, helpers({}, office), {
    ...dependencies,
    authorizeFillVehicleRead: async () => { throw Object.assign(new Error("Denied"), { statusCode: 403 }); },
  });
  assert.equal(deniedVehicle.status, 403);
  assert.equal(queries, 1);
});

test("fill correction requires an explicit stock restoration and a scoped event id", async () => {
  const url = new URL(`http://localhost/api/office/inventory/parts/${CATALOG_PART_ID}/locations/${LOCATION_ID}/fill-events/${RUN_ID}/void`);
  const office = { ...context(), sessionMode: "standard" };
  const command = { reason: "Duplicate entry", idempotencyKey: "test-void-01" };
  let corrections = 0;
  const dependencies = {
    authorizeFillVehicleRead: async () => {},
    voidBulkFill: async (input) => {
      corrections += 1;
      assert.equal(input.fillEventId, RUN_ID);
      assert.equal(input.catalogPartId, CATALOG_PART_ID);
      assert.equal(input.companyId, COMPANY_ID);
      assert.equal(input.restoreStock, true);
      return { event: { id: RUN_ID, stockReturnId: BATCH_ID } };
    },
  };
  const invalid = {};
  await handleInventoryApi({ method: "POST" }, invalid, url, helpers(command, office), dependencies);
  assert.equal(invalid.status, 400);
  const accepted = {};
  await handleInventoryApi({ method: "POST" }, accepted, url, helpers({ ...command, restoreStock: true }, office), dependencies);
  assert.equal(accepted.status, 200);
  assert.equal(accepted.payload.event.stockReturnId, BATCH_ID);
  assert.equal(corrections, 1);
});

test("workorder fill references approved usage without reaching standalone stock posting", async () => {
  const url = new URL(`http://localhost/api/office/inventory/parts/${CATALOG_PART_ID}/locations/${LOCATION_ID}/fill-events`);
  const office = { ...context(), sessionMode: "standard" };
  const body = { source: "workorder", aggregateUsageId: RUN_ID, occurredAt: "2026-10-02T12:00:00Z",
    quantity: "1.250", uomCode: "gal", idempotencyKey: "test-workorder-fill-01" };
  const response = {};
  await handleInventoryApi({ method: "POST" }, response, url, helpers(body, office), {
    authorizeFillVehicleRead: async () => {},
    workorderFillReadableLocations: async () => new Set([LOCATION_ID]),
    createBulkFill: async () => { throw new Error("An annotation must not issue new stock."); },
    createWorkorderBulkFill: async (input) => {
      assert.equal(input.aggregateUsageId, RUN_ID);
      assert.equal(input.companyId, COMPANY_ID);
      assert.equal(input.quantity, "1.25");
      return { event: { id: BATCH_ID, source: "workorder" }, replayed: false };
    },
  });
  assert.equal(response.status, 201);
  assert.equal(response.payload.event.source, "workorder");
});
