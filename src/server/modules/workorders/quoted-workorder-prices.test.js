import assert from "node:assert/strict";
import test from "node:test";
import { quotedWorkorderPrices } from "./quoted-workorder-prices.js";

test("protected quote projection retains flat ea catalog labor", () => {
  const revisionId = "11111111-1111-4111-8111-111111111111";
  const catalogPartId = "22222222-2222-4222-8222-222222222222";
  const result = quotedWorkorderPrices({
    version: 1,
    revisionId,
    snapshot: {
      totals: { currency: "USD" },
      lines: [{
        id: "inspection", type: "labor", unit: "ea", quantity: "1", unitPrice: "175.0000",
        source: { kind: "inventory_part", id: catalogPartId },
      }],
    },
  });
  assert.deepEqual(result, {
    revisionId,
    currency: "USD",
    lines: [{
      lineId: "inspection", type: "labor", quantity: "1", unit: "ea", unitPrice: "175.0000", catalogPartId,
    }],
  });
});
