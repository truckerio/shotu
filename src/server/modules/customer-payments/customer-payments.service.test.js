import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { recordStaffInvoicePayment } from "./customer-payments.service.js";

test("payment date uses the shop day at the UTC midnight boundary", async (context) => {
  context.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-06T00:30:00Z") });
  const actorId = randomUUID();
  const companyId = randomUUID();
  const revisionId = randomUUID();
  const requestContext = {
    actor: { id: actorId, role: "office" },
    companyIds: new Set([companyId]),
    companyRoles: new Map([[companyId, "office"]]),
  };
  let saved = 0;
  const dependencies = {
    resolveWorkorderModule: async () => ({ mode: "full" }),
    readStaffRevision: async () => ({ id: revisionId, companyId, documentType: "invoice", currency: "USD" }),
    appendPayment: async () => {
      saved++;
      return { invoice: { revision_id: revisionId, currency: "USD", total_amount: "200", received: "100", version: 2, confirmed: true }, eventId: randomUUID() };
    },
  };
  const command = {
    kind: "receipt", method: "cash", amount: "100", expectedVersion: 1, currency: "USD", idempotencyKey: randomUUID(),
  };
  await assert.rejects(recordStaffInvoicePayment(requestContext, revisionId, { ...command, date: "2026-12-06" }, dependencies), { code: "INVALID_REQUEST" });
  assert.equal(saved, 0);
  const recorded = await recordStaffInvoicePayment(requestContext, revisionId, { ...command, date: "2026-12-05" }, dependencies);
  assert.equal(saved, 1);
  assert.equal(recorded.calendarDate, "2026-12-05");
});
