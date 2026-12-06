import assert from "node:assert/strict";
import test from "node:test";
import { drilldownPeriod } from "./report-period.js";

test("drilldownPeriod uses calendar endpoints and never escapes its parent report period", () => {
  assert.deepEqual(drilldownPeriod({ key: "2026-11", grain: "month" }, { from: "2026-06-01", to: "2026-11-30" }), {
    from: "2026-11-01", to: "2026-11-30",
  });
  assert.deepEqual(drilldownPeriod({ key: "2026-11-01", grain: "month" }, { from: "2026-01-01", to: "2026-12-31" }), {
    from: "2026-11-01", to: "2026-11-30",
  });
  assert.deepEqual(drilldownPeriod({ key: "2024-02-01", grain: "month" }, { from: "2024-01-01", to: "2024-12-31" }), {
    from: "2024-02-01", to: "2024-02-29",
  });
  assert.deepEqual(drilldownPeriod({ key: "2026-02-02", grain: "week" }, { from: "2026-02-01", to: "2026-02-28" }), {
    from: "2026-02-02", to: "2026-02-08",
  });
  assert.deepEqual(drilldownPeriod({ key: "2026-02-01", grain: "month" }, { from: "2026-01-15", to: "2026-02-10" }), {
    from: "2026-02-01", to: "2026-02-10",
  });
  assert.deepEqual(drilldownPeriod({ key: "2026-02-25", grain: "week" }, { from: "2026-02-01", to: "2026-02-28" }), {
    from: "2026-02-25", to: "2026-02-28",
  });
  assert.deepEqual(drilldownPeriod({ key: "2026-01-26", grain: "week" }, { from: "2026-02-01", to: "2026-02-28" }), {
    from: "2026-02-01", to: "2026-02-01",
  });
});
