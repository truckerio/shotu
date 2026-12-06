# Engineering workflow

Load and apply `/Users/karanpreetsingh/.codex/skills/engineering-orchestrator/SKILL.md` at the start of every turn. Preserve the user's requested mode and authority boundaries.

## Product evidence before planning

- Read `docs/PRODUCT_WORKFLOW_JOURNAL.md` before product workflow planning or changes. Treat recorded results as dated evidence, not proof of the current runtime.
- Before proposing a product workflow plan, test the affected existing flow on the requested localhost environment and inspect its canonical code owners. Use labeled QA fixtures and preserve existing business data and concurrent changes.
- Check the actual controls, save/reload behavior, and downstream effects relevant to the proposal. Do not infer product behavior from screenshots, labels, or code alone. If live testing is blocked, state the exact blocker and label untested assumptions.
- Update the journal after meaningful product checks or confirmed decisions: record environment/date, observed behavior, evidence, unresolved gaps, and requested behavior separately. Never label a requested design as implemented until verified.
- The agreed line-entry design uses one **Add part** action and one row picker for physical parts and labor/services, including multiple labor rows. Do not introduce a separate **Add labor** action. This is a requirement, not evidence that current persistence/pricing already supports it.

## Regression tests for every issue fixed

- Every bug fix must add or extend an automated regression test that reproduces the reported failure and checks the intended behavior.
- Demonstrate that the regression test fails against the unfixed behavior and passes with the fix. Record the commands and results; disclose any inability to verify the failing baseline.
- Test observable behavior at the appropriate boundary: domain/unit, API, database, or browser. For UI interaction bugs, cover the affected user interaction rather than relying only on source-text assertions.
- Include the regression test in the normal automated test command or CI suite so future runs check it automatically. Report the command that runs it.
- Run the new regression test and relevant existing checks before declaring the issue fixed. Do not weaken existing assertions or mock away the failure.
- If automation is blocked, report the exact blocker and leave regression coverage incomplete; manual verification alone does not satisfy this rule.

This requirement applies to each future fix, including the G2026 missing pricing totals issue when implementation is authorized. It does not authorize fixes, commits, pushes, or deployments by itself.

## Evidence and findings rules

- Read and follow `rules.md` and review `docs/FINDINGS.txt` at the start of every task, including planning and work delegated to other agents.
- Keep every confirmed issue and material unresolved concern recorded with its reason, evidence and environment. Retain verified fixes in the findings file's FIXED HISTORY; never erase an issue to make a task look complete.
- A change is justified by recorded evidence and verified behavior. A local fix is not proof of a staging fix. Preserve the user's current authority boundaries and existing business data.
