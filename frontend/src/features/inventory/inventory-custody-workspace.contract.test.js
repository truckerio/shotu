import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";

test("custody inventory reads server-derived stock and every queue through exact checkpoint pages", async () => {
  const source = await readFile(new URL("./InventoryCustodyWorkspace.jsx", import.meta.url), "utf8");
  assert.match(source, /\/api\/inventory-reuse\/stock/);
  assert.match(source, /\/api\/inventory-reuse\/queue/);
  assert.match(source, /\/stock\/\$\{encodeURIComponent\(selectedPart\.catalogPartId\)\}\/units/);
  assert.match(source, /companyId, locationId/);
  assert.match(source, /useCheckpointPages/);
  assert.match(source, /CheckpointCollection/);
  assert.match(source, /limit: PAGE_SIZE, page/);
  assert.match(source, /getItemKey: \(item\) => item\.catalogPartId/);
  assert.match(source, /<OperationalCollectionRow\s+\{\.\.\.rowProps\}/);
  assert.match(source, /<li \{\.\.\.rowProps\}/);
  assert.match(source, /Awaiting handoff/);
  assert.match(source, /Needs inspection/);
  assert.match(source, /Repair\/refurbish/);
  assert.match(source, /\["repair_refurbish", "Repair\/refurbish"\]/);
  assert.match(source, /Core returns/);
  assert.match(source, /Scrap approval/);
  assert.match(source, /Quarantine/);
  assert.match(source, /Completed/);
});

test("custody actions include concurrency and idempotency guards and leave errors visible", async () => {
  const source = await readFile(new URL("./InventoryCustodyWorkspace.jsx", import.meta.url), "utf8");
  for (const route of ["return", "receive", "route", "repair/start", "repair/complete", "release", "core-return", "scrap", "quarantine/resolve"]) assert.match(source, new RegExp(route.replace("/", "\\/")));
  assert.match(source, /custodyCommandBody/);
  assert.match(source, /idempotencyKey: crypto\.randomUUID\(\)/);
  assert.match(source, /error\.status === 409/);
  assert.match(source, /role="alert"/);
  assert.match(source, /custodyHolderType/);
  assert.match(source, /Not classified/);
});

test("physical receipt cannot be submitted until the exact scanned identity matches the removed unit", async () => {
  const source = await readFile(new URL("./InventoryCustodyWorkspace.jsx", import.meta.url), "utf8");
  assert.match(source, /const \[exactIdentityId, setExactIdentityId\]/);
  assert.match(source, /expectedId && scanned\.id !== expectedId/);
  assert.match(source, /\["receive", "repair\/complete"\]\.includes\(action\) && !exactIdentityId/);
  assert.match(source, /exactUnitId: exactIdentityId/);
  assert.match(source, /Scan or validate the exact QR or serial before receiving this part/);
  assert.match(source, /setExactIdentityId\(\"\"\)/);
  assert.match(source, /Matched serial/);
  assert.match(source, /aria-label="Next action"/);
  assert.match(source, /aria-label="Repair handler"/);
  assert.match(source, /receiptEvidence/);
});

test("awaiting handoff receives physical evidence before inspection or release", async () => {
  const source = await readFile(new URL("./InventoryCustodyWorkspace.jsx", import.meta.url), "utf8");
  assert.match(source, /return "Receive part"/);
  assert.match(source, /setAction\("receive"\)/);
  assert.match(source, /Scan or validate the exact QR or serial before receiving this part/);
  assert.match(source, /actualHolderType: "inventory_location"/);
  assert.doesNotMatch(source, /setAction\("return"\)/);
  assert.doesNotMatch(source, /Returned part condition/);
  assert.match(source, /import \{ ReuseSetup \}/);
});

test("stock release requires an inspection record and an exact storage position", async () => {
  const source = await readFile(new URL("./InventoryCustodyWorkspace.jsx", import.meta.url), "utf8");
  const model = await readFile(new URL("./inventory-custody-model.js", import.meta.url), "utf8");
  assert.match(source, /import \{ StoragePositionPicker \}/);
  assert.match(source, /\/api\/office\/inventory\/locations\/\$\{encodeURIComponent\(locationId\)\}\/positions/);
  assert.match(source, /<StoragePositionPicker/);
  assert.match(source, /targetPositionId/);
  assert.match(source, /capabilities\.release &&\s+caseItem\?\.reviewReason/);
  assert.match(source, /Choose the exact shelf or bin before returning this part to available stock/);
  assert.match(source, /action === "release" && \(!draft\.reason\.trim\(\) \|\| !draft\.targetPositionId/);
  assert.match(model, /targetPositionId: draft\.targetPositionId/);
});

test("queue and repair actions use the lifecycle statuses returned by the server", async () => {
  const source = await readFile(new URL("./InventoryCustodyWorkspace.jsx", import.meta.url), "utf8");
  for (const value of ["core_returns", "scrap_approval", "core_pending_return", "scrap_pending_approval", "repairStarted", "repair/start", "repair/complete", "caps.route"]) assert.match(source, new RegExp(value.replace("/", "\\/")));
});

test("returns and repairs queue presents known reuse statuses without leaking backend values", async () => {
  const source = await readFile(new URL("./InventoryCustodyWorkspace.jsx", import.meta.url), "utf8");
  for (const [status, label] of [
    ["awaiting_handoff", "Awaiting handoff"],
    ["received_pending_review", "Needs inspection"],
    ["hold", "On hold"],
    ["repair", "Repair/refurbish"],
    ["repair_complete_pending_review", "Repair complete — needs inspection"],
    ["core_pending_return", "Core return pending"],
    ["core_returned", "Core returned"],
    ["scrap_pending_approval", "Scrap approval"],
    ["scrapped", "Scrapped"],
    ["quarantine", "Quarantine"],
    ["released", "Returned to stock"],
  ]) {
    assert.match(source, new RegExp(`${status}: "${label}"`));
  }
  assert.match(source, /const reuseCaseStatusLabel/);
  assert.match(source, /"Status not available"/);
  assert.match(source, /\{reuseCaseStatusLabel\(item\)\}/);
  assert.doesNotMatch(source, /\{item\.workflowLabel \|\| item\.workflowStatus \|\| item\.status\}/);
});

test("a release-only operator can release reviewed and completed-repair cases", async () => {
  const source = await readFile(new URL("./InventoryCustodyWorkspace.jsx", import.meta.url), "utf8");
  assert.match(source, /"repair_complete_pending_review"/);
  assert.match(source, /capabilities\.release/);
  assert.match(source, /return "release"/);
  assert.match(source, /"Release to stock"/);
});

test("blocked release names the missing setup and gives admins a direct recovery action", async () => {
  const source = await readFile(new URL("./InventoryCustodyWorkspace.jsx", import.meta.url), "utf8");
  const setup = await readFile(new URL("./ReuseSetup.jsx", import.meta.url), "utf8");
  assert.match(source, /custodyReleaseBlocker/);
  assert.match(source, /Reuse setup required/);
  assert.match(source, /releaseBlocker\.message/);
  assert.match(source, /releaseBlocker\.nextStep/);
  assert.match(source, /Open Reuse settings for this part/);
  assert.match(source, /activeCase\.catalogPartId \|\| detail\?\.unit\?\.catalogPartId/);
  assert.match(source, /requestedPolicyPart=\{requestedPolicyPart\}/);
  assert.match(source, /nextAction !== "release" \? releaseGuidance/);
  assert.match(setup, /requestedPolicyPart\?\.id/);
  assert.match(setup, /setOpen\(true\)/);
  assert.match(setup, /selectPolicyPart\(requestedPolicyPart\)/);
  assert.match(setup, /scrollIntoView/);
  assert.doesNotMatch(setup, /<summary tabIndex=\{-1\}>Reuse settings/);
});

test("custody history and available exact units use the server custody projection", async () => {
  const source = await readFile(new URL("./InventoryCustodyWorkspace.jsx", import.meta.url), "utf8");
  assert.match(source, /custodyEventLabel\(event\)/);
  assert.match(source, /details\.dispositionDate/);
  assert.match(source, /custodyLegacyAvailable === true/);
  assert.doesNotMatch(source, /unit\.ready/);
});

test("a saved custody request can only be checked or replayed with its original request", async () => {
  const source = await readFile(new URL("./InventoryCustodyWorkspace.jsx", import.meta.url), "utf8");
  assert.match(source, /const \[retryAllowed, setRetryAllowed\]/);
  assert.match(source, /if \([\s\S]*pendingRequest[\s\S]*\)\s+return;/);
  assert.match(source, /async function retrySavedRequest\(\)/);
  assert.match(source, /api\(pendingRequest\.path/);
  assert.match(source, /JSON\.stringify\(pendingRequest\.body\)/);
  assert.match(source, /INVENTORY_REUSE_OPERATION_NOT_FOUND/);
  assert.match(source, /!pendingRequest && nextAction/);
  assert.match(source, /!pendingRequest && detail\?\.unit && caps\.route/);
});

test("location correction is state-appropriate and cannot act as a holder transfer", async () => {
  const source = await readFile(new URL("./InventoryCustodyWorkspace.jsx", import.meta.url), "utf8");
  assert.match(source, /const hasStaleLocationDetail/);
  assert.match(source, /const canCorrectLocationDetail/);
  assert.match(source, /unit\?\.status === "removed" && unit\?\.custodyHolderType === "handoff" && hasStaleLocationDetail\(unit\)/);
  assert.match(source, /Clear stale location detail/);
  assert.match(source, /preserving Handoff custody/);
  assert.match(source, /holderType: detail\.unit\.custodyHolderType/);
  assert.doesNotMatch(source, /aria-label="Correction holder type"/);
  assert.doesNotMatch(source, /<option value="external_repair">/);
});
