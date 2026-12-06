import test from "node:test";
import assert from "node:assert/strict";
import {
  createCustomerRepairLink,
  readCustomerRepairPortal,
  readCustomerTruckReport,
  respondToCustomerRepairEstimate,
  repairCustomerStatus,
} from "./customer-repair-portal.service.js";
import { permissionsForRole } from "../../auth/permissions.js";
const companyId = "10000000-0000-4000-8000-000000000001";
const locationId = "20000000-0000-4000-8000-000000000001";
const workorderId = "30000000-0000-4000-8000-000000000001";
const revisionId = "40000000-0000-4000-8000-000000000001";
const token = "a".repeat(43);
test("repair portal uses customer-safe status descriptions", () => {
  assert.equal(repairCustomerStatus("parts_requested"), "Waiting for parts");
  assert.equal(repairCustomerStatus("odoo_entered"), "Complete");
  assert.equal(repairCustomerStatus("unknown_internal_state"), "In progress");
});
test("invalid repair capability never reaches repository", async () => {
  await assert.rejects(
    readCustomerRepairPortal(
      "invalid",
      {},
      { read: () => assert.fail("called") },
    ),
    (e) => e.statusCode === 404,
  );
});
test("repair response binds exact displayed revision without accepting scope/capability injection", async () => {
  let captured;
  await respondToCustomerRepairEstimate(
    token,
    {
      revisionId,
      response: "accepted",
      customerName: "Customer",
      idempotencyKey: "response-001",
    },
    { respond: async (c) => ((captured = c), { ok: true }) },
  );
  assert.equal(captured.revisionId, revisionId);
  assert.equal(captured.rawToken, token);
  await assert.rejects(
    respondToCustomerRepairEstimate(token, {
      revisionId,
      response: "accepted",
      customerName: "Customer",
      idempotencyKey: "response-001",
      workorderId,
    }),
  );
});
test("repair grant denies unauthenticated creation before repository", async () => {
  await assert.rejects(
    createCustomerRepairLink(
      { actor: null },
      workorderId,
      {
        companyId,
        locationId,
        expiresAt: new Date(Date.now() + 86400000).toISOString(),
        idempotencyKey: "repair-create-001",
      },
      { create: () => assert.fail("called") },
    ),
  );
});
test("repair grant defaults to job-only and opt-in changes the hashed command", async () => {
  const context = {
    actor: { id: "50000000-0000-4000-8000-000000000001", role: "office" },
    companyIds: new Set([companyId]), companyRoles: new Map([[companyId, "office"]]),
    locationIds: new Set([locationId]), permissions: permissionsForRole("office"),
  };
  const commands = [];
  const deps = {
    requireWorkorderAccess: async () => ({ companyId, locationId }),
    create: async (command) => (commands.push(command), { grant: { id: workorderId }, rawToken: null }),
  };
  const base = { companyId, locationId, expiresAt: new Date(Date.now() + 86400000).toISOString() };
  await createCustomerRepairLink(context, workorderId, { ...base, idempotencyKey: "job-only-001" }, deps);
  await createCustomerRepairLink(context, workorderId, { ...base, idempotencyKey: "truck-report-001", includeTruckReport: true }, deps);
  assert.equal(commands[0].includeTruckReport, false);
  assert.equal(commands[1].includeTruckReport, true);
  assert.notEqual(commands[0].requestHash, commands[1].requestHash);
});
test("truck report rejects malformed opaque cursors before repository access", async () => {
  await assert.rejects(
    readCustomerTruckReport(token, { cursor: Buffer.from('{"id":"bad","completedAt":"2026-11-30T00:00:00Z"}').toString("base64url") }, {
      readTruckReport: () => assert.fail("called"),
    }),
    (error) => error.statusCode === 400 && error.code === "CUSTOMER_TRUCK_REPORT_PAGE_INVALID",
  );
});
