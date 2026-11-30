import test from "node:test";
import assert from "node:assert/strict";
import { PERMISSION } from "../../auth/permissions.js";
import { authorizeReportScope } from "./reports-scope.js";

const companyId = "10000000-0000-4000-8000-000000000001";
const locationId = "20000000-0000-4000-8000-000000000001";
const otherLocationId = "20000000-0000-4000-8000-000000000002";
const definition = { companyId, locationIds: [locationId] };

function context(role = "office", overrides = {}) {
  return {
    actor: { id: "actor" }, sessionMode: "standard", companyIds: new Set([companyId]), companyRoles: new Map([[companyId, role]]),
    locationIds: new Set([locationId]), permissions: new Set([PERMISSION.INVENTORY_COST_READ]), ...overrides,
  };
}

function client(locations = [{ id: locationId, company_id: companyId, name: "Chino" }]) {
  return { query: async (sql) => sql.includes("from companies") ? { rows: [{ id: companyId, name: "Shop Co" }] } : { rows: locations } };
}

test("allows office assigned locations and admin company locations", async () => {
  const office = await authorizeReportScope(definition, context(), { client: client() });
  assert.deepEqual(office.locationIds, [locationId]);
  const admin = await authorizeReportScope({ ...definition, locationIds: [otherLocationId] }, context("admin", { locationIds: new Set() }), { client: client([{ id: otherLocationId, company_id: companyId, name: "Pomona" }]) });
  assert.deepEqual(admin.locationIds, [otherLocationId]);
});

test("fails closed for kiosk, non-financial roles, revoked permission, and unassigned office location", async () => {
  await assert.rejects(authorizeReportScope(definition, context("office", { sessionMode: "kiosk" }), { client: client() }), (error) => error.code === "REPORTS_FORBIDDEN");
  await assert.rejects(authorizeReportScope(definition, context("mechanic"), { client: client() }), (error) => error.code === "REPORTS_FORBIDDEN");
  await assert.rejects(authorizeReportScope(definition, context("office", { permissions: new Set() }), { client: client() }), (error) => error.code === "REPORTS_FORBIDDEN");
  await assert.rejects(authorizeReportScope({ ...definition, locationIds: [otherLocationId] }, context(), { client: client([{ id: otherLocationId, company_id: companyId, name: "Pomona" }]) }), (error) => error.code === "inventory_not_found");
});

test("does not reveal missing, inactive, or cross-company report locations", async () => {
  await assert.rejects(authorizeReportScope(definition, context(), { client: client([]) }), (error) => error.code === "inventory_not_found");
});
