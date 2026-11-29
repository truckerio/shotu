import assert from "node:assert/strict";
import test from "node:test";
import { nextProductTaxCategoryCode } from "./parts-catalog-edit.repo.js";

test("omitted catalog tax category preserves saved classification while null explicitly clears it", () => {
  assert.equal(nextProductTaxCategoryCode("replacement_part", undefined), "replacement_part");
  assert.equal(nextProductTaxCategoryCode("replacement_part", null), null);
  assert.equal(nextProductTaxCategoryCode(null, undefined), null);
  assert.equal(nextProductTaxCategoryCode(null, "shop_supply"), "shop_supply");
});
