import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const migration = readFileSync(new URL("../../db/migrations/071_inventory_count_imports.sql", import.meta.url), "utf8");
const legacySourceMigration = readFileSync(new URL("../../db/migrations/077_inventory_count_source_files.sql", import.meta.url), "utf8");
const sourceMigration = readFileSync(new URL("../../db/migrations/078_inventory_count_source_security.sql", import.meta.url), "utf8");
const reviewedBinMigration = readFileSync(new URL("../../db/migrations/079_inventory_count_reviewed_bin_location.sql", import.meta.url), "utf8");
const reviewAuditMigration = readFileSync(new URL("../../db/migrations/081_inventory_count_review_audit.sql", import.meta.url), "utf8");
const positionPrecisionMigration = readFileSync(new URL("../../db/migrations/164_inventory_count_import_position_precision.sql", import.meta.url), "utf8");
const catalogIdentityMigration = readFileSync(new URL("../../db/migrations/213_catalog_stock_identity_cutover.sql", import.meta.url), "utf8");
const movementMigration = readFileSync(new URL("../../db/migrations/072_inventory_movement_generic_receipts.sql", import.meta.url), "utf8");
const authorityAuditMigration = readFileSync(new URL("../../db/migrations/073_inventory_count_authority_audit.sql", import.meta.url), "utf8");
const repository = readFileSync(new URL("../../db/repositories/inventory-count-imports.repo.js", import.meta.url), "utf8");
const routes = readFileSync(new URL("./inventory.routes.js", import.meta.url), "utf8");
const workspace = readFileSync(new URL("../../../../frontend/src/features/inventory/InventoryWorkspace.jsx", import.meta.url), "utf8");
const panel = readFileSync(new URL("../../../../frontend/src/features/inventory/InventoryCountImportPanel.jsx", import.meta.url), "utf8");
const operationalTable = readFileSync(new URL("../../../../frontend/src/components/ui/OperationalDataTable.jsx", import.meta.url), "utf8");
const operationalTableStyles = readFileSync(new URL("../../../../frontend/src/components/ui/operational-data-table.css", import.meta.url), "utf8");

function inventoryCountBalanceUpsert(source) {
  const match = source.match(/insert into inventory_items \([\s\S]*?\) values \([\s\S]*?\)\s*on conflict \([\s\S]*?\) where catalog_part_id is not null and source_provider = 'local' do nothing\s*returning id/i);
  assert.ok(match, "count apply must insert through the catalog-scoped local-stock partial index");
  return match[0].replace(/\s+/g, " ").trim();
}

test("stock count migration preserves draft evidence and separates it from seller invoices", () => {
  assert.match(migration, /create table inventory_count_imports/i);
  assert.match(migration, /create table inventory_count_import_lines/i);
  assert.match(migration, /source_sha256 char\(64\)/i);
  assert.match(legacySourceMigration, /source_file_bytes bytea/i);
  assert.match(sourceMigration, /source_ciphertext bytea/i);
  assert.match(sourceMigration, /drop column source_file_bytes/i);
  assert.match(sourceMigration, /octet_length\(source_auth_tag\) = 16/i);
  assert.match(sourceMigration, /inventory_count_source_access_events/i);
  assert.match(reviewedBinMigration, /reviewed_bin_location/i);
  assert.match(reviewedBinMigration, /set reviewed_bin_location = source_bin_location/i);
  assert.match(reviewAuditMigration, /create table inventory_count_review_events/i);
  assert.match(reviewAuditMigration, /actor_id uuid not null references user_profiles/i);
  assert.match(reviewAuditMigration, /before_state jsonb not null/i);
  assert.match(reviewAuditMigration, /after_state jsonb not null/i);
  assert.match(migration, /provider in \('odoo', 'local', 'local_count'\)/i);
  assert.match(migration, /provider = 'local_count' and invoice_run_id is null and count_import_id is not null/i);
  assert.match(migration, /purpose in \('receipt', 'stock_count'\)/i);
  assert.match(movementMigration, /references inventory_receipts\(company_id, id\)/i);
  assert.match(movementMigration, /references inventory_receipt_lines\(company_id, id\)/i);
  assert.match(authorityAuditMigration, /references inventory_receipts\(company_id, id\)/i);
  assert.match(authorityAuditMigration, /references inventory_receipt_lines\(company_id, id\)/i);
});

test("stock count apply is scoped, locked, idempotent, classification-aware, and fails closed on existing local stock", () => {
  assert.match(repository, /company_id = any\(\$2::uuid\[\]\)/i);
  assert.match(repository, /pg_advisory_xact_lock/i);
  assert.match(repository, /count-import:\$\{stocktake\.id\}:row:/i);
  assert.match(repository, /source_provider = 'local'/i);
  assert.match(repository, /INVENTORY_COUNT_BATCH_UNIT_LIMIT = 500/i);
  assert.doesNotMatch(repository, /unit_limit_exceeded/i);
  assert.match(repository, /> 100_000_000/i);
  assert.match(repository, /inventory_count_source_access_events/i);
  assert.match(repository, /source_retention_until <= now\(\)/i);
  assert.doesNotMatch(repository, /select stocktake\.\*/i);
  assert.match(repository, /reviewed_bin_location = \$6/i);
  assert.match(repository, /line\.reviewed_bin_location/i);
  assert.match(repository, /quantity_reserved/i);
  assert.match(repository, /inventory_serialized_units/i);
  assert.match(repository, /purpose: "stock_count"/i);
  assert.match(repository, /chunksByUnitLimit\(ready\.rows\)/i);
  assert.match(repository, /return \{ kind: "tracking_required" \}/i);
  assert.match(repository, /ready\.rows\.find\(\(line\) => !line\.tracking_mode\)/i);
  assert.doesNotMatch(repository, /line\.tracking_mode === null \|\| line\.tracking_mode === "serialized"/i);
  assert.doesNotMatch(repository, /insert into inventory_authority_cutovers/i);
  assert.match(repository, /insert into inventory_count_review_events/i);
  assert.match(repository, /JSON\.stringify\(reviewState\(line\.rows\[0\]\)\)/i);
  assert.match(repository, /JSON\.stringify\(reviewState\(updatedLine\.rows\[0\]\)\)/i);
  const listSource = repository
    .slice(repository.indexOf("export async function listInventoryCountImports"))
    .split("export async function deleteExpiredInventoryCountSources")[0];
  assert.doesNotMatch(listSource, /select stocktake\.\*/i);
  assert.doesNotMatch(listSource, /source_ciphertext[^\n]*,/i);
});

test("count apply targets the catalog-scoped local-stock identity and rejects stale conflict targets", () => {
  assert.match(catalogIdentityMigration, /create unique index inventory_items_company_location_catalog_uom_uidx[\s\S]*?\(\s*company_id,[\s\S]*?coalesce\(location_id, '00000000-0000-0000-0000-000000000000'::uuid\),[\s\S]*?catalog_part_id,[\s\S]*?uom_code\s*\) where catalog_part_id is not null and source_provider = 'local'/i);
  assert.match(catalogIdentityMigration, /create unique index inventory_items_company_location_legacy_uom_uidx[\s\S]*?normalized_part_number,[\s\S]*?uom_code\s*\) where catalog_part_id is null or source_provider <> 'local'/i);

  const upsert = inventoryCountBalanceUpsert(repository);
  assert.match(upsert, /on conflict \( company_id, \(coalesce\(location_id, '00000000-0000-0000-0000-000000000000'::uuid\)\), catalog_part_id, uom_code \) where catalog_part_id is not null and source_provider = 'local' do nothing returning id/i);
  assert.doesNotMatch(upsert, /on conflict \([\s\S]*?normalized_part_number/i, "a legacy number-based target would collapse distinct catalog parts that share a number");
  assert.doesNotMatch(upsert, /\) do nothing returning id/i, "a predicate-free target cannot select the local-stock partial index");
});

test("inventory UI keeps count upload inside Inventory and requires physical confirmation", () => {
  assert.match(workspace, /InventoryCountImportPanel/);
  assert.match(workspace, /get\("inventoryAction"\) === "count"/);
  assert.match(panel, /MAX_FILE_BYTES = 2_000_000/);
  assert.match(panel, /MAX_ROWS = 500/);
  assert.match(panel, /Counted at \{stocktake\.locationName\}/);
  assert.match(positionPrecisionMigration, /quantity type numeric\(18,3\)/i);
  assert.match(positionPrecisionMigration, /target_position_id uuid/i);
  assert.match(panel, /confirmation: "physically_counted"/);
  const applySource = panel.slice(panel.indexOf("async function applyReady"), panel.indexOf("const uploadDialog"));
  assert.doesNotMatch(applySource, /timeoutMs/);
  assert.match(panel, /setConfirmed\(false\);\s*\}, \[stocktake\?\.version\]\)/);
  assert.match(panel, /import ExcelJS from "exceljs\/dist\/exceljs\.min\.js"/);
  assert.doesNotMatch(panel, /await import\("exceljs/);
});

test("inventory count review uses existing catalog parts and an exact shared storage destination", () => {
  assert.match(panel, /OperationalDataTable/);
  assert.match(panel, /label: "Destination"/);
  assert.match(panel, /sourceBinLocation/);
  assert.match(panel, /inventory-count-attestation/);
  assert.match(panel, /PartCatalogCombobox/);
  assert.match(panel, /StoragePositionPicker/);
  assert.match(panel, /targetPositionId/);
  assert.match(panel, /INVENTORY_COUNT_POSITION_INVALID/);
  assert.match(panel, /setPositionReload/);
  assert.doesNotMatch(panel, /CreateInventoryPartDialog|ReviewInventoryCountPartDialog/);
  assert.match(panel, /const quantityScale = selectedPart\?\.trackingMode === "measured_bulk"/);
  assert.match(panel, /step=\{quantityStep\}/);
  assert.match(panel, /Use an existing configured catalog part/);
  assert.match(operationalTable, /TableHeader/);
  assert.match(operationalTable, /TableBody/);
  assert.match(operationalTable, /aria-label=\{ariaLabel\}/);
  assert.match(operationalTableStyles, /@media \(max-width: 760px\)/);
});

test("inventory routes expose review, resolution, apply, and master search without a new top-level module", () => {
  assert.match(routes, /\/api\/office\/inventory\/catalog/);
  assert.match(routes, /\/api\/office\/inventory\/count-imports/);
  assert.match(routes, /resolveInventoryCountLine/);
  assert.match(routes, /confirmInventoryCount/);
});
