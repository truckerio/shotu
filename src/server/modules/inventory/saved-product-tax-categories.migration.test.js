import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const migrationUrl = new URL("../../db/migrations/218_saved_product_tax_categories.sql", import.meta.url);

test("saved product tax migration is nullable, constrained, and review-first for locations", async () => {
  const sql = await readFile(migrationUrl, "utf8");
  for (const category of ["replacement_part", "ordinary_repair_labor", "fabrication_labor", "core_charge", "shop_supply", "fee", "other_review"]) {
    assert.match(sql, new RegExp(`'${category}'`));
  }
  assert.match(sql, /alter table parts_catalog[\s\S]*add column tax_category_code text/i);
  assert.match(sql, /alter table local_labor_products[\s\S]*add column tax_category_code text/i);
  assert.match(sql, /default_transaction_context text not null default 'review_required'/i);
  assert.match(sql, /ordinary_retail_repair/);
  assert.match(sql, /parts_catalog_labor_tax_category_tracking_check[\s\S]*tracking_mode = 'no_stock'/i);
  assert.match(sql, /local_labor_products_tax_category_code_check[\s\S]*'ordinary_repair_labor'[\s\S]*'fabrication_labor'[\s\S]*'other_review'/i);
  assert.doesNotMatch(sql, /update\s+(parts_catalog|local_labor_products)\s+set\s+tax_category_code/i);
});

test("legacy labor tax audit is a separate forward migration after applied category schema", async () => {
  const sql = await readFile(new URL("../../db/migrations/219_local_labor_product_tax_audit.sql", import.meta.url), "utf8");
  assert.match(sql, /create table local_labor_product_tax_events/i);
  assert.match(sql, /actor_id uuid not null references user_profiles/i);
  assert.match(sql, /local_labor_product_tax_events_immutable/i);
});
