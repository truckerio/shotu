# Evidence-led work and findings

These rules apply to every chat and agent working in this repository. Read this file together with `AGENTS.md` at the start of a task. The user's current request and higher-priority instructions remain authoritative.

## Keep an issue record

- Read `docs/FINDINGS.txt` before work so existing issues are not forgotten or rediscovered without context.
- Record every confirmed defect and material unresolved concern there with a stable ID, date/environment, observed and expected behavior, evidence/source references, reason it matters, current status and next action.
- Distinguish observations, hypotheses, requested designs and verified implementation. Unknown or unavailable data is not zero. Earlier results are dated evidence, not proof of the current environment.
- Every proposed change must state the problem, supporting evidence and expected measurable result. Avoid changes made only to make a screen appear complete.
- Use reproducible source/API/database/UI evidence appropriate to the claim. Preserve business inventory and unrelated changes. Never fabricate transactions, usage, costs, ownership, dates or location mappings to fill a report.

## Fix and retain history

- Add a behavioral regression for every bug fix; reproduce RED before the fix and GREEN afterward. Record exact commands/results and disclose blocked coverage.
- Retest the affected full flow and relevant downstream behavior in the requested environment. Local source/tests, a pushed commit and a hosted deployment are different evidence.
- Keep status Open, Investigating, Fixing or Awaiting verification until the requested result is actually verified. A local fix is not Staging verified.
- Move a completed entry to the FIXED HISTORY section of `docs/FINDINGS.txt` only after verification. Retain its ID, original symptom/cause, evidence, change/reason, regression and live results, deployment/version where applicable, and remaining limits. Never silently delete findings.
- Reopen the same ID if an issue returns; record the new evidence instead of overwriting prior history.
- Update `docs/PRODUCT_WORKFLOW_JOURNAL.md` for meaningful product checks and decisions, linking finding IDs rather than maintaining conflicting versions of their status.

## Stay focused and truthful

- Fix verified foundational workflow/data issues before expanding dependent features. Planning may continue separately; do not build a feature to hide a known data problem.
- Reuse canonical owners and existing components; do not create duplicate ledgers or unnecessary product controls.
- Permissions, scope, migrations, source coverage and downstream reports must agree. Label incomplete imports and unsupported metrics clearly.
- These rules do not authorize commits, pushes, deployments, imports or external writes beyond the user's current request.
