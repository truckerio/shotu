import test from "node:test";
import assert from "node:assert/strict";
import { reviewedRepairRules } from "./automatic-repair-tax.js";

test("reviewed ordinary repair policy is jurisdiction-specific and conditional lines remain unknown", () => {
  for (const [state, labor] of [["AZ", "non_taxable"], ["CA", "non_taxable"], ["TX", "non_taxable"], ["NY", "taxable"], ["IN", "non_taxable"], ["MA", "non_taxable"], ["NJ", "taxable"], ["TN", "taxable"], ["WA", "taxable"]]) {
    const policy = reviewedRepairRules(state);
    assert.equal(policy.repairRules.part.replacement_part, "taxable");
    assert.equal(policy.repairRules.labor.ordinary_repair, labor);
    assert.equal(policy.repairRules.labor.fabrication, "unknown");
    for (const kind of ["core_charge", "shop_supply", "fee", "other_unknown"]) assert.equal(policy.repairRules.part[kind], "unknown");
    assert.equal(policy.repairRules.labor.other_unknown, "unknown");
    assert.match(policy.sources[0], /^https:\/\//);
  }
  assert.equal(reviewedRepairRules("OR").repairRules.part.replacement_part, "non_taxable");
  assert.equal(reviewedRepairRules("OR").repairRules.labor.ordinary_repair, "non_taxable");
  assert.equal(reviewedRepairRules("OR").repairRules.labor.fabrication, "unknown");
  assert.equal(reviewedRepairRules("NV"), null);
  assert.equal(reviewedRepairRules(""), null);
});
