import assert from "node:assert/strict";
import test from "node:test";
import { ASK_CAPABILITIES } from "./ask-analytics.service.js";
import {
  reportInsights,
  reportMeasures,
} from "../../../../frontend/src/features/reports/report-insights.js";

const report = (id, rows, groupBy) => ({
  definition: { metric: id, groupBy },
  tables: [{ id, rows }],
});
test("every supported measure has a reading basis and a scoped grouped highlight", () => {
  assert.deepEqual(
    Object.keys(reportMeasures).sort(),
    Object.keys(ASK_CAPABILITIES).sort(),
  );
  for (const [id, capability] of Object.entries(ASK_CAPABILITIES)) {
    const axis = capability.dimensions[0];
    const facts = reportInsights(
      report(
        id,
        [
          { [axis]: "A", value: "1" },
          { [axis]: "B", value: "2" },
        ],
        [axis],
      ),
    );
    assert.ok(
      facts.some((fact) => fact.name && fact.value != null),
      id,
    );
  }
});
