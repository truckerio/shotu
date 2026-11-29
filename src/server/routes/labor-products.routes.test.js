import assert from "node:assert/strict";
import test from "node:test";
import { handleLaborProductsApi } from "./labor-products.routes.js";

const LOCATION_ID = "33333333-3333-4333-8333-333333333333";
const PRODUCT_ID = "44444444-4444-4444-8444-444444444444";
const COMPANY_ID = "11111111-1111-4111-8111-111111111111";

function harness(method, path, body = {}) {
  const responses = [];
  const events = [];
  return {
    req: { method, requestId: "request-1" }, res: {}, url: new URL(path, "http://localhost"), responses, events,
    helpers: {
      requestContext: {
        actor: { id: "admin-1", role: "admin" },
        companyIds: new Set([COMPANY_ID]),
        companyRoles: new Map([[COMPANY_ID, "admin"]]),
        locationIds: new Set(),
        sessionMode: "standard",
      },
      readBody: async () => body,
      sendJson: (_res, status, payload) => responses.push({ status, payload }),
      emitAdministrativeAuditEvent: async (event) => events.push(event),
    },
  };
}

test("labor routes keep the agreed list, create, and pin envelopes", async () => {
  const item = { id: PRODUCT_ID, name: "Diagnostics", code: "DIAG", uomCode: "hr", pinned: false };
  const list = harness("GET", `/api/labor-products?locationId=${LOCATION_ID}`);
  await handleLaborProductsApi(list.req, list.res, list.url, list.helpers, {
    findLocation: async () => ({ id: LOCATION_ID, company_id: COMPANY_ID }),
    listProducts: async () => [item],
  });
  assert.deepEqual(list.responses, [{ status: 200, payload: { items: [item], canCreate: true, canPin: true, canEditTax: true } }]);

  const create = harness("POST", "/api/labor-products", { locationId: LOCATION_ID, name: "Diagnostics" });
  await handleLaborProductsApi(create.req, create.res, create.url, create.helpers, {
    findLocation: async () => ({ id: LOCATION_ID, company_id: COMPANY_ID }),
    createProduct: async () => ({ kind: "created", product: item }),
  });
  assert.deepEqual(create.responses, [{ status: 201, payload: { item } }]);
  assert.deepEqual(create.events, [{
    type: "labor_product_created",
    requestId: "request-1",
    actorId: "admin-1",
    laborProductId: PRODUCT_ID,
    locationId: LOCATION_ID,
  }]);

  const pin = harness("PATCH", `/api/labor-products/${PRODUCT_ID}`, { locationId: LOCATION_ID, pinned: true });
  await handleLaborProductsApi(pin.req, pin.res, pin.url, pin.helpers, {
    findLocation: async () => ({ id: LOCATION_ID, company_id: COMPANY_ID }),
    setPinned: async () => ({ ...item, pinned: true }),
  });
  assert.deepEqual(pin.responses, [{ status: 200, payload: { item: { ...item, pinned: true } } }]);
  assert.deepEqual(pin.events, [{
    type: "labor_product_pin_changed",
    requestId: "request-1",
    actorId: "admin-1",
    laborProductId: PRODUCT_ID,
    locationId: LOCATION_ID,
    pinned: true,
  }]);
});

test("labor PATCH routes reviewed tax category edits through the versioned admin command", async () => {
  const edit = harness("PATCH", `/api/labor-products/${PRODUCT_ID}`, {
    locationId: LOCATION_ID, expectedVersion: 2, taxCategoryCode: "ordinary_repair_labor",
  });
  await handleLaborProductsApi(edit.req, edit.res, edit.url, edit.helpers, {
    findLocation: async () => ({ id: LOCATION_ID, company_id: COMPANY_ID }),
    updateTaxCategory: async (input) => ({ kind: "updated", product: {
      id: input.productId, version: 3, taxCategoryCode: input.taxCategoryCode,
    } }),
  });
  assert.equal(edit.responses[0].payload.item.taxCategoryCode, "ordinary_repair_labor");
  assert.deepEqual(edit.events, [{
    type: "labor_product_tax_category_changed",
    requestId: "request-1",
    actorId: "admin-1",
    laborProductId: PRODUCT_ID,
    locationId: LOCATION_ID,
    taxCategoryCode: "ordinary_repair_labor",
  }]);
});
