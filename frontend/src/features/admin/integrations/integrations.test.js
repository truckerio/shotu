import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { samsaraCardState, samsaraPresentation } from "./samsara-status.js";

const settingsUrl = new URL("./IntegrationsSettings.jsx", import.meta.url);
const clientCardUrl = new URL("./IntegrationClientsCard.jsx", import.meta.url);
const summaryCardUrl = new URL("./IntegrationSummaryCard.jsx", import.meta.url);
const stylesUrl = new URL("./integrations.css", import.meta.url);

test("admin integration access shows the raw client token once and supports revocation", async () => {
  const [settings, clientCard] = await Promise.all([
    readFile(settingsUrl, "utf8"),
    readFile(clientCardUrl, "utf8"),
  ]);

  assert.match(settings, /setCreatedToken\(result\.token \|\| ""\)/);
  assert.match(settings, /onDismissToken=\{\(\) => setCreatedToken\(""\)\}/);
  assert.match(settings, /\/api\/integrations\/clients\/\$\{encodeURIComponent\(clientId\)\}\/revoke/);
  assert.match(clientCard, /The raw token is shown once/);
  assert.match(clientCard, /It cannot be shown again/);
  assert.match(clientCard, />\s*Revoke\s*</);
  assert.match(clientCard, /useClientCheckpointPages\(clients, \{ pageSize: 10 \}\)/);
  assert.match(clientCard, /<CheckpointCollection[\s\S]*queue=\{queue\}[\s\S]*className="integration-client-list"/);
  assert.match(clientCard, /<article \{\.\.\.rowProps\} key=\{key\}>/);
  assert.doesNotMatch(clientCard, /<Pagination/);
});

test("integration settings cards remain contained and actionable on phone widths", async () => {
  const styles = await readFile(stylesUrl, "utf8");

  assert.match(styles, /\.integration-provider-grid[\s\S]*min-width:\s*0/);
  assert.match(styles, /\.integration-card[\s\S]*box-sizing:\s*border-box[\s\S]*width:\s*100%/);
  assert.match(styles, /@media \(max-width: 640px\)[\s\S]*\.integration-client-form > div[\s\S]*flex-direction:\s*column/);
  assert.match(styles, /@media \(max-width: 640px\)[\s\S]*\.integration-client-form \.button[\s\S]*min-height:\s*44px/);
});

test("Odoo uses the same provider-card width and adapts its setup inside that card", async () => {
  const styles = await readFile(stylesUrl, "utf8");

  assert.match(styles, /\.odoo-integration-card\s*\{\s*container-type:\s*inline-size/);
  assert.doesNotMatch(styles, /\.odoo-integration-card\s*\{[^}]*grid-column:\s*1\s*\/\s*-1/);
  assert.doesNotMatch(styles, /\.odoo-integration-card\s*\{[^}]*max-width:\s*none/);
  assert.match(styles, /@container \(max-width: 680px\)[\s\S]*\.odoo-outbound-summary[\s\S]*grid-template-columns:\s*repeat\(2/);
});

test("Samsara action errors render once inside the provider card", async () => {
  const [settings, card] = await Promise.all([
    readFile(settingsUrl, "utf8"),
    readFile(new URL("./SamsaraIntegrationCard.jsx", import.meta.url), "utf8"),
  ]);

  assert.match(settings, /actionError=\{notice\.target === "samsara" \? notice\.error : ""\}/);
  assert.match(settings, /notice\.error && notice\.target !== "samsara"/);
  assert.doesNotMatch(settings, /setStatus\(\(current\) => \(\{[\s\S]*status: "error"/);
  assert.match(card, /const error = actionError \|\| status\?\.error/);
});

test("failed Samsara sync overrides configured status and keeps recovery actions available", async () => {
  const failedSync = { configured: true, latestSync: { status: "failed", hasError: true } };
  assert.deepEqual(samsaraPresentation(failedSync), { label: "Needs attention", tone: "error" });
  assert.equal(samsaraCardState(failedSync), "error");
  assert.equal(samsaraCardState({ configured: true }), "connected");
  const card = await readFile(new URL("./SamsaraIntegrationCard.jsx", import.meta.url), "utf8");
  assert.match(card, /const connected = state !== "disconnected"/);
  assert.match(card, /Reconnect/);
});

test("integration status load failure does not throw on an undefined action name", async () => {
  const settings = await readFile(settingsUrl, "utf8");
  assert.doesNotMatch(settings, /if \(name === "test"\)/);
  assert.match(settings, /setNotice\(\{ message: "", error: error\.message, target: "samsara" \}\)/);
});

test("integration landing uses equal summary cards and mounts configuration only on detail pages", async () => {
  const [settings, summaryCard, styles] = await Promise.all([
    readFile(settingsUrl, "utf8"),
    readFile(summaryCardUrl, "utf8"),
    readFile(stylesUrl, "utf8"),
  ]);

  assert.match(settings, /selectedIntegrationFromLocation/);
  assert.match(settings, /params\.set\("integration", integrationId\)/);
  assert.match(settings, /window\.addEventListener\("popstate"/);
  assert.equal((settings.match(/<IntegrationSummaryCard/g) || []).length, 4);
  assert.match(settings, /!selectedIntegration \?/);
  assert.match(settings, /selectedIntegration === "odoo" \? <OdooIntegrationCard/);
  assert.match(settings, /selectedIntegration === "samsara"/);
  assert.match(settings, /selectedIntegration === "clients"/);
  assert.match(summaryCard, />Manage</);
  assert.match(summaryCard, /facts\.length \? <dl/);
  assert.match(summaryCard, /statusLabel \? <span/);
  assert.doesNotMatch(summaryCard, /integration-description|\{category\}/);
  assert.doesNotMatch(settings, /Company-level connections and configuration\.|Connect external systems once|Manage templates and purchasing rules/);
  assert.match(styles, /\.integration-detail-view > \.integration-card[\s\S]*max-width:\s*none/);
});

test("selected integration uses a Back to Settings link while the landing stays flat", async () => {
  const settings = await readFile(settingsUrl, "utf8");
  assert.match(settings, /<BackNavigation/);
  assert.match(settings, /Back to Settings<\/BackNavigation>/);
  assert.match(settings, /href="\/\?adminView=settings&settingsTab=integrations"/);
  assert.match(settings, /isPlainPrimaryActivation\(event\)/);
  assert.match(settings, /\.integration-summary-card/);
  assert.match(settings, /focus\(\{ preventScroll: true \}\)/);
  assert.match(settings, /title=\{detailTitle\}/);
  assert.doesNotMatch(settings, /aria-label="Back to integrations"/);
});
