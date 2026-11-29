import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync(new URL("./customer-estimate-api.js", import.meta.url), "utf8");
const page = readFileSync(new URL("../create-workorder/CreateWorkorderPage.jsx", import.meta.url), "utf8");
const review = readFileSync(new URL("./CustomerDocumentReview.jsx", import.meta.url), "utf8");

test("Estimate opens through the shared Documents toggle with loading inside the panel", () => {
  assert.doesNotMatch(page, /Saving changes before the Estimate|Loading Estimate…|previewSaveMessage|estimateActionLabel/);
  assert.match(page, /<PreviewToggle[\s\S]*openLabel="Open documents"[\s\S]*closeLabel="Close documents"/);
  assert.match(page, /<DocumentsPanel[\s\S]*!customerProjection && !linkedWorkorderId && \(customerDocumentBusy \|\| customerEstimateActionPending/);
});

test("Estimate commands use the saved draft source and no client-authoritative financial values", () => {
  assert.match(source, /source: \{ kind: "draft", id: draftId, expectedVersion \}/);
  assert.match(source, /expectedFinancialFingerprint: projection\.financialFingerprint/);
  assert.doesNotMatch(source, /totalAmount:|taxTotal:|unitPrice:/);
  assert.match(source, /\/api\/customer-documents\/previews/);
  assert.match(source, /\/api\/customer-documents\/revisions/);
});

test("customer grants are fragment-only and activation has only frozen schema fields", () => {
  assert.match(source, /#customerDocument=\$\{rawToken\}/);
  assert.doesNotMatch(source, /\?customerDocument|\?grant/);
  assert.match(source, /expectedDraftVersion, idempotencyKey/);
  assert.doesNotMatch(source, /mechanicUserIds/);
});

test("Create gates customer issuance on a current saved draft and refreshes exact revision state", () => {
  assert.match(page, /savedDraft\.status === "active"[\s\S]*workorderDraft\.status === "saved" && !workorderDraft\.hasUnsyncedChanges/);
  assert.match(page, /readCustomerRevision\(revisionId\)/);
  assert.match(page, /customerProjection\?\.response\?\.status === "accepted"/);
  assert.equal(page.includes("draftCustomerDocumentProjection"), false);
  assert.match(page, /issueAvailable=\{customerSourceReady && !linkedWorkorderId && Boolean\(customerProjection\.financialFingerprint\)\}/);
  assert.match(page, /onIssue=\{!linkedWorkorderId && \["required_external_customer", "approval_not_required"\]\.includes\(authorizationClassification\)\s*&& \(!customerRevisionId \|\| replacementEstimate\)/);
  assert.match(page, /activateAvailable=\{estimateCanActivate\}/);
  assert.match(page, /issuedDraftVersionRef\.current === savedDraft\?\.version/);
});

test("exact revision refresh merges current response and eligibility for accepted Estimate activation", () => {
  assert.match(source, /response: revision\.response \|\| snapshot\.response, eligibility: revision\.eligibility \|\| snapshot\.eligibility/);
  assert.match(page, /customerProjection\?\.eligibility\?\.canActivate/);
  assert.match(page, /activateAvailable=\{estimateCanActivate\}/);
});

test("issue and grant retries keep stable keys, while a missing grant secret requires explicit recovery", () => {
  assert.match(page, /issueKeyRef\.current \|\|= customerDocumentCommandKey\("estimate-issue"\)/);
  assert.match(page, /grantKeyRef\.current \|\|= customerDocumentCommandKey\("estimate-grant"\)/);
  assert.match(page, /await issueDraftEstimate\(\{ predecessor: replacementEstimate/);
  assert.match(review, /Create replacement customer link/);
  assert.match(page, /prior link may be invalidated or revoked/);
});

test("saved draft recovery restores the current Estimate before preview or issue", () => {
  assert.match(source, /\/api\/customer-documents\/drafts\/\$\{encodeURIComponent\(draftId\)\}\/current-estimate\?\$\{params\}/);
  assert.match(page, /readCurrentDraftEstimate\(\{ companyId: customerDocumentCompanyId, locationId: form\.locationId, draftId: savedDraft\.id \}\)/);
  assert.match(page, /if \(error\?\.status === 404\) return false/);
  assert.match(page, /if \(!replacementEstimate && await recoverCurrentDraftEstimate\(\{ open: true \}\)\) return/);
  assert.match(page, /setGrantRecoveryRequired\(true\)/);
});

test("an already recovered Estimate opens as issued unless explicitly replacing it", () => {
  assert.match(page, /if \(customerRevisionId && !predecessor\) return/);
  assert.match(page, /if \(!predecessor && await recoverCurrentDraftEstimate/);
});
