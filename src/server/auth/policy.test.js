import assert from "node:assert/strict";
import test from "node:test";
import { PERMISSION } from "./permissions.js";
import { permissionForRequest } from "./policy.js";

test("public auth and OAuth callback routes require no app permission", () => {
  assert.equal(permissionForRequest("POST", "/api/auth/sign-in/username"), null);
  assert.equal(permissionForRequest("GET", "/api/integrations/samsara/oauth/callback"), null);
  assert.equal(permissionForRequest("GET", "/api/invitations/token"), null);
  assert.equal(permissionForRequest("POST", "/api/invitations/token/accept"), null);
  assert.equal(permissionForRequest("GET", "/api/kiosk/context"), null);
  assert.equal(permissionForRequest("GET", "/api/customer-portal/document"), null);
  assert.equal(permissionForRequest("POST", "/api/customer-portal/responses"), null);
  assert.equal(permissionForRequest("GET", "/api/customer-portal/chat"), null);
  assert.equal(permissionForRequest("POST", "/api/customer-portal/chat"), null);
});

test("route families map to domain permissions", () => {
  assert.equal(permissionForRequest("GET", "/api/mechanic/dashboard"), PERMISSION.WORKORDER_MECHANIC);
  assert.equal(permissionForRequest("PATCH", "/api/office/workorders/1"), PERMISSION.WORKORDER_OFFICE);
  assert.equal(permissionForRequest("GET", "/api/office/invoice-extractions/run-1/source"), PERMISSION.WORKORDER_OFFICE);
  assert.equal(permissionForRequest("POST", "/api/office/invoice-extractions/run-1/receive"), PERMISSION.WORKORDER_OFFICE);
  assert.equal(permissionForRequest("POST", "/api/office/invoice-extractions/run-1/post-inventory"), PERMISSION.WORKORDER_OFFICE);
  assert.equal(permissionForRequest("GET", "/api/office/inventory/stock"), PERMISSION.WORKORDER_OFFICE);
  assert.equal(permissionForRequest("GET", "/api/office/inventory/parts/part-1/commercial"), PERMISSION.INVENTORY_COST_READ);
  assert.equal(permissionForRequest("PUT", "/api/office/inventory/parts/part-1/prices/internal"), PERMISSION.INVENTORY_PRICE_WRITE);
  assert.equal(permissionForRequest("PUT", "/api/office/inventory/batches/batch-1/cost"), PERMISSION.INVENTORY_PRICE_WRITE);
  assert.equal(permissionForRequest("POST", "/api/office/inventory/locations/location-1/positions"), PERMISSION.INVENTORY_LOCATION_MANAGE);
  assert.equal(permissionForRequest("PATCH", "/api/office/inventory/positions/position-1"), PERMISSION.INVENTORY_LOCATION_MANAGE);
  assert.equal(permissionForRequest("POST", "/api/office/inventory/parts/part-1/locations/location-1/moves"), PERMISSION.INVENTORY_LOCATION_MANAGE);
  assert.equal(permissionForRequest("POST", "/api/office/inventory/locations/location-1/position-counts"), PERMISSION.INVENTORY_LOCATION_MANAGE);
  assert.equal(permissionForRequest("PUT", "/api/office/inventory/position-counts/count-1/lines/line-1"), PERMISSION.INVENTORY_LOCATION_MANAGE);
  assert.equal(permissionForRequest("POST", "/api/office/inventory/position-counts/count-1/apply"), PERMISSION.INVENTORY_COUNT_APPLY);
  assert.equal(permissionForRequest("GET", "/api/office/inventory/receipts/receipt-1/labels"), PERMISSION.WORKORDER_OFFICE);
  assert.equal(permissionForRequest("POST", "/api/office/inventory/count-imports/import-1/apply"), PERMISSION.INVENTORY_COUNT_APPLY);
  assert.equal(permissionForRequest("POST", "/api/inventory/resolve"), PERMISSION.AUTHENTICATED);
  assert.equal(
    permissionForRequest("POST", "/api/workorders/workorder-1/inventory-units/issue"),
    PERMISSION.AUTHENTICATED,
  );
  assert.equal(permissionForRequest("GET", "/api/workorder-drafts"), PERMISSION.WORKORDER_OFFICE);
  assert.equal(permissionForRequest("POST", "/api/workorder-drafts/1/takeover"), PERMISSION.WORKORDER_OFFICE);
  assert.equal(permissionForRequest("POST", "/api/integrations/samsara/sync"), PERMISSION.INTEGRATION_ADMIN);
  assert.equal(permissionForRequest("POST", "/api/parts-helper/live-prices"), PERMISSION.PART_PRICE);
  assert.equal(permissionForRequest("GET", "/api/parts-helper/catalog"), PERMISSION.PART_IDENTIFY);
  assert.equal(permissionForRequest("GET", "/api/parts-helper/repair-suggestions"), PERMISSION.PART_IDENTIFY);
  assert.equal(permissionForRequest("GET", "/api/vehicles/1"), PERMISSION.VEHICLE_READ);
  assert.equal(permissionForRequest("POST", "/api/vehicles/manual"), PERMISSION.VEHICLE_MANUAL_CREATE);
  assert.equal(permissionForRequest("POST", "/api/vehicles/1/live-location"), PERMISSION.VEHICLE_LOCATION_REFRESH);
  assert.equal(permissionForRequest("GET", "/api/jobs/job-1/pdf"), PERMISSION.PRINT_MANAGE);
  assert.equal(permissionForRequest("GET", "/api/workorders/workorder-1/print-archives"), PERMISSION.PRINT_MANAGE);
  assert.equal(permissionForRequest("GET", "/api/print-settings"), PERMISSION.PRINT_MANAGE);
  assert.equal(permissionForRequest("GET", "/api/printers"), PERMISSION.AUTHENTICATED);
  assert.equal(permissionForRequest("POST", "/api/proofreading/check"), PERMISSION.AUTHENTICATED);
  assert.equal(permissionForRequest("POST", "/api/companies"), PERMISSION.LOCATION_ADMIN);
  assert.equal(permissionForRequest("GET", "/api/mechanic/chat-media/attachment-1"), PERMISSION.WORKORDER_CHAT_READ);
  assert.equal(permissionForRequest("GET", "/api/unknown"), PERMISSION.AUTHENTICATED);
  assert.equal(
    permissionForRequest("GET", "/api/workorders/workorder-1/modules/odoo/readiness"),
    PERMISSION.AUTHENTICATED,
  );
  assert.equal(permissionForRequest("GET", "/api/admin/locations"), PERMISSION.ADMIN_MANAGE);
  assert.equal(permissionForRequest("POST", "/api/kiosk/event"), PERMISSION.AUTHENTICATED);
  assert.equal(permissionForRequest("GET", "/api/customer-documents/revisions/1"), PERMISSION.CUSTOMER_DOCUMENT_READ);
  assert.equal(permissionForRequest("POST", "/api/customer-documents/revisions"), PERMISSION.CUSTOMER_DOCUMENT_WRITE);
});

test("pricing previews and reusable tax profiles use financial permissions", () => {
  assert.equal(permissionForRequest("POST", "/api/office/inventory/parts/part-1/pricing-preview"), PERMISSION.INVENTORY_COST_READ);
  assert.equal(permissionForRequest("GET", "/api/office/inventory/tax-profiles"), PERMISSION.INVENTORY_COST_READ);
  assert.equal(permissionForRequest("POST", "/api/office/inventory/tax-profiles"), PERMISSION.INVENTORY_PRICE_WRITE);
  assert.equal(permissionForRequest("PUT", "/api/office/inventory/tax-profiles/profile-1"), PERMISSION.INVENTORY_PRICE_WRITE);
  assert.equal(permissionForRequest("PATCH", "/api/office/inventory/tax-profiles/profile-1/archive"), PERMISSION.INVENTORY_PRICE_WRITE);
});


test("customer selection reads reach company-role checks while directory writes remain Office-only", () => {
  assert.equal(permissionForRequest("GET", "/api/customers"), PERMISSION.AUTHENTICATED);
  assert.equal(permissionForRequest("GET", "/api/customers/customer-1/contacts"), PERMISSION.AUTHENTICATED);
  for (const method of ["POST", "PATCH", "DELETE"]) {
    assert.equal(permissionForRequest(method, "/api/customers"), PERMISSION.WORKORDER_OFFICE);
  }
});

test("financial reports and exports require inventory cost permission", () => {
  for (const path of ["/api/office/reports/run", "/api/office/reports/attention", "/api/office/reports/ask", "/api/office/reports/export"]) {
    assert.equal(permissionForRequest("POST", path), PERMISSION.INVENTORY_COST_READ);
  }
});

test('Ask route family requires staff authentication before scoped domain checks', () => {
  for (const [method, path] of [['GET', '/api/ask/context'], ['POST', '/api/ask/conversations'], ['GET', '/api/ask/runs/id/export']]) {
    assert.equal(permissionForRequest(method, path), PERMISSION.AUTHENTICATED);
  }
});
