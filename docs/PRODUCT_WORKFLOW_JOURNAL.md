# Product workflow journal

Keep product decisions and verified behavior separate. Read this journal before planning; recheck the current checkout and requested runtime before relying on an earlier result. No secrets or customer approval tokens belong here.

## Confirmed user decisions — 2026-11-27

- One **Add part** action. Its row picker should offer physical parts and labor/services. Users should be able to add multiple labor rows through the same action. No separate **Add labor** button or separate labor-entry flow.
- Service presets should fill the existing labor/parts rows. Do not create a second preset-parts table.
- Tax setup belongs in Settings. Labor and physical parts stay in the same row picker. As clarified on 2026-11-28, saved product tax categories and the location's tax rules should determine normal line tax automatically; no routine job-level tax selectors or required right-pane tax step. The right panel may show a breakdown or exceptional override when needed. This requested design is not proof that per-product tax categorization is implemented.
- Estimates must not reserve stock. Customer approval is optional. Workorder creation/activation reserves stock; completion confirmation consumes it once.
- Before future plans, test how the affected product flow actually works, then inspect its code and downstream effects. Keep this journal current with evidence and open gaps.
- Preserve concurrent inventory changes. No commit, push, or deployment without authorization.

These decisions describe requested behavior. They do not mean every item is implemented.

## Verified behavior and open gaps

### Service presets and billing — run recorded 2026-11-25

Environment: actual `http://localhost:4173`, local PostgreSQL, separate labeled QA company. Source revision at the test: `9b1c0e7ce6841051f0ae7587e8609c31a65102ed` plus uncommitted changes. The revision alone does not identify that build; frozen file hashes are in the evidence directory.

- Admin authoring/publishing and Office preset application were tested. Applying a preset filled the existing labor and parts rows and survived reload at desktop and phone widths.
- A separate draft verified that manual parts, their quantities/units/repair notes, and existing work notes survived preset application and reload.
- Both Estimate → Workorder → Invoice paths passed, with and without customer approval: one labor hour and two parts, $180 net + $7 tax = $187.
- Quotation/customer acceptance reserved nothing. Workorder activation reserved two units; manager confirmation consumed those units once. Existing-company inventory snapshots across ten tables matched before/after.
- Preset application resets labor price selection when it changes labor. Testing selected the configured selling rates before issuing estimates; do not describe preset selection as automatically completing all pricing/tax review.
- Fixed the existing default company's preset-page `Invalid UUID` error. Regression reproduced failure before the fix and passed afterward; company authorization remained enforced.
- This tested a QA preset, not configured real Full Wet Service contents. Existing real-company preset list was empty during the check.
- Focused tests and build passed. The broad verification run had two unrelated failures: shared-checkbox usage and inventory-count SQL contract. Do not report the whole repository suite as passing.

Evidence directory outside the repository:
`/Users/karanpreetsingh/.codex/orchestrator/tasks/workorder-generator-c09a41b3/completed/service-presets-4173-20261125/`

Key artifacts: `task.md`, `baseline.json`, `freeze.json`, `root-final-db-verification.json`, `qa/run-zKqgt7/evidence.json`, `qa/manual-row-HXkJLf/evidence.json`, and screenshots alongside those JSON files.

### Source check — 2026-11-27

No fresh live browser test was performed for this documentation-only update. Current source still serializes a single `laborProduct` and `laborHours` in `frontend/src/features/generator/workorder-draft.js`; customer-document projection in `src/server/modules/customer-documents/customer-document-source.service.js` still produces a single labor line. Multiple labor rows through the shared picker remain an implementation gap. Do not implement only extra visible rows while leaving pricing, persistence, presets, or invoices single-line.

The previous inspected UI still placed `JobTaxClassification` in the Parts modules. Moving that UI to the right panel and reconciling default tax settings remain open; do not claim those changes have shipped.

### Live direct part-row test — 2026-11-27

Environment: actual localhost:4173, existing signed-in Default Company admin session, Chino Yard. Created only a clearly labeled QA draft `19192c8d-7fc6-474f-bcef-8d73b47c2751`; no Workorder, Estimate, or Invoice issued and no catalog/inventory changes made.

- Desktop's existing add-row action is labeled **Add line**. Used it to append a row; selected existing labor-named catalog items through ordinary part pickers.
- **LABOR:ALIGNMENT**, quantity 1 ea, and **DD15 REBUILD LABOR**, quantity 2 ea, both saved and survived a full browser reload. Direct DB read confirmed both catalog IDs and quantities in the draft's parts array.
- Searching **PTR001** and **PTR005** in those same part pickers returned **No match in our inventory. Continue manually.** Searching **LABOR** offered the two legacy labor-named items above, not the hourly no-stock LABOR service.
- Catalog reads confirmed PTR001, PTR005 and LABOR are hourly, no-stock records mapped to Odoo service products. The catalog search query in `src/server/db/repositories/parts-catalog.repo.js` excludes mapped `product_type = 'service'` records. The two selectable legacy labor-named records have ea units, no tracking mode, and no matching Odoo service product.
- Correction to the earlier broad statement: multiple labor-named items CAN already be saved as ordinary part rows. The separate canonical labor product/hour fields still hold only one labor selection. This live check does not establish hourly labor pricing, tax treatment, invoice correctness, or inventory safety for legacy labor-named part rows; those downstream behaviors were not tested here.
- A stale open browser initially showed a lazy-page load error; the app's Reload action loaded Create successfully. No server restart or source fix was performed.

Evidence and screenshot:
`/Users/karanpreetsingh/.codex/orchestrator/tasks/workorder-generator-c09a41b3/completed/direct-labor-rows-4173-20261127/`
Files: `evidence.json`, `rows-after-reload.jpg`.

### Hourly catalog rows implemented and tested — 2026-11-27

This supersedes the earlier hourly-selection gap. PTR001/PTR005-style mapped hourly `no_stock` services are now selectable in ordinary Create/Detail part pickers for workorder assignment. Desktop and phone share the existing **Add part** action; no separate Add labor action was added. Legacy singular labor entries/presets remain compatible.

- The catalog exception requires canonical no-stock tracking and a time unit, only for `workorder_assignment`. Physical issue/request/master search and tenant/location boundaries remain enforced.
- Multiple hourly rows retain catalog identity, hr, fractional quantities, repair notes, distinct line identities, and selling prices through save/reload and quotation activation. Ordinary part rows and physical inventory behavior remain unchanged.
- Estimates/invoices classify these hourly rows as labor using server pricing or persisted snapshot evidence, not client labels or a labor-looking name. Frozen quote rates and separate repeated-SKU lines are preserved.
- Manager approval accepts correctly priced hourly rows when the old singular labor-hours field is blank; it does not require invented duplicate labor charges. Missing/stale prices, explicit invalid legacy hours, mixed currencies, and physical stock guards remain enforced.
- Fixed two related entry bugs with regression evidence: an empty physical-stock popup after selecting a no-stock row, and pricing controls using the wrong row index after blank starter rows. Draft serialization and UI preview now share the same packed-row projection, including bundled serialized rows.

Live proof: actual localhost:4173, separate labeled QA shop; desktop and 390px phone entry; both customer-approval modes completed Estimate → Workorder → Invoice and manager approval. PTR001 1.5 hr × $100, PTR005 2 hr × $125, and two hoses × $40 produced $480 net + $7 tax = $487 in both issued invoices. These rates are QA fixtures, not changes to the real shop's prices.

- No-stock service rows produced zero stock/usage/receipt/cost records in nine checked tables. Physical stock went 6 → 4 → 2, with two reserved and consumed once per workorder. Root independently verified the four immutable issued document hashes/lines and recomputed all ten original-company inventory table digests: exact original match.
- Existing signed-in Default Company QA draft `19192c8d-7fc6-474f-bcef-8d73b47c2751` also selected actual PTR001 1.5 hr and PTR005 2 hr via Add part and survived reload. PTR001's existing $100/hr selling policy was untouched. Real PTR005 has no saved fixed selling rate; no rate was invented or written for it.
- Automated regression failures were reproduced before their fixes. Final checks: customer-repair DB 17 passed, catalog DB 13 passed, normal service-presets browser regression passed, independent review 132 focused tests passed, syntax and production build passed. Broad verification: 3,902 passed, 138 skipped, two preexisting failures (shared Checkbox contract and inventory-count SQL contract). An extra no-stock pricing integration has a stale expected rejection for internal-cost document sources; the same failure was independently reproduced on an isolated pre-task source copy. No tests were weakened to hide these failures.
- Existing quoted-Workorder display gap remains: internal price/override controls can show a blank placeholder because quoted workorders use frozen Estimate prices rather than separate internal selected-price snapshots. This also affects physical quote rows and predates this task. The document panel/footer and issued invoices show the correct frozen charges. A future display fix must not manufacture price snapshots or turn quote prices into editable overrides.
- Tax-control relocation remains a separate open item. No migrations, real catalog/rate edits, commits, pushes, or deployments were performed for this feature.

Evidence directory:
`/Users/karanpreetsingh/.codex/orchestrator/tasks/workorder-generator-c09a41b3/completed/hourly-part-rows-4173-20261127/`
Key files: `task.md`, `freeze-scoped.json`, `baseline-relative.patch`, `root-final-db-verification.json`, `root-existing-inventory-after.json`, `baseline-no-stock-result.json`, `qa/run-yrta7u/evidence.json`, `qa/verified-task-source-and-live-bundle.json`, and browser screenshots alongside the QA evidence. Fresh desktop sparse-row entry is in `qa/run-5t87Bq`; the no-approval draft/activation screenshots are in `qa/run-sJsI3f`. Test fixtures were resumed after test-oracle corrections without duplicating stock reservations.

### Inline compatibility history — 2026-11-27

Requested behavior: expand History directly under each truck or trailer configuration in the part editor. History review cannot select or confirm fitment.

- Verified in the signed-in Inventory Stock bottom panel on `localhost:4173`, after restarting against the existing loopback PostgreSQL database. For FS19915, searching for the 2020 Utility configuration and opening History showed Odoo order SRO09723, Unit 669, and **Listed on service order · Installation unverified**. The truck order SRO09578 was absent from this row. Keyboard collapse and reopen worked. The fit checkbox stayed clear and Save stayed disabled throughout. No catalog, order, or fitment changes were made in this preview.
- The browser regression failed before the row controls were implemented. `QA_BROWSER_CHANNEL=chrome npm run test:part-compatibility:browser` passed on the final build, including the 390px history panel and the Workorder transition from Previously used to Confirmed fit. Two focused PostgreSQL integration tests passed in a disposable database, including same-number parts from different manufacturers and 20 newer restricted workorders. Contract checks passed with 70 passed and one skipped.
- Revision `9b1c0e7ce6841051f0ae7587e8609c31a65102ed` plus working-tree changes. Final scoped file fingerprint `2d2a9f0d83e15dad172260072f7bf0069e4b1e4e`. No migration, deployment, or live data edits. Trailer 669's physical installation remains unverified.
- Follow-up read-only check on signed-in localhost:4173. FS19915 showed G2115 / SRO09578 under the 2021 Freightliner Cascadia row and 669 / SRO09723 under the 2020 Utility trailer row. Both showed **Installation unverified**. Neither order appeared in the other row. The same separation was verified with read-only queries against local PostgreSQL. No fitment was saved.

### Quoted Workorder price display fixed — 2026-11-27

This supersedes the blank-price display gap recorded above. Fresh testing first reproduced three blank price inputs on both existing closed hourly QA Workorders at localhost:4173. Frozen Estimate/Invoice rates remained intact.

- Authorized Office/Admin viewers with customer-financial and Parts access now receive a small read-only projection of the frozen Estimate's line IDs, catalog/labor identities, quantities, units, currency, and unit prices. Private quote/customer/approval data remains excluded. Hidden Parts, denied roles, removed financial permission, and cross-company reads remain protected.
- Quoted hourly, legacy labor, aggregate and serialized rows display **Estimate price** and the frozen rate. Same-item quotes with different rates show the original quantities under **Estimate rates for this item**; rates are not averaged or assigned to particular batches/serials. FCFS cost history remains separate.
- Exact saved quote-line identity handles repeated hourly items. Missing/malformed evidence produces **Estimate price unavailable** through the actual protected DTO; it never falls back to editable internal pricing controls. Newly added unquoted rows and ordinary Workorders keep their existing price controls and read-only/editability rules.
- No internal price snapshot was fabricated and no frozen quote, document, rate, inventory record, or workorder was changed by display testing. No new UI action or migration was added.

Final actual localhost:4173 checks: both existing approval-mode QA Workorders showed $100/hr, $125/hr and $40/ea on 1440px desktop and 390px phone, before and after full reload. The issued invoices stayed at $480 subtotal + $7 tax = $487. All 51 browser-used assets matched the final build. Office/Admin access passed; guest returned 401 and cross-company returned 404. Live Mechanic sign-in was not run because the fixture had no Mechanic credentials; denied-role projection/rendering has automated coverage.

All 14 all-company inventory/workorder/document/price-snapshot table counts and digests matched before/after, independently recomputed by root. The four issued document hashes stayed unchanged, both quoted Workorders retained zero internal price snapshots, and no pricing commands were attempted. The browser verifier blocked unrelated automatic vehicle-location lookups rather than refreshing fleet data.

Regression evidence: frontend Chromium reproduced the blank-rate failures before the fix; backend unit and real protected PostgreSQL reads reproduced the missing projection. Independent review found the missing-evidence DTO-marker edge, reproduced it across the real server/frontend boundary, then verified its fix. Final backend focused checks 63 passed, disposable PostgreSQL checks 24 passed, frontend follow-up checks 15 passed, independent re-review 21 passed, and customer-repair workflow checks 17 passed. Final build and syntax checks passed. Broad verification: 3,914 passed, 140 skipped, two preexisting failures (shared Checkbox contract and inventory-count SQL contract). The refactored labor read-only contract was updated with behavioral coverage and now passes.

Evidence directory:
`/Users/karanpreetsingh/.codex/orchestrator/tasks/workorder-generator-c09a41b3/completed/quoted-workorder-price-display-4173-20261127/`
Key artifacts: `task.md`, `baseline-relative.patch`, `freeze-scoped.json`, `business-before.json`, `root-business-after.json`, `qa/live-before.json`, `qa/live-after.json`, and desktop/phone screenshots. Final scoped source fingerprint `e3f50f033512dffe58c8a74eb3ab153d31e99d9554b8813faa07bed4efe46a7b`, revision `9b1c0e7ce6841051f0ae7587e8609c31a65102ed` plus uncommitted work. Concurrent inventory/compatibility changes were preserved. No commit, push, or deployment.

### Tax and labor placement clarification — 2026-11-28

User rejected moving labor entry to the right pane or adding complexity to the shared picker. Labor/service selection stays in ordinary part rows through Add part. Desired normal flow: choose product → use its saved tax category → apply the repair location's saved tax profile → calculate line tax. Product tax classification should be configured once in catalog/settings, not selected again on each workorder. Right-pane tax breakdown or exception handling is optional, not a mandatory extra step.

Current source check: hourly no-stock rows are recognized as labor, but `customer-document-source.service.js` still resolves automatic tax using job-level `laborTaxKind`, `partsTaxKind`, and repair confirmation. Saved per-product tax classification/default handling is an implementation gap; do not simply hide the existing controls or claim full automatic per-product tax is already implemented. No live behavior changed for this clarification.

## Entry format for future work

- Date, requested environment, source/build fingerprint.
- User decision or scope being checked.
- Actual interactions tested, including save/reload and affected downstream flow.
- Results, commands, screenshots/evidence paths, and exact blockers.
- Remaining gaps and next allowed action; keep planned behavior distinct from completed work.


## 2026-11-28 — Saved item/location tax simplification (in progress)

Environment: localhost:4173, local PostgreSQL localhost:5433/workorder_generator. Requested: save each catalog/labor tax category once, apply saved location tax settings, remove routine job tax selectors/confirmation, preserve one Add part and concurrent inventory changes; no commit/push/deploy.

Fresh baseline: app was stopped; started existing app with SAMSARA_SYNC_ON_STARTUP=false, health ready. Authenticated isolated QA shop existing closed Workorder showed estimate rates100/hr125/hr40/ea and487 total. Fresh labeled QA draft with two hourly catalog rows and physical part displayed Labor type, Parts on this job, Standard customer repair at this shop. Current financial source still used those form fields. Baseline screenshot and guarded script saved outside repo under orchestrator active/saved-item-tax-20261128/qa. Main DB backed up; 12 stock/document table digests captured. Migration217 already applied; no pending migrations before this task. These are baseline observations, not implementation proof.


### 2026-11-28 — Saved item tax: implementation and final verification

Verified behavior on localhost:4173 after a fresh build/restart:
- Physical parts and hourly/flat labor use the existing row picker. No new Add labor action. Labor type, Parts on this job, and the routine job tax confirmation are no longer rendered in Create/Detail.
- Admin saves `taxCategoryCode` once on a catalog item, including company-owned classification on Odoo-managed items. Existing legacy labor products can be classified from their existing picker. Office can create an unclassified item; tax classification remains Admin-only. Unknown categories require review, never an invented zero.
- Taxes Settings saves the normal location transaction context with the signed preview/apply setup. Automatic and explicitly bound manual setups marked review_required block new billing. Older unbound manual profiles retain their explicit lineTaxPolicy compatibility.
- Same tax-profile version preserves an issued quote's tax category/context. A material rate/state/policy change creates a new tax-profile version and requires an updated Estimate before Invoice in both approval modes. Optional approval remains optional after that replacement. Fresh daily evidence with unchanged verified address/state/policy and DB-confirmed identical active components/currency reuses the immutable tax version.
- Estimate issuance reserves no stock. Workorder creation/activation reserves physical inventory only. Manager consumption occurs once. Issued snapshots are immutable.

Final real-provider evidence: guarded QA run `run-bm54Sf` under orchestrator `active/saved-item-tax-20261128/qa`, real OpenTaxRate8301 Chino ZIP91710, 8.75%. Existing Add part picker selected PTR0011.5hr at100/hr, PTR0052hr at125/hr, and two physical hoses at40/ea. Both approval_not_required and required_external_customer completed Estimate → Workorder → Invoice,480subtotal+7tax=487. Draft/save/reload preserved rows/prices; no job tax controls. Fixture-only category/context changes after issuance did not alter quoted Invoice lines/totals. Stock6→reserved2→consumed4, then4→reserved2→consumed2; labor absent from stock tables. Real Admin category PATCH persisted all3 categories, stale CAS returned409; legacy category PATCH persisted with immutable audit. Existing-company inventory snapshots matched.

Regression evidence:
- RED: old UI displayed all3 job controls; financial saved-category baseline5fail; flat ea quoted labor3fail; manual context3fail; optional tax-profile mismatch1fail; missing scoped profile context1fail; unchanged daily provisioning created a new version; live staged tax Apply returned400 before its strict-body fix.
- Final normal commands: `npm run test:saved-item-tax:db`14pass; `npm run test:customer-repair:db`17pass; `npm run test:repair-tax-confirmation:db`24pass; `npm run test:location-tax:browser`pass (real disposable app/API/DB, preview/apply/context persistence,1440/768/390px). Changed-tax regression uses2 quoted hourly catalog rows with0 internal price snapshots in both approval modes: Invoice blocked, updated NY8.875% Estimate34.61tax/424.61total issued, required path reaccepted, Invoice succeeded, original snapshot/hash unchanged.
- Independent final verification140pass/0fail/0skip; independent review57targeted pass and no remaining substantive findings on frozen implementation.
- `npm run verify`:3950pass,141skip,2pre-existing failures: shared Checkbox source contract finds untouched PartCompatibilityChecklist.jsx; stock-count SQL source contract finds untouched inventory-count-imports.repo.js. Both offending files retain baseline hashes. Task-owned contract drifts were corrected, not waived.
- Final build4.08s,66served JS/CSS assets match local hashes, health ready. Global git diff --check clean.

Data and change preservation:434baseline files recorded; no baseline file deleted. Backup before migrations218/219 restored/rehearsed, each ledger replayed twice; applied SQL immutable. All12 pre-existing stock/issued-document table counts/content digests match before/after (only3 newly created labeled task QA companies excluded). Existing inventory source changes preserved; Git HEAD remains9b1c0e7ce6841051f0ae7587e8609c31a65102ed and staging remains unchanged. No commit, push, deploy, or hosted DB mutation. Local QA data/artifacts intentionally retained.


### 2026-11-28 — Fresh live test: manual labor + service preset, both approval paths

User requested live login/testing only; no application code changes. Used a headed browser against localhost:4173 with a newly labeled QA shop and live Chino91710 OpenTaxRate8.75% setup. Added PTR0011.5hr manually through the shared Add part picker. Selected/applied QA Live brake repair package, which filled PTR0052hr and BRAKE-1two ea in existing rows while preserving the manual row and work notes. Preset source/version and all rows/prices survived draft reload. Both approval_not_required and required_external_customer completed Estimate → Workorder → repair completion → Invoice. Both invoices were480subtotal+7tax=487. Customer acceptance was performed only on the required path; the optional path had no manufactured acceptance.

Stock evidence: estimates/customer approval reserved0; each Workorder reserved2physicalhoses; manager consumption occurred once (onhand6→4→2). Both hourly labor items remained absent from9stock/usage tables. Pre-existing-company inventory snapshots matched. Protected role/company negatives also passed. Both issued Estimate/Invoice snapshots and hashes remained unchanged through final review.

One non-blocking product issue observed: background POST /api/vehicles/{manual-QA-asset}/live-location returned500 for manual assets (Samsara-only capability). It did not block the tested flow; no fix was attempted because code changes were forbidden. A QA setup attempt initially used an incorrect optimistic-version field; only the external harness was corrected, not product code.

Evidence: orchestrator active/live-full-flow-presets-20261128/qa/run-nEznrq/evidence.json, verification-summary.json, screenshots for both presets/estimates/invoices. Logged into isolated Admin/Office QA accounts; the final signed-in Office Invoice was reopened in a headed browser for inspection. Before this documentation append, all458baseline workspace-file hashes, HEAD, staged patch, and unstaged patch matched exactly. This journal entry is the only repository edit; no implementation, build, migration, commit, push, or deployment. QA fixtures/artifacts intentionally retained.


### 2026-11-28 — Fresh vehicle/part compatibility live check on4173

Testing only, using the existing labeled QA Live Full Flow company/accounts. Application code and migrations unchanged. Headed live browser checked Admin catalog Details, compatibility search/history, Save, reload, Inventory Vehicle configuration filter, Office Workorder row search, and installed-part fit confirmation.

Observed PASS:
- Selecting truck2022 Freightliner Cascadia DD15 and trailer2023 Utility3000R compatibility checkboxes persisted after Save/reload. Inventory filtering showed the matching part and excluded the unconfirmed one; resetting the view restored ordinary catalog results.
- Odoo QA order history remained scoped to truck versus trailer and labeled Listed on service order · Installation unverified. Opening/searching/collapsing history never selected a checkbox or enabled Save.
- Completed installed evidence appeared as Previously used, not Confirmed fit. Office explicitly confirmed the installed part; the Workorder picker and Admin catalog then showed Confirmed fit.
- Returning the QA allocation invalidated its fit evidence; an older pending compatibility edit returned409. Reload cleared stale selections rather than silently saving them.
-390px Inventory filter and per-configuration History stayed within the viewport; bottom panel behavior passed.

Additional live matrix: another unit with the same2022 Freightliner/Cascadia/DD15 specs received Confirmed fit; differentyear2024, differentengineDD13, Volvo/VNL/D13, and unknown specs stayed unconfirmed while normal part search remained available. Another2023 Utility3000R trailer matched. A second FIT-1 from Meritor was created through the real Admin API with a separate catalog ID and did not inherit Bendix FIT-1 fitment, including on matching trucks/trailers. These are company-scoped software fit flags; actual physical fit was not independently established.

Evidence: orchestrator active/live-part-compatibility-20261128/run-AkReDD/evidence.json, configuration-matrix.json and screenshots. Primary script and matrix each compared all-company stock tables before/after: inventory_items, inventory_positions, inventory_position_balances, inventory_serialized_units, inventory_stock_movements, inventory_aggregate_cost_layers — exact counts/content digests unchanged. QA-only catalog/assets/Odoo history/workorder allocations and drafts were created/changed for testing. No existing business fitment was edited. All458baseline workspace-file hashes and HEAD matched before this journal append; journal is the only repository edit. No commit, push, deployment, implementation fix, or build.


### 2026-11-28 — Fixed paper-sized Estimate/Invoice preview on localhost4173

Requested: keep a full document appearance and shrink it to fit small screens/panes instead of enlarging text or rearranging document rows. Before changes, live issued QA Invoice reflowed into a two-column card at429px/366px panes and hid its table header; the688px pane used four columns. Read-only browser checks reused the existing labeled QA Live Full Flow company and issued documents.

Implemented: shared renderer now lays out a794px-wide A4 page (minimum1123px high) and scales down to its actual container, capped at1. One ResizeObserver tracks container/document size; the frame follows scaled height, including long documents. Removed superseded mobile/card and pane-specific paper overrides. Toolbar controls remain responsive. Print/PDF templates, saved documents, prices, tax, inventory, and database untouched.

Verification: new actual-browser regression failed2/2 against the original renderer/styles, then passed2/2 with the fix. It checks container-only resizing, no enlargement, four-column table/header, phone width, long70-row documents, and switching Estimate/Invoice. All customer-document tests passed84/84 (node --test frontend/src/features/customer-documents/*.test.js); frontend build passed3.99s. Fresh-built localhost4173 live Estimate and Invoice checks each passed at1440/768/390 viewport widths: fixed layout794px, displayed widths429/688/366px, header visible, four columns, no page overflow, matching scaled frame height. Both document totals remained487. Screenshots visually inspected at390 and1440. Independent frozen-diff review PASS; export/PDF path unchanged.

Evidence: orchestrator active/scaled-document-preview-20261128/{live-after.json,after-invoice-390.png,after-invoice-1440.png,task-relative.patch,frozen.json}; /tmp/document-scaling-red.log, /tmp/document-scaling-green.log, /tmp/document-preview-tests.log. Pre-existing458 baseline file hashes preserved except the intended customer-document stylesheet; HEAD unchanged. No commit, push, deployment, or business-data mutation.

Broad verification: npm run verify completed with3952pass,141skipped,2pre-existing failures: shared Checkbox contract (PartCompatibilityChecklist native checkbox), and inventory-count-imports source contract expecting an older ON CONFLICT form. Neither owning file changed in this task. git diff --check passed. Final reviewed four-file manifest hashes and HEAD matched.


### 2026-11-28 — Resolved the two verification failures; guarded inventory DB regressions

Scope: fix shared Checkbox contract violation and outdated stock-count conflict assertion, preserving concurrent inventory implementation. Production change is only the existing PartCompatibilityChecklist checkbox import/control: native input replaced with shared Checkbox. No inventory repository, migration, pricing, tax, or document-renderer changes in this task.

Regression evidence: original two-test command reproduced both failures (/tmp/two-regressions-red.log). New real-browser checklist regression failed against the original native checkbox (13px versus required shared16px), then passed with the change. It covers pointer/keyboard selection, checked state, disabled fieldset, read-only display and390px width using actual component/CSS with fixture API responses; this is component-browser evidence, not a fresh signed-in localhost workflow. The inventory contract now checks migration213 and the exact company/location/catalog/UOM partial-index target, including the local-provider/non-null-catalog predicate, retaining rejection of stale number-based/predicate-free targets. Real PostgreSQL regression proves same-number parts from different manufacturers remain separate local balances after explicit count review. Existing measured fixture now uses stockable lb rather than forbidden stock-tracked hr, and retains invalid/stale precision checks.

Test safety correction: the delegated count integration command mistakenly ran against the local app database (not remote) and swallowed FK errors during its old per-company cleanup. Four generated Count integration companies from this task retained rows. Root made a private full local DB backup, verified all10 saved pre-existing inventory table counts/digests matched when excluding only those four exact confirmed QA companies, then transactionally removed those companies' rows/profiles and their8unused task manufacturer identities. Existing10 table counts/content digests matched the saved snapshot exactly before cleanup committed. Older test/business records were preserved. Evidence outside repo: two-regressions-20261128/{count-fixture-audit.json,existing-data-excluding-task-fixtures.json,fixture-cleanup-result.json}; private backup retained.

Prevention: count integration now refuses any DB except the canonical receipt_test_<32hex> disposable DB before fixtures; a direct app-DB negative run failed before fixture work (/tmp/count-app-database-refused.log). Added the count test to npm run test:inventory:workflows:db. Removed its obsolete catch-and-ignore per-company cleanup: parent runner creates/migrates and force-drops only its own disposable database in finally, including failed runs. Separate migration-schema teardown remains.

Final verification on the reviewed five-file freeze: npm run verify exit0:3956unit tests passed,141integration tests intentionally skipped by default;57unit-directory tests passed; structure, backup/restore, performance tooling, syntax checks and build passed (3.90s). npm run test:inventory:workflows:db exit0,26/26 passed with no skips (including count import, manufacturer identity, compatibility, costing and purchasing). npm run test:customer-repair:db exit0,17/17 passed with no skips, including Estimate → Workorder → Invoice with and without customer approval, tax-profile replacement, retries, no duplicate consumption, and concurrent voids. Both DB commands used fresh disposable databases. Independent frozen-diff review PASS and focused10/10 checks PASS. git diff --check clean.

Logs: /tmp/two-regressions-verify-final.log, /tmp/two-regressions-inventory-db-guarded.log, /tmp/two-regressions-customer-workflow.log, /tmp/checklist-browser-red.log, /tmp/checklist-green.log. Task/freeze: orchestrator active/two-regressions-20261128, fingerprint f58673b9a5e0caa467b9b49518b51b6f5fc60956964b1788e3babd23607859a7 at HEAD9b1c0e7ce6841051f0ae7587e8609c31a65102ed. No commit, push or deployment.


### 2026-11-28 — Fresh localhost4173 full-flow and mobile document retest

Testing only; no application code changes. Fresh labeled QA shop QA Live Full Flow 2026-11-28 53aade7d on guarded localPG5433/workorder_generator, with new Admin/Office/mechanic QA accounts. Reused external opt-in QA harness and real localhost4173 UI/API; actual Census/OpenTaxRate Chino91710 lookup8.75%. Existing business catalog/stock was not edited.

Both approval_not_required and required_external_customer passed manual PTR0011.5hr + service preset filling PTR0052hr and BRAKE-1twoea into existing rows; draft save/reload; Estimate issue; customer view; Workorder creation; repair completion/manager approval; Invoice issue. Required path used an actual QA customer response; optional path created no fabricated acceptance. Both issued Estimates/Invoices totaled480subtotal+7tax=487. Estimate/customer response reserved0; Workorder reserved2physicalparts; manager consumption occurred once perflow (onhand6→4→2), reservations cleared; labor remained absent from9stock/usage tables. Four issued document hashes remained unchanged through final mobile inspection.

Fresh signed-in shop and separate customer-link browser views:16/16 mobile checks passed across both approvalpaths × Estimate/Invoice × shop/customer ×390/320px. Fixed794px paper layout/minheight1123 remained intact with four columns/header; scaled widths shop366/296 and customer340/270px; matching scaled scroll height, totals visible, no horizontal overflow or JavaScript page errors. Actual screenshots visually inspected for customer Estimate390, shop Invoice390, customer Invoice320. This is live mobile-sized Chromium evidence, not physical-device testing. QA customer links created only for new QA workorders; no email sent.

Non-blocking issues observed, not fixed in this testing-only request: manual QA assets trigger background /live-location500 (two captured requests); optional-approval customer document screen shows raw “not applicable” wording below the Estimate instead of a friendlier label. Full lifecycle and paper rendering passed despite these issues.

Preservation: all10 existing-company inventory tables matched exact before/after counts/content digests, including after customer-link/mobile checks. All471 baseline source-file hashes, HEAD and both staged/unstaged patches matched before this journal append. Journal is the only repository edit; no build/restart needed after prior fresh build; no commit, push or deployment. New labeled QA records intentionally retained for inspection.

Evidence: orchestrator active/live-full-flow-mobile-retest-20261128/qa/run-xGz9Sg/{evidence.json,mobile-documents.json,final-preservation.json,*-shop-*-390.png,*-customer-*-390.png,*-320.png}, source-preservation.json. Commands: opt-in external full-flow.mjs exit0 (/tmp/live-full-flow-mobile-retest.log); mobile-documents.mjs exit0 (/tmp/live-full-flow-mobile-documents.log); final read-only snapshot/hash comparison PASS.


### 2026-11-28 — Fixed optional approval wording and manual vehicle live-location errors

Authorized fixes only. Fresh pre-fix localhost4173 check reproduced “not applicable” in the optional-approval customer Estimate and manual vehicle /live-location500 (live-before.json, before-optional-estimate.png).

Changes: CustomerRepairPortalPage maps optional/no-response-needed Estimates to “No approval required” in both summary and document views, while accepted remains Approved/Estimate approved and required pending retains customer actions. Vehicle lookup checks provider/mapping capability before any selection, detail, periodic or explicit refresh call; manual/incomplete assets retain saved location and no longer claim to be applied from Samsara. Backend manual live-location requests return the unchanged vehicle with the existing {vehicle} response shape, without calling Samsara or writing location. Missing/scoped-out assets return404; mapped Samsara GPS behavior remains. No new capability response metadata, inventory owner/migration edits, or dependencies.

Regression evidence: actual portal browser tests RED2optional cases, then GREEN4 including accepted and required-pending interaction. Actual mounted original controller browser regression RED2 (manual3POSTvs0; unmapped asset requestedGPS), replayed by an external esbuild loader against backed-up original controller without swapping workspace files; final mounted-hook tests GREEN. New service/route tests cover no provider/update call for manual, cached data, original response shape, scoped404 and mapped Samsara refresh. New tests discovered by normal npm run test:unit. Logs /tmp/portal-wording-red.log, /tmp/manual-location-red-replay.log, /tmp/portal-wording-green.log. Independent focused suite37/37 PASS.

Final frozen ten-file verification: npm run verify exit0,3968unitPASS/141default integration skips,59unit-directoryPASS, structure/backup-restore/performance/syntax/buildPASS (4.17s). npm run test:customer-repair:db exit0,17/17 PASS on a fresh disposable DB. Independent review PASS; fingerprint403cfe2be3c3dc801050bed549b5e1061fbeb26b370527f03c847e9ebf468eb3 at HEAD9b1c0e7ce6841051f0ae7587e8609c31a65102ed.

Runtime: verified only identified checkout listener21405, stopped it after final build, started same checkout via npm run start:local (new87773). Health/live/ready/homepage200 and unauthenticated live-location401. LocalPG5433/provider8301 retained; no other Node app port was active.

Fresh signed-in localhost4173 retest used new labeled QA shop QA Live Full Flow 2026-11-28 088b1193. Both approval_not_required and required_external_customer passed manual labor + service preset, draft save/reload, Estimate issue/customer view, Workorder creation, completion/manager approval, and Invoice issue. Required customer actually accepted; optional path created no acceptance. Both totals480+7tax=487. Estimates/response reserved0, Workorders reserved2physicalparts, consumption once perflow (onhand6→4→2); labor remained outside9stock/usage tables. Browser saw zero automatic live-location requests for manual QA vehicles.

Post-fix mobile/customer checks:16/16 passed at390/320 across both approvalpaths × Estimate/Invoice × shop/customer. Full794px paper layout/fourcolumns/header persisted, scale fits container, no overflow; optional summary and document explicitly showed No approval required; accepted document showed Estimate approved. Actual manual POSTs returned200 with vehicle data identical to GET; authenticated cross-company request404; unauthenticated401. No browser page errors or HTTP failures captured in the browser checks. Mobile screenshots visually inspected (optional customer Estimate390 and required Invoice320). Mobile-sized browser proof, not physical-device proof.

Preservation:10existing-company inventory tables exact counts/content digests unchanged after all live/mobile checks;4issued revision hashes unchanged. All471 baseline file hashes outside authorized ten-file owners were preserved before this journal append; HEAD/staging unchanged and no unexpected files. Journal is the additional documentation edit. New isolated QA records intentionally retained. No commit, push or deployment.

Evidence outside repo: orchestrator active/portal-manual-location-fixes-20261128/{frozen.json,task-relative.patch,source-preservation.json,qa/run-lW6m3r/evidence.json,qa/run-lW6m3r/mobile-documents.json,qa/run-lW6m3r/final-preservation.json,screenshots}. Commands/logs: /tmp/portal-manual-location-verify.log exit0; /tmp/portal-manual-location-workflow-db.log exit0; guarded external full-flow.mjs (/tmp/portal-manual-location-live-flow.log) exit0; mobile-documents.mjs (/tmp/portal-manual-location-mobile.log) exit0.


### 2026-11-28 — Final workflow review, minimal fixes/cleanup, and complete retest

Scope reviewed: preset authoring/application, shared physical/hourly labor rows, saved item/location taxes, Estimate without stock, optional versus exact customer approval, Workorder reservation/consumption, immutable Invoice, mobile/full-paper documents, customer access, and manual versus Samsara location refresh. Three bounded read-only reviewers inspected canonical owners; financial backend review found no substantive remaining defect in its scoped auth/revision/stale/retry/void/race/rounding/discount/tax/labor-stock paths. Root independently checked stock/cancellation integration and protected existing data.

Confirmed and fixed:
- Admin preset editor used master_match catalog search, hiding hourly no_stock PTR001/PTR005. Existing generic parts[] already supported multiple hourly rows: changed only the search purpose to workorder_assignment and clarified Planned parts and labor/Add part labels. No new labor array/schema. Original live Admin search returned no PTR001; actual browser original-source replay failed selecting PTR001, then passed after the change.
- Preset entry still required an extra Use/Change preset launcher despite the requested selector. Removed launcher/open-close wrapper, making the existing selector directly available under Parts. Kept explicit preview/Apply and replacement confirmation, manual row/notes/prices, existing legacy presets, and list-error retry. A new browser regression failed on the old extra launcher. Review caught a keyboard regression in the first simplification: applicationId remount dropped focus and refetched the list. Regression reproduced null focus; final scope-only key/local candidate reset restores focus after Apply/Replace, prevents stale applied-version preview, and retains exactly one list fetch.
- Billing Settings sample preview still overrode canonical40px paper padding with0. Reproduced live at commercial Settings; real-renderer+commercial-CSS regression failed0versus40 on all sides. Removed four obsolete/duplicate descendant overrides; Settings now uses the shared full-paper layout and margins.

Proven unused code removed: JobTaxClassification component and stylesheet (no consumers), six unconsumed CreateWorkorderForm tax props/callbacks, unused isQuotedHourlyCatalogLine alias, obsolete portal direct-child paper selectors, and compact renderer flag/caller. Legacy persisted tax fields, old labor data, confirmation logic and inventory implementation were retained where still consumed. No new dependencies, migration, inventory repository rewrite, or pricing architecture change. Original files retained outside repo.

Regression evidence: /tmp/final-hourly-editor-red-replay.log (original editor search, adapting only old Add catalog part label to reach actual failure); /tmp/final-preset-selector-red.log (extra launcher); /tmp/final-preset-focus-red.log (focus lost); /tmp/final-settings-paper-red.log (padding0). Corresponding focused tests passed; new/extended browser tests run through normal npm run test:unit. Final independent16-file review PASS, including a separately executed3/3 scaling browser suite; final fingerprint79c6cc0f046cfc5aa6b861b018146518773a1deef9fc9d6f03b6a611c3c66ac9 at HEAD9b1c0e7ce6841051f0ae7587e8609c31a65102ed.

Final automated validation:
- npm run verify exit0:3972unitPASS,141default integration skips;59unit-directoryPASS; structure/backup-restore/performance/syntax/buildPASS (3.74s). Final log /tmp/final-workflow-verify-complete.log. Earlier intermediate runs are dated pre-fix evidence only.
- npm run test:inventory:workflows:db26/26 PASS; npm run test:customer-repair:db17/17 PASS; npm run test:saved-item-tax:db1/1 PASS; QA_LOCATION_TAX_PROVIDER=local_fixture npm run test:location-tax:db6/6 PASS. All canonical runners used fresh disposable databases and removed only those databases.
- npm run test:service-presets:browser PASS: isolated DB/base13checks and actual preset lifecycle, autosave/reload, Office scope,1440/390preview and desktop/phone hourly Add part rows. Artifacts /var/folders/jl/d6t_7tx57rd6q1ql2rbw7k740000gn/T/service-presets-browser-K7Ljmi.

Fresh final localhost4173 proof after build/restart: Admin authored and saved a preset through the real UI containing PTR0011.5hr, PTR0052hr, BRAKE-1twoea; hard-reloaded and reopened it; verified all3labels/quantities/units; published it. Fresh QA shop QA Live Full Flow 2026-11-28 69fe5bc8 then applied that preset through the direct selector for both approval_not_required and required_external_customer and completed Estimate → customer view/required acceptance → Workorder → completion/manager approval → Invoice. This final run tests all3rows coming from the authored preset; the earlier baseline run separately exercised manual labor preservation plus preset expansion. Both final totals480+7tax=487 using actual Chino91710 OpenTaxRate8.75%. No fabricated acceptance on optional path; no stock at Estimate/response;2physical reservations on each Workorder; consumption once (onhand6→4→2); no labor stock in9usage/stock tables. Zero automatic manual live-location requests.

Final mobile:16/16 passed at390/320 across both approval paths × shop/customer × Estimate/Invoice; full794px paper with four columns/header, fitting scale and no overflow. Optional wording No approval required; required Estimate approved. Direct manual refresh200 with unchanged saved vehicle; cross-company404; unauthenticated401; captured browser HTTP/page errors=0. Billing Settings preview also passed1440/390/320 with40px paper margins. Screenshots visually inspected for inline preset+rows, Settings phone preview, and prior shared-paper assertions. This is mobile-sized browser evidence, not physical-device testing.

Preservation: before any fixes, recorded2465 existing tracked/dirty source-file hashes plus HEAD/staged/unstaged patches and all existing company IDs with10inventory-table + issued-document snapshots. After all testing, those existing company table counts/content digests and issued revisions matched exactly;4new issued revision hashes remained unchanged. Every source path outside the16authorized change paths remained identical before this journal append; HEAD/staging unchanged, no unexpected files. Journal is the additional documentation edit. Fresh labeled QA records intentionally retained for inspection. Restarted only the confirmed checkout listener87773; current main localhost listener40745, healthy. No commit, push, deployment, or remote DB mutation.

Evidence outside repo: orchestrator active/final-workflow-review-20261128/{frozen.json,task-relative.patch,source-preservation.json,existing-data-before.json,existing-data-after.json,qa-before/run-xovoPR,qa-after/run-3yaadH,settings-paper-before.json,settings-paper-after.json,screenshots}. Live logs /tmp/final-workflow-live-after.log, /tmp/final-workflow-mobile.log, /tmp/final-workflow-settings-live.log.

### 2026-11-28 — Staging delivery and post-push tax fixture correction

User authorized committing and pushing all pending product changes, including inventory. Commit c423d816 was pushed normally to origin/staging with exact remote parity; local generated evidence remained outside the commit. Post-push npm run verify passed (3972 unit tests, 141 default integration skips, 59 unit-directory tests, build); disposable inventory workflows 26/26, customer repair 17/17, location tax 6/6 and saved-item tax 1/1 passed. Authenticated deployed staging login and preset editor hourly PTR001 search passed without saving a hosted record. Full hosted financial flow is not established by that smoke check.

GitHub CI run 46221109964 exposed stale OpenTaxRate integration fixture assumptions: missing saved item categories, unconfirmed location transaction context, and legacy job tax selector expectations. Reproduced via npm run test:opentaxrate:db (/tmp/staging-push-opentaxrate-red.log). Updated only the fixture to seed confirmed Settings context and saved pricing categories, assert legacy job choice cannot override those categories, and retain rejection of unsupported fabrication and missing categories. Canonical disposable runner then passed 14/14 (/tmp/staging-push-opentaxrate-green.log); independent read-only review passed. No product tax behavior was relaxed. Follow-up CI/deployment verification pending at this entry.

Post-push CI also exposed a status-menu browser synchronization race: selecting Active launched a work-log PATCH, but the geometry loop reopened the menu before the resulting controller update settled. Same line176 timeout reproduced in the local original test (/tmp/staging-role-recheck.log). The test now requires the exact PATCH to succeed and the enabled Active control to render before geometry measurements; existing four-width and reload assertions are retained. Independent review passed and full four-role disposable browser suite passed (/tmp/staging-role-sync-green.log, isolated port4219). An initial overlapping-port run was invalid (401) and excluded. Batch navigation, stock-page efficiency, inventory pricing hierarchy and shared rates also passed locally. No runtime code changed in these CI fixture/synchronization repairs.
