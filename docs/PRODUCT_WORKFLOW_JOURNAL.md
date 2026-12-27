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

### 2026-11-28 — Hosted OpenTaxRate setup and staging financial QA

Authorized staging-only deployment in Railway junior. Created opentaxrate API plus dedicated persistent PostGIS database, separate from app inventory. Pinned equated-org/opentaxrate source7c29eef70a1a76ede2fbb53ad32a73e36ba80a1b. Configured predeployment migrations, /health readiness, app provider URL/key; deployed app commit687a798. Public API https://opentaxrate-staging.up.railway.app. California live state lookup enabled; other states not loaded/verified. Health200, bad key401, actual Chino91710 street lookup200/authority/CDTFA8.75% (7.25state+1.5local). User approved displayed Railway CLI access; production not modified.

Fresh isolated QA company QA Hosted Tax Flow1128 f49628, shop QA Hosted Shop1128. Actual Settings ZIP lookup/review/apply and Commercial profile publication exercised. UI authored/reloaded/published QA Hosted Brake Service1128 preset with1.5hr×100,2hr×125,and2physical×40; applied into existing rows. Both optional EST-QA-000001→WO-000001→INV-QA-000001 and required EST-QA-000002→WO-000002→INV-QA-000002 passed actual browser issue/customer view/workorder completion/manager approval/invoice issue. Required customer actually accepted, workorder unavailable before response; optional had no acceptance event. Both480+7tax=487. Estimates and acceptance reserved0; each workorder reserved2QA physicalparts, completion consumed once; QA onhand6→4→2, reserved0 finally. Labor absent from9stock/usage tables. Invoice/estimate lines/totals equal, issued estimate hashes unchanged.

20mobile-sized browser checks at measured CSS320/400 passed shared794px fullpaper, header/fourcolumns, scaled fit/nooverflow across shop/customer, estimates/invoices and approval paths. Not physical-device proof. Existing row digests unchanged in10inventory/catalog/usage tables; only isolated QA fixtures added. QA records retained. Prior original-company QA no-PO receipt request remains awaiting approval and unposted.

Three confirmed product defects remain, not fixed in setup/test scope: (1) New Location rejects legacy Default Company UUID through strict companyId zod validation (500); valid isolated QA company bypassed this blocker. (2) SPA creation of second draft retained old preset application marker while rows were blank; selecting preset reported already applied; fresh full-page Create cleared state. (3) Customer PDF export500: ENOENT mkdtemp /app/.tmp/customer-document-*; missing temporary parent directory. Onscreen documents passed. Missing and cross-workorder customer grant both404. Final external verifier deliberately exits1 for PDF failure, while inventory/document/stock/labor assertions and access negatives pass. No all-pass claim.

Evidence outside repo: /Users/karanpreetsingh/.codex/orchestrator/tasks/workorder-generator-c09a41b3/active/railway-opentaxrate-20261128/{report.md,provider-live-results.json,verification-final.json,mobile-checks.json,optional-*.json,required-*.json,status-*.json,*320.png}. /tmp/staging-pdf-export-failure.log contains exact runtime error. Product source unchanged; no commits/pushes. Journal is the documentation edit for this hosted test.

### 2026-11-28 — Three hosted workflow defects fixed, deployed, and retested

User authorized all three fixes, regression tests, staging deployment and both full-flow/PDF retests, preserving inventory. Minimal runtime edits: createLocationSchema uses canonical DATABASE_UUID_PATTERN (legacy Default Company accepted; derived update schema consistent); resetWorkorderFormForCreate clears servicePresetApplication together with rows; customer PDF writer mkdirs configured temp parent before isolated mkdtemp. No dependencies/migrations/inventory implementation changes.

Each regression reproduced failure before fix: schema+actual admin API legacy ID ZodError (/tmp/staging-location-red.log,/tmp/staging-location-api-red.log); actual useRoleRouteNavigation browser click and model stale marker (/tmp/staging-preset-reset-red.log); missing PDF parent ENOENT (/tmp/staging-pdf-fix-red.log). Final GREEN focused tests and independent19/19 focused review passed. Disposable location/tax7/7 (plus maintenance13), inventory26/26,customerrepair17/17 and servicepreset lifecycle/browser passed. npm run verify exit0:3975unitPASS142defaultintegrationSKIP,59unitdirectoryPASS,structure/backup/performance/syntax/buildPASS. Logs /tmp/staging-three-verify.log,/tmp/staging-three-*-db.log,/tmp/staging-three-presets-browser.log. Independent read-only review found no blocking issue; frozen product hashes unchanged.

Explicit source-only CLI upload deployed Railway junior/staging app e151606c-766a-429d-8a1b-37ac43492572 SUCCESS, readiness200. Git HEAD stays687a798; no commit/push. Prior deployment29cdaad0 remains rollback target. Existing hosted tax configuration/API/dedicated DB retained, production untouched. Previously failing live Default Company New Location now created QA Legacy Company Fix1128 (b14fbfc6-b3a3-41eb-a112-b440fc3584a1), reloaded successfully.

Fresh isolated QA company029ec52a-08d7-4394-8fe2-fafb4f2f14c1 QA Hosted Fix Retest1128 029ec5/shopcb306b95-bab1-4169-b733-58cb51617cdc QA Fix Retest Shop1128. Actual Settings ZIP91710 live8.75% CDTFA review/apply and commercial profile publication passed. UI authored/saved/reloaded/published QA Fixed Brake Service1128 with1.5hr×100,2hr×125,2parts×40; both flows applied all3 into existing rows. Optional EST-QA-000001→WOeae5bd60-18aa-48b0-9255-ad40ec62c667→INV-QA-000001 completed without response. Required EST-QA-000002→WO667a9849-78c7-4adc-ae4c-1ddce604b05e→INV-QA-000002 completed after actual QA Fleet Manager acceptance; Activate Workorder enabled after acceptance. Main Create intentionally remains disabled for required-approved path; canonical activation is in Documents. Both totals480+7=487, invoice/estimate lines/totals equal. Manager review/completion passed; stock6→4→2, eachWOreserved2thenconsumedonce; allestimates/acceptance0reserved; labor0 in9stocktables. Actual SPA second draft via Operations→Create after completed optional job was clean and reapplied same preset successfully, without reload workaround.

20mobile-sized browser checks320/400 passed794px fullpaper/header/fourcolumns/total/fit/nooverflow, screenshot inspected; not physical-device proof. All8 actual browser PDF downloads passed (shop/customer × estimate/invoice × both paths); each1pageA4 and expected3rows/totals extracted. Additional4customer PDF endpoints200/applicationPDF; missing/cross-workorder grants404; unauth staffPDF/locationPOST401 with validOrigin, missingOrigin403CSRF. Existing10inventory/catalog/usage tables preserved by baseline row digests, all6priorissuedrevisionhashes unchanged. Fresh QA fixtures retained, previous QA untouched. Unrelated tracked/untracked source hashes and staged patch preserved. No commit/push.

Evidence: /Users/karanpreetsingh/.codex/orchestrator/tasks/workorder-generator-c09a41b3/active/staging-three-fixes-20261128/{report.md,verification-final.json,hosted-evidence-summary.json,mobile-checks.json,hosted-access-and-health.json,deployment-status.json,deploy-source-manifest.json,optional-*.pdf,required-*.pdf,*320.png}. Restricted bearer links omitted. California-only tax scope unchanged.

### 2026-11-29 — Purchasing, batch pricing and stock-removal audit

User requested checking purchase entry, batch pricing, all stock workflows and flexibility when removing parts/tires from vehicles. DIAGNOSE only: no product fixes, commit, push or deployment. Current staging remains reviewed three-fix deployment e151606c. Created isolated QA Stock Audit1128 company921f8355-1db3-4e46-bec1-9f6a016b9a23, sourceb81d871c-9179-42df-bc05-4317c0277329 anddestination8f3918cf-05a5-4040-8aeb-de2cefaff59c; setup changed only newQA company/item policies/grants. All pre-existing row digests preserved across87 inventory/catalog/workorder tables. Prior source files matched previous frozen-final hashes before this journal append.

Live PASS: purchasePO-BA3222EC created/saved/reopened; QA approval setup required clearly, thenplaced; partial receipt1of2@20directtoQA-BIN, remaining1cancelled without reversing receivedstock. Initial6@10 + new1@20 batches shown separately; corrected onlynewbatch to22 with auditreason/version while sourcecost20 retained andselling40 unchanged. Removed untracked serialized QA tire without earlier install history or actual serial, received by generatedQR, inspected/routed/released toQA-BIN; finalin_stock/serviceable_used andone stockreturn. Damageheld1 madeusable7→6; defaultpolicy blockedrelease, QA-policy+inspection/bin released6→7. Transferdispatched/received1intoexactQA-DEST-BIN, physicalsource6/dest1. Selective destinationcount1withzerovariance applied without altering otherstock. These quantity/UI passes do not establish transfer costing.

Confirmed HIGH gap: transfer331a0aab-8811-48de-af39-fea50f313d04 moves physical stock but not aggregate batchcost lineage. Canonical read-only pricingprojection afterreceipt: sourcephysical6/batch7, destinationphysical1/batch0; source6@10+1@22costrecords retained atsource, destinationavailableBatches empty. Existingcoretests missed this cross-workflow cost invariant. Intentionalcost-verifierexit1 /tmp/stock-audit-transfer-cost.log; transfer-cost-projection.json records exact discrepancy. Owners inventory-stock-tasks.repo.js physical dispatch/receive and inventory-selling-policies.repo.js locationfiltered batches.

Confirmed HIGH gap: quantity catalog part can enter legacy removal/handoff, then receipt fails INVENTORY_REUSE_TRACKING_REQUIRED Only exact serialized units can use removed-part custody. Actual stagecase5735042d-23c3-405e-a029-ae1203a503d2/LEGACY-544E01E5 remains awaiting_handoff, no addedstock. Disposableprobe reproduces quantity+measured_bulk; serializedworks, no_stockphysicalintake correctlyrejected. inventory-reuse.repo.js legacy_track acceptsphysicalcatalog while subsequentcaseactionrequiresserialized. Do not repair by globally changing existing catalogtracking or merely deleting guard.

Confirmed MEDIUM: opening that secondpart receipt retained Evidence from the prior tire release; corrected beforeattempt so wrongitemnote notsubmitted. InventoryCustodyWorkspace.openCase resets serial but carriesdraft; screenshotquantity-return-stale-evidence.png. OtherobservedUXgaps: transferdropdownlistsothercompanies although backendrequiressamecompany; stockdamage/transfer navigation retained oldtaskOwner/reuseCaseId andlaterTasksclick reopened prior tirecase; BacktoMywork clears. Tracked removal isflexible about priorhistory/serial, butrequirescatalogselection, permission andindividualphysicalidentity. No fulltire axle/tread workflow audited.

Automation: coreinventory26/26PASS; pricing14/14+legacymigrationPASS; pricinghierarchy isolatedbrowserPASS overrides/reset/reload/audit/role/tenant. Extendedreuse/positions/exactunit29tests:27PASS,2FAIL. Two oldfixtures: direct Units repo lookup usesobsolete isAdmin insteadadminCompanyIds (canonicalservicerehearsal findscustodyasset; oldcallno); atomicserializedcreatefixture omitsrequiredpricing.parts/fingerprint andgetsWORKORDER_PRICING_REQUIRED. Neither fixture repaired in diagnosis, no production checks relaxed. Repair/core/scrap covered by passingDBtests, not fullstagingUIjourneys. SupplierinvoiceOCR/fullbillUI, physicalcamera andallroles/devices notrerun.

Evidence outside repo: /Users/karanpreetsingh/.codex/orchestrator/tasks/workorder-generator-c09a41b3/active/stock-audit-20261128/{report.md,before.json,after.json,transfer-cost-projection.json,reuse-probe.json,directory-rehearsal.json,damage-held.json,qa-scope.json,*.png}; logs /tmp/stock-audit-*.log. QAfixtures retained. Audit finds issues; do not claim allstockflowsworking. Journal is the only documentation edit this audit.

### 2026-11-29 — Stock workflow fixes and simplicity retest (local QA)

User authorized fixing the stock audit findings and testing repeatedly for simpler operation. Work stayed local, with existing source changes preserved; no commit, push or deployment. Isolated localhost4259 used disposable inventory_feature_qa_74b0249839bf4486819b0434ec9ddf2d, separate from the business database and existing4173 listener. No Railway/staging inventory was written. Baseline tracked/untracked hashes and original dirty-file copies are retained outside the repository.

Transfer dispatch/receipt/physical return/damage/loss now move exact aggregate batch/position cost lineage atomically, including the active cost correction and known currency when amount is unknown. Separate hold allocations handle multiple damaged partial receipts from one batch. Quantity/measured takeoffs use custody identities without new fabricated receipts, serialized stock or installation history; actual serial/history stay optional, measured quantity uses the catalog UOM, and no_stock is rejected. Release records actual stock/position plus an unknown-cost reuse_return layer. Existing stuck legacy aggregate shells can finish safely. Both My work and Reports include the new cases. Physical count variance now changes physical stock and exact batch placement together: found stock has unknown cost; shortages reduce same-bin FCFS batches with reserved quantity protected. Count allocation audit preserves the active cost revision.

The existing controls remain: no new workflow section or action button. Transfers offer only same-company destination shops. Changing the task shop or custody case updates the canonical URL, clears unrelated deep links and survives reload. Fresh case evidence is cleared while same-case/actor recovery stays guarded. Quantity removal has no extra quantity field; only measured removal asks its actual quantity/UOM. Batch labels distinguish Transferred stock, Returned part and Count adjustment. Completed aggregate custody shows Returned to stock and its return bin rather than exact-unit Not available. A newly discovered freeform purchase-part dead end was fixed: receipt now creates/binds the catalog identity inside the receipt transaction, preserving saved tracking/UOM and retry/rollback rules, instead of requiring catalog reentry.

Live UI PASS: new QA-FINAL-BRAKE PO91B4F4E8 placed, received1of2 directly to REUSE bin, remaining1cancelled; cost20→22 corrected and reloaded; transfer1 to QA Final Destination retained22. Quantity brake and measured fluid1.125gal were removed without prior history or actual serial, appeared in My work, received, inspected, routed and released into the exact bin; a second receipt opened with blank Evidence. Both released rows appeared in Reports with unknown receipt/invoice/cost. Custody case switching and destination switching survived actual reloads. Selective fluid count1.125→1.5 (+0.375)→1.0 (-0.5), then transfer0.25 completed; after each step independent SQL proved physical, position, cost-layer and cost-placement quantities equal (final source0.75/destination0.25), while untouched brake stock stayed1 at each shop. Found0.375 has an unknown-cost Count adjustment batch. Phone-sized returned-stock check measured333CSSpx with no page overflow.

Authenticated automated browser PASS: full transfer/discrepancy/physical-return journeys at1440/820/390, fixture cleanup0; tracked installed-part removal→receive→route→release at1440/768/390 with actual approval and valid part/labor pricing, no pricing fixture residue. Mounted browser regressions cover destination filtering, clean evidence/recovery, case URL reload, measured quantity1024/390, and truthful batch/Workorder source labels. New DB regressions cover partial receipts, transfers into Workorder consumption, positive/negative/fractional counts, concurrency/replay, reserved stock, tenant denial, legacy shells, unknown cost/currency, Reports, new-part receipt identity and prior hash retry compatibility. Every newly confirmed issue has behavioral regression coverage; final broad gate and independent re-review results are recorded after completion below.

Historical limitation: already inconsistent physical/batch records are flagged or fail closed for evidence-backed administrative reconciliation. No historical receipt allocation is guessed and no old invoice or issued price snapshot is rewritten. Completely unallocated legacy placement remains unresolved rather than receiving invented provenance. Physical-device, supplier OCR provider and hosted staging revalidation were not performed in this local fix turn.

Evidence: /Users/karanpreetsingh/.codex/orchestrator/tasks/workorder-generator-c09a41b3/active/stock-workflow-fixes-20261129/ (baseline, frozen patches, live-count-proof-{positive,negative,transferred}.json, legacy-migration-results.json, screenshots); /tmp/stock-*.log and /tmp/position-count-cost-*.log. Disposable live schema was aligned during development after edits to the unreleased220 migration; clean fresh-database and pre220 legacy migration rehearsals separately verify rollout/replay without business-data rewrites.

Final local release gate PASS: independent npm run verify exit0 (3978passed,157defaultintegration-skipped,0failed; build/structure/backup/performance/syntax and59Units checks passed); independent disposable inventory72/72, pricing14/14 plus legacy pricing rehearsal, and no-.env CI rehearsal72/72 passed. Normal stock UI browser command passed all3 scripts. Independent Sol review of frozen44-file task diff found no substantive remaining correctness, security, concurrency, migration or unnecessary-complexity findings. Current pre220→222 legacy rehearsal ran migrations twice from fresh processes, preserved original item/layer/position rows and flagged only objective mismatches; healthy exact and unallocated-legacy negatives passed. RED replays isolated original report omission, count quantity/cost divergence, missing provider-source labels, return-status wording, initializer reload, takeoff receive guard, missing price/scope fixture evidence and missing CI.env. Final QA database and generated accounts were removed; business4173 listener and all8baseline-dirty files were preserved (journal append-only), baseline untracked hashes/staged patch preserved, and borrowed prior-deployment source archive restored to every original manifest hash. HEAD remains687a798; no commit, push or deployment. Localhost4259 QA session is closed. Hosted/physical-device scope and historical reconciliation limitation remain as stated above.

### 2026-11-29 — Stock staging delivery and secondary bottom panels (in progress)

User authorized committing all current product work, pushing origin/staging, deploying Railway staging and retesting purchases, batch pricing, transfers, counts and removed parts using new QA records while preserving existing inventory. User also requested all secondary pages use the existing Stock bottom-opening panel pattern. Live prechange staging confirmed task detail and Returns & repairs still opened as a680px side modal at1001px viewport. Shared SecondaryDetailPanel owns this layout; its consumers include inventory, customer/unit details and parts custody. Existing forms, focus/dismiss guards and draft ownership must remain unchanged.

Before deployment: fresh87-table inventory/catalog/workorder row digest baseline and full PostgreSQL custom backup captured outside the repo (30,770,087bytes, private permissions); archive parses successfully. origin/staging and local base both687a798. Disposable inventory72/72 and pricing14/14 plus legacy pricing migration rehearsal passed current stock implementation. Hosted rollout and new bottom layout remain unverified until the results below. Existing historical physical/batch mismatches require reconciliation; migrations do not invent receipt history or rewrite quantities.

Evidence: /Users/karanpreetsingh/.codex/orchestrator/tasks/workorder-generator-c09a41b3/active/stock-staging-panels-20261129/; /tmp/stock-staging-*.log. No production actions authorized.

Staging release result: product commit af2558ac60f8acf300084576c6d1f544feb7c075 pushed to origin/staging with exact remote parity; Railway Git deployment8ba09b41-3d22-451e-beac-400c81bec1e3 SUCCESS for that SHA. Health ready200; migrations220–222 match source checksums. Full backup restore into isolated local PostgreSQL16 (one exact PostgreSQL18 session-setting compatibility filter) matched all87 baseline tables, then migration/preservation checks passed and disposable databases were removed. Migration220 correctly flags3 existing objective mismatches(twoquantity,oneposition-only), leaving their inventory unchanged. Independent full verify3978passed/157defaultDBskipped/0failed, Units59, inventory72/72, pricing14/14+legacy rehearsal,4stock UI scripts and independent review all passed. Shared panel regression was RED with side default and GREEN with bottom default, including Close/Escape/focus restoration.

Hosted QA used a fresh company QA Stock Release1129 8986b2, new source/destination shops and fixtures only. Existing purchasing settings were preserved; the fresh company's missing-policy guard blocked placement until its own QA policy was configured. Live purchase PO-51794274 created a new catalog part at receipt: ordered2@$20, received1 directly to QA-BIN, cancelled remaining1. Live cost correction20→22 and selling price40 saved; transfer1 into QA-DEST-BIN completed and destination displayed Transferred stock at22. Source brake selective counts6→7→6 applied(+1/−1), leaving unselected purchased stock unchanged. Independent SQL verified physical item, exact position, batch and batch-placement quantities agree after both counts and after returns.

Three live truck removals completed receive→inspect/route→release into QA-REUSE: quantity brake1, measured fluid1.125gal and serialized tire QA1129-TIRE-01. Quantity/measured removal needed no actual serial or old installation history; measured amount used cataloggal. Both takeoffs appeared in My work and Reports with unknown purchase/cost evidence; the tire retains its explicit serial and serviceable_used/in_stock state. Reports shows3 released records and the completed transfer. Camera capture was unavailable in the test browser; exact-identity manual fallback worked. This is browser/DB proof, not a physical-camera/device test. Returned-part detail uses bottom placement at desktop and actual380CSSpx phone width without horizontal overflow, and its case survives reload. Only measured removal adds the amount field; existing controls remain.

Final hosted preservation check: all preexisting rows across87 inventory/catalog/workorder-related tables unchanged after projecting away only the two new nullable migration columns. Fresh QA inventory is retained for inspection; no existing stock was deleted, reconciled or reset. Historical reconciliation caveat remains. Evidence: same external task folder, final-qa.json, preservation-final.json, ledger-count-{positive,negative}.json, ledger-return-final.json, deployment-status.json and screenshots. Post-QA journal delivery is documentation only; runtime source remains the tested af2558a implementation.

### 2026-11-29 — Plain language in returned-part history

User reported raw labels such as reuse_received on the staging Returns & repairs record. Fresh live inspection confirmed removed/reuse_received/reuse_routed/reuse_released were rendered directly from audit event keys. Display now uses Part removed, Part received, Next step selected and Returned to stock, with clear repair/hold/core/scrap labels and sentence-case, underscore-free fallback for future event names. Existing descriptive labels and saved audit data remain intact; no inventory/API/schema change. This continues the authorized staging release workflow.

Regression: normal npm run test:inventory:stock-ui:browser failed before the fix on the rendered history text assertion (raw event keys), then passed all4 scripts with the fix. node --test frontend/src/features/inventory/inventory-custody-model.test.js passed5 tests, including repair/disposition labels, old event shapes, custom captions, missing values and future-event fallback. Build passed. Existing artifact/inventory changes preserved. Delivery and live follow-up evidence: external orchestrator active/custody-plain-history-20261129; /tmp/custody-plain-history-{red,green,build}.log.

### 2026-11-29 — Purchase-first reports and Ramp/tire planning (read-only product audit)

User requested a full plan for Ramp-backed purchasing, receipt-generated paperwork, expense categories, reports/widgets and tire/high-unit-cost analysis. Fresh staging UI read: Reports has a single-shop filter, operational stock/position/receipt/commitment/transfer/custody sections, no general spending dashboard or reporting date controls. QA Stock Release Shop1129 shows4stockrows and3releasedcustodyrecords; its existing Export loaded report window action downloaded a CSV successfully. CSV currently exports only the loaded window and uses generic Value1/2/3 columns. No stock, purchasing, mileage, Ramp account or business record was changed; no implementation/commit/deployment in this planning turn.

Current-code evidence: InventoryReports.jsx and inventory-reports.service.js own the operational report; invoice-extraction schemas already model evidence/confidence and itemized invoice totals; purchase/receiving, batch costs, serial lifecycle and custody exist. integrations/core offers encrypted credential/job infrastructure. No Ramp implementation found under src/frontend/shared. asset-mileage.repo.js and Samsara mapper already store sourced/timestamped readings; current serialized usage/removal schemas do not capture tire position or install/removal mileage segments. Supplier/Odoo purchase history is not proof of installation. Provider documentation reviewed: Ramp Transactions/Receipts support read scopes and optional OCR line items; OAuth supports internal and authorization-code integrations; webhook delivery can drive updates. Live Ramp authorization, actual customer API entitlements/receipt completeness, tire-linked Samsara coverage and trailer mileage are untested.

Requested design, NOT implemented: purchase-first Overview/Purchases/Tires/Stock reports, line-level spending categories separate from Keep in stock and sales-tax categories; Ramp read-only import before any writeback; match existing POs and purchase records before preparing an already-purchased draft, never resend a receipt-derived order or imply prior approval; inventory posting requires actual receipt and exact identity/position. Record all spending, including food, without making non-stock expenses into inventory. Tire reporting needs per-physical-tire installation segments with actual event dates, sourced odometers and unknown-history handling; reuse existing mileage and lifecycle owners. Preserve all existing inventory and issued price snapshots. Full proposed phases, metric definitions, report priorities and edge cases are in the user-facing plan; this entry records evidence and the requested direction only.

### 2026-11-29 — Two-section reporting plan: Reports and Ask

User clarified that the product should offer basic report views plus a chatbot-style workspace capable of building different reports, including a full G2025 report and cross-location purchase-price analysis. This supersedes the earlier report-navigation proposal; Ramp/spending categories, inventory-safe receiving and tire evidence requirements remain proposed foundations. No implementation, provider connection, business-data mutation, commit or deployment authorized in this plan turn. Preserve the previous uncommitted journal entry.

Fresh staging read: current Reports still exposes operational tables and loaded-window export, with no Ask interface. Truck search resolves G2025 to one2020 Freightliner Cascadia in the visible scope. Its existing detail has identity, repair-state and maintenance sections, while Installed parts displays “Tracked parts are unavailable until this unit has a company and receiving location.” This is a context/linkage gap, not evidence that the truck has no parts. No financial/tire completeness for G2025 was asserted. Current canonical readers include unit-service-history.service.js/service-history.repo.js, asset-mileage.repo.js, inventory purchase/receipt/cost repositories and inventory-reports.service.js; UnitServiceHistory UI actually lives in features/workorder-modules/unit, not the older memory path under features/units. Existing parts-helper AI is a separate domain, not an analytics report engine.

Requested design, NOT implemented: one shared validated reporting engine powers fixed basic views and Ask-generated report specifications; server computes amounts and enforces company/location/field permissions before model access. Ask outputs structured reports/charts/tables with source records, scope, date, freshness and missing-data coverage; follow-ups can refine and save/pin the report definition. Truck identity must resolve stable company-scoped asset/VIN/provider linkage. Price comparison must distinguish supplier purchase branch from destination shop, original price paid from revised inventory cost, exact product/condition/UOM/pack/currency/date, and historical potential savings from confirmed current landed cost. Analytics is read-only; suggestions do not place orders, move stock or change categories. Unknown context/mileage/receipt evidence must remain visible. Implementation phases should deliver both interfaces early around the same metrics, then extend Ramp completeness, tire installation evidence and broader comparisons; no separate arithmetic or duplicated dashboards for AI.

### 2026-11-29 — Complete Reports/Ask/Ramp build plan and Output screens

User requested the full build plan, a section named Output in easy language, and admin Ramp setup. Written proposal: docs/REPORTS_AND_RAMP_BUILD_PLAN.md. It covers shared metrics/permissions, source identities, import/matching/categories, delivery evidence, tire installation periods, mobile/export behavior, phased gates, behavioral regression coverage and rollback. Example screens describe future behavior, not implemented functionality.

Fresh read-only staging Settings check: Integrations already presents Samsara Connected, Odoo.sh Configured with 0 mapped and 247 to review, plus Machine clients. Ramp is absent. Tax, service presets, business setup, storage, purchase approval and commercial profiles already have settings destinations. Current registry/routes/core confirm an existing admin integration pattern and encrypted credentials/durable jobs to reuse. No settings, connection or business records changed. Reports/G2025 observations above remain dated evidence from this planning sequence, not new comprehensive coverage tests.

Requested future setup: Ramp card in Settings → Integrations; company-bound authorization, explicit entity mapping and history import; server-side credentials, scoped encrypted tokens and webhook/reconciliation jobs. Official Ramp authorization, receipts and webhook documentation checked for grants, optional OCR, expiring links, signed duplicate/out-of-order events and reconciliation requirements. Actual customer grants/plan/entity/receipt coverage remain pilot gates. Only confirmed physical receiving may change stock; card spending and retrospective purchase paperwork must not duplicate existing purchases or imply prior approval. Existing journal content and source/inventory changes preserved. This turn changes documentation only; no implementation, Ramp account connection, commit, push or deployment.

### 2026-11-29 — Graph/widget plan stress test and build sequencing

PLAN only. Updated docs/REPORTS_AND_RAMP_BUILD_PLAN.md with four default summary widgets, report-specific bars/trends/tables, tire mileage/cost coverage, Ask display selection, chart accessibility and a bounded overview. Added stress cases and regression acceptance for request races, filter persistence, refunds/negative amounts, incomplete comparison periods, mixed currencies/UOM, top-N totals, unknown delivery/age/cost, duplicate purchase/payment/receipt representations, permissions and export parity. Specified reuse of existing operational tables/paging, canonical route-state, bottom panels, integration encryption/jobs and purchase/history/lifecycle readers. Focused package/component inspection found no dedicated chart dependency/shared chart renderer; evaluate one narrow approach at build time rather than claiming existing charts or building a generic dashboard framework.

Fresh staging read: Reports initially showed AZ yard with no stock. Changing to existing QA Stock Release Shop 1129 displayed four stock rows, a completed transfer and three released custody cases. Reload reverted to AZ yard; current InventoryReports useState initializes from locations[0] and does not persist report location in route state. This is a confirmed limitation to cover with a behavioral failing/passing regression when implementation is authorized. No runtime fix or stock/settings mutation occurred. Existing observations about unknown position and purchase evidence remain visible, not reconciled or guessed.

Decision proposed: do not wait for every unrelated app feature, but require a current source-workflow/permission preservation gate before a small read-only Reports/Ask slice. Gate Ramp spending and tire performance separately on actual provider reconciliation and installation/mileage evidence. Prior hosted workflow results remain dated; this turn does not certify the full app. Documentation checks passed; no app test suite was run for this documentation-only revision, no implementation/provider connection/commit/push/deployment. Existing dirty source and inventory data preserved.

### 2026-11-29 — Source verification and first Reports implementation (in progress)

User authorized verifying the source workflows and starting implementation, with each selected feature completed fully. No commit, push or deployment authorized. Initial slice is received PO purchase evidence, trends, expensive unit costs, exact-part price history, bounded Ask and complete exports; existing Stock reports remain. Ramp connection and complete tire/truck lifetime metrics retain separate source-specific gates and are not represented as available.

Current prerequisite checks: disposable inventory workflows72/72; service Estimate integration16/16 with both customer approval classifications; preset browser and4mounted Stock UI scripts passed; dedicated pricing14/14 and legacy migration rehearsal passed. Initial full verify found one stale custody source assertion after the prior plain-language change; updated its formatter assertion and verified17focused tests plus rendered custody history. Real OpenTaxRate browser initially failed because its old fixture omitted saved item tax categories and the Settings standard-repair confirmation, then expected removed per-job tax fields. Updated the fixture to follow actual Settings and saved-category behavior, replacing old field assertions with exact per-line category/context/setup-version evidence. Final real-provider run passed both approval paths, immutable Estimate/Invoice totals and tax evidence, PDF byte downloads and390px portal/Invoice geometry. No customer tax or inventory records were changed in the business database.

Data contract review: delivery actual quantity includes held/rejected goods. Reporting value is usable quantity times saved receipt unit cost, not payment/spending; held/rejected/shortage/unknown remain visible and excluded. Exact amounts split by currency and quantity coverage by UOM. Generic transfers/counts/takeoffs are excluded from purchase evidence. New readers use repeatable read-only transactions and company-role/assigned-shop authorization. Root captured75local business-table digests before work; app4173 listener preserved during isolated QA. Existing unrelated artifacts and the earlier plan/journal changes are preserved.

New behavioral location regression reproduced the scoped link/reload bug against baseline (First shop instead of requested Second shop); frontend fix now passes targeted checks. Integration work is ongoing: shared report/Ask renderer, real evidence links, full CSV/PDF with stale-content protection, provider failure behavior and real browser/API tests. A direct synthetic live Ask request was rejected by OpenAI with401 invalid_api_key. User was asked asynchronously to replace the local key; deterministic provider tests do not count as live external AI proof. Never expose credentials or describe live Ask as verified until the external check succeeds.

Evidence: external orchestrator active/reports-phase1-20261129 baseline, preservation digests and task state; /tmp/reports-baseline-verify.log; /tmp/reports-location-red.log; /tmp/reports-real-tax-canonical-20261129.log; real-provider artifact directory real-opentaxrate-workflow-EVS0a8; /tmp/reports-trend-export-red.log; /tmp/reports-provider-status-red.log; /tmp/reports-export-green.log. Final verification/review and completion status follow below; this entry does not certify unbuilt or unfinished behavior.

### 2026-11-29 — Reports first-slice implementation and review corrections

Implemented existing-data Reports views for received PO purchase lines, trends, expensive recorded unit prices and exact-part price history, with a shared Ask result renderer, four supported summary cards, source notices, receipt/PO evidence links, persisted filters, pagination and full CSV/PDF exports. Existing operational Stock reports remain. Values cover usable PO receipts with saved receipt costs, split by currency; they do not represent all spending, payments or current supplier offers. No Ramp connection, tire lifetime analysis, new inventory writer, schema migration or hosted deployment was added.

Independent review identified four meaningful issues, all given regression coverage: invalid monthly/incomplete weekly drill-downs; UTC receipt displays contradicting local report dates; repeated named Ask entities silently overwriting one another; and retained currency/minimum filters becoming hidden. Backend now clarifies unsupported distinct multi-entity requests and formats local timestamps with explicit offsets while retaining UTC audit fields. Chart drill-downs use calendar boundaries clamped to the original period. Currency stays visible/clearable across views, and minimum-price filtering applies only to Expensive items. UI/PDF use report-local dates; CSV includes both labeled local and UTC timestamps. Targeted backend/API/export44 tests and mounted root behavior8 tests passed after RED reproductions. Final frozen independent rerun/review remains recorded in external task state.

Preservation check: all75 baseline business-table digests matched and all197 pre-existing untracked files retained their hashes; earlier journal prefix and full build plan remained intact. Direct external Ask remains BLOCKED by OpenAI401 invalid_api_key until the local environment credential is corrected. Controlled-provider integration tests prove request/result/error behavior, not live external AI availability. No commit, push or deployment in this task.

Final affected rereview confirmed an additional Ask-chart navigation defect: chart clicks cleared the answer while remaining on Ask, so no contributing-receipts request ran. Added a mounted regression that failed at the missing receipt result, then changed chart navigation to open the existing Reports/Purchases view with the selected period/currency. Evidence: /tmp/reports-ask-drill-red.log and /tmp/reports-last-mounted.log. Full pre-correction verify passed4194unit cases (4037passed,157default skips); final affected checks and fresh real browser rerun are tracked in external task state. No new section or duplicate report runner added.

Final independent source verification passed4195unit cases (4038passed,157default skips), additional59checks and fresh full Reports API/browser/PDF regression; affected independent review passed with no substantive findings. Local4173 restarted with the current backend; readiness200 and unauthenticated Reports401 verified. Fresh PDF8pages: first/last rendered, local dates and all104matching records inspected. Mobile screenshot exposed unnecessarily stacked filters; added a failing rendered-height regression and retained the existing two-column controls/cards on phones instead of overriding them to one column. Final focused/browser checks for that CSS-only correction are recorded externally.

Preservation reconciliation: after restart,74full-table hashes matched. The stock-movement digest differed only because a concurrent inventory schema extension added nullable takeoff_item_id (all1531values NULL); hashing the exact original projection excluding that new column reproduces the baseline digest. Every pre-existing stock-movement value remains unchanged, and the concurrent extension was preserved. Reports itself added no schema or business-data writes. Real external Ask still requires a valid local provider key. No commit/push/deployment.

### 2026-11-29 — Reports hierarchy and minimal Apple-inspired presentation

User rejected the first desktop design as unintentional and too busy. Fresh disposable localhost Reports flow passed before redesign (reports-workflow-SVX2TB); actual desktop showed five equal-weight form controls, four bordered metrics, repeated source notices and a clipped single-point plot. Canonical owners inspected: ReportsWorkspace/CSS, OperationalDataTable, OperationsFilterPopover and outer InventoryWorkspace. Existing financial/report/source/permission contracts remain authoritative.

Implemented compact Reports/Ask toolbar with report view, existing filter popover and accessible Export menu; active shop/date/currency/part/supplier scope remains visible and clearable. One primary received-value figure and three unboxed supporting numbers replace equal cards. Desktop charts share a row; smaller screens stack them with readable axes. Single-period data uses a compact truthful summary. Full source/coverage evidence remains in About this report; summary still explicitly limits the value to usable PO receipts and excludes delivery/tax. Held/rejected quantities remain visible under their quantity instead of repeating zero-state text in a separate column. Decimal strings keep every recorded decimal digit while adding thousands separators. Reports/Ask use one result renderer; pagination, exact-value keyboard drill-down and exports retained. Shared filter gains optional accessible-label/popover-class props; other consumers retain defaults. No backend, schema, financial calculation or business inventory mutation in this redesign.

Regression evidence: pre-change toolbar/single-period tests failed (/tmp/reports-design-red.log); arrow-tab regression failed before keyboard fix (/tmp/reports-tabs-red.log); readable chart-label geometry failed before responsive correction (/tmp/reports-chart-label-red.log). Focused rendered/unit suite19/19 passed after changes (/tmp/reports-design-freeze-ui.log), including request races, source timezone, unknown prices, held/rejected evidence, persisted/refined Ask scopes, provider/export failure, exact decimals, empty results, filter focus return and keyboard tabs. Real route/browser flow passed with independent currencies, full104row CSV/PDF and stale409; new UI CSV download succeeded, desktop/tablet/mobile/filter/Ask captures obtained. Existing source warnings remain accessible, not discarded to improve a screenshot. Contrast checker for secondary text on white6.04:1; report controls target44px. Final frozen verification/review and evidence live in external reports-design-20261129 task state. Local AI key401 remains an existing external limitation, not a design fix. No commit/push/deploy.

Confirmed design direction: user requested Apple-inspired clarity and ease as the default for future design work: clear hierarchy, fewer visible choices, consistent typography/spacing, progressive disclosure and rendered validation. This is a design requirement, not an Apple endorsement or a claim that unrelated pages have been redesigned.

Independent full verification passed4045tests with157default skips and fresh real Reports browser/download/export/mobile checks. Review found one tab accessibility relationship pointing at an unmounted inactive panel. Regression reproduced the missing target (/tmp/reports-tab-panel-red.log); the active tab alone now advertises the existing shared panel relationship, retaining one renderer instead of duplicate hidden report trees. Final affected UI/build/browser and rereview evidence is recorded in external task state. No inventory, backend, schema, commit, push or deployment changes.

### 2026-11-29 — Reports staging delivery and live part-filter correction

User authorized committing/pushing all pending product source/tests/docs to staging, deployment and live desktop/mobile Reports checks while preserving inventory. Packaged40 reviewed files, excluded198local orchestration/generated artifacts without deleting them, removed four extra EOF blank lines caught by staged diff-check, and rechecked44backend/API/export tests. Commit fe74498babec584dcad1180fa080b911bf102bc1 pushed normally to origin/staging with remote SHA parity; Railway junior/staging deployment e018ef76-4df0-4262-a95c-c0790cebad47 succeeded for that SHA and readiness200. GitHub Role UI regression succeeded. Captured75staging business-table read-only digests before deployment; final comparison is external task evidence.

Live authenticated QA-only report: existing QA Stock Release Shop1129 / QA1129-DELIVERY-1,1usable QA1129-NEW atUSD20.00. Desktop currency filter, period chart drill-down, supplier chart filter and reload persistence worked. UI CSV/PDF downloads completed; CSV1372bytes contained exact QA part/value, labeled local/UTC dates and1record; PDF39978bytes, valid1page A4landscape. Staging OPENAI_API_KEY exists, but two fresh direct synthetic provider calls returnedHTTP401 invalid_api_key; deployed Ask also showed its sanitized provider-authentication error. No key/configuration values changed or disclosed. Browser-responsive capability silently kept desktop dimensions; used the separate user-signed-in Chrome for Testing responsive toolbar instead, confirmed390×844, CADfilter0rows and clear-filter restoration toUSD20.00. Native mobile CSV export reached the OS save dialog; final deployed correction/mobile checks remain recorded externally.

Live testing found selection used part.catalogPartId even though the shared catalog picker normalizes selection identity to part.id, so the label changed without an actual exact-part filter. Added a mounted real-shaped catalog search/selection regression that failed before the fix, then verified selected ID, price-history scope and reload. Stronger real DB/browser regression also exposed legacy PO rows with a null catalog binding despite a posted receipt catalog ID. Reporting now uses the same exact coalesce(receipt_line.catalog_part_id,purchase_line.catalog_part_id) for projection, catalog join and filtering, prioritizing the actual saved receipt identity; no fuzzy product-name matching, historical rewrite or inventory writer. Disposable fixture explicitly exercises a null PO binding, asserts one exact history row/price point, then selects the actual catalog item through the real UI and verifies the recorded part and reload. Corrected the test locator to inspect the Part cell's first visible line because its description shares the cell; retained exact API ID/part assertions. RED evidence: /tmp/reports-catalog-filter-red.log and /tmp/reports-part-identity-historical-red.log. GREEN21focused,44backend/API/export, full real Reports browser regression (/tmp/reports-part-final-browser.log), including the real selection and legacy identity case. No business stock was posted, removed or edited. Follow-up commit/redeployment and final live results tracked in external reports-staging-delivery-20261129 task state.

### 2026-11-30 — Stock Reports hierarchy and scope audit

User requested work on the Stock view after reviewing the newly delivered Reports page. Fresh authenticated staging inspection at QA Stock Release Shop1129 confirmed the Stock view embeds the older InventoryReports layout: duplicate shop selector under the shared Reports filter, prominent stacked Refresh/export controls on mobile, part numbers running into descriptions, reconciliation initially expanded, unrelated operational sections and zero custody statuses stacked into one long page. Expanded receipt evidence retained the QA1129-DELIVERY-1 / USD20.00 / PO-51794274 links. Desktop and narrow layout inspected; all actions were read-only disclosure/filter/screenshot checks, with no stock or financial record edits.

Requested implementation scope: one canonical shop filter when embedded, readable stock summary/identity, supporting evidence behind consistent disclosures, preserved checkpoint pagination, canonical record links, unknown evidence and honest loaded-window CSV limitation. Existing standalone InventoryReports must retain its shop selector. No backend, schema, inventory calculations or valuation policy changes; no new commit/push/deployment authorized in this turn. An initial real-browser run reached Stock but stopped at an incorrect reconciliation table-role locator (/tmp/stock-reports-browser-red.log); that run is not counted as regression proof. Mounted behavioral RED/GREEN evidence and final real-browser results will be recorded after verification.

During integration, the shared Filters button could retain its active indicator from purchase-only currency/supplier/part settings after switching to Stock, even though those settings do not apply to Stock. Mounted interaction regression reproduced the incorrect active state (/tmp/stock-filter-indicator-red.log); the Stock view now omits that irrelevant indicator, preserves purchase settings for returning to those views, and keeps its single shop control and shop-link reload persistence (/tmp/stock-filter-indicator-green.log).

Implemented the Stock presentation locally: the embedded view uses the shared shop filter; standalone reports retain their shop control. One stock heading and action row replaces repeated headings/summary cards. Descriptions render below part numbers, table headers match the Reports hierarchy, and existing supporting evidence lives behind keyboard-accessible disclosures with clear chevrons. Reconciliation mounts its virtual collection only while open, retaining the loaded queue for bounded CSV export. Unknown evidence, existing monetary/quantity data, canonical links and custody details remain unchanged. The source explanation and cost-completeness limitation remain in About this stock report; no invented valuation or mixed-unit sum was added.

Behavioral baseline replay loaded the original HEAD component through an isolated esbuild override without rewriting the worktree. All three separate tests failed on the specific defects: duplicate embedded selector, initially-open reconciliation, and inline part descriptions (/tmp/stock-layout-baseline-red.log). The final focused rendered/contract suite passes30/30 (/tmp/stock-reports-focused-green.log), including standalone selector preservation and shared Stock shop reload/filter behavior. Full API/browser, desktop/mobile screenshots, source/stock read-only digest and independent final checks are tracked in external stock-reports-design-20261130 task evidence. No commit/push/deployment in this scope.

Final narrow rendered inspection caught legacy global phone button styles forcing Refresh and export into separate full-width rows. The mounted harness now imports the actual legacy button CSS; the new mobile geometry assertion failed before the scoped grid correction (/tmp/stock-mobile-actions-red.log), then the final focused suite passed31/31 (/tmp/stock-reports-focused-final.log). The full application browser script also asserts their shared row at390px and validates stock CSV content, keyboard-open reconciliation, refresh, and inventory fingerprints after report interactions. The reconciliation queue deliberately keeps its original fetch/export behavior; only its hidden virtual table mount is deferred, so the loaded-window CSV contract remains unchanged.

Independent review then confirmed two bounded copy defects: the held/repair/in-transit definition had been dropped rather than moved, and an unnecessary order-count suffix rendered “1 orders.” Separate rendered regressions failed on both (/tmp/stock-report-copy-red.log). About now preserves the original stock definition and the commitment disclosure keeps its simple label. Final affected tests/build and re-review are recorded externally. Full verification before this copy-only correction passed4052 unit tests with157 skips,59 targeted unit checks, build, and the existing stock UI browser suite; no source-data or financial behavior changed.

### 2026-11-30 — Usage graph feasibility and proposed Stock report additions

User asked whether Stock can show most-used parts and what other graphs would help. Mode PLAN/ANSWER; no feature implementation or delivery authorized by this discovery turn. Fresh staging read at QA Stock Release Shop1129 still shows the deployed legacy Stock view with4stock rows and zero Used(30days) for those QA rows; the prior local redesign remains uncommitted/undeployed. No business data or controls changed.

Current canonical inventory-reports.service.js stock readers aggregate negative issue movements over a hard-coded30day window and paginate stock records. They do not provide a global top-parts report, configurable usage period, or returned/reversed net usage metric. Aggregate workorder usage owners already distinguish consumed/reversed/adjusted activity and hold usage cost allocations. Their completeness across serialized/aggregate/legacy records is not established by this audit. A reliable ranking must aggregate server-side across the authorized scope before top-N/page limits, preserve exact catalog identities and units, and exclude drafts/reservations/transfers/count changes with explicit reversal/return semantics. Suggested default ranking by distinct jobs with actual part use avoids comparing gallons numerically with individual parts; quantity views must separate compatible units. Clicking a bar should show contributing workorders and usage evidence.

Proposed minimal presentation, NOT implemented: two charts above existing Stock table (Most used parts by jobs, plus usage over time), one shared shop/date scope, and optional further views for highest recorded usage cost, slow-moving expensive stock, available/reserved/held status by selected part, configured-minimum stock attention, and tire outcomes only where installation/mileage evidence exists. Cost reports must show missing cost coverage and currency boundaries, not substitute sales price or invent stock valuation. Staging QA zero-usage sample cannot establish a meaningful real ranking; implementation needs disposable positive-use, returned/reversed, mixed-unit, mixed-brand and pagination fixtures with regression tests.

### 2026-11-30 — Stock usage charts implementation baseline

User authorized adding Most used parts and Usage over time, with Highest parts cost as another view; minimal desktop/mobile, preserve inventory, no commit or push. Previous local Stock presentation changes are baseline overlap and must remain intact. Fresh full Reports API/browser baseline passed (/tmp/stock-usage-baseline-browser.log); authenticated CUA check on its disposable local app confirmed the existing Stock table, single Shop filter, and no Most used parts graph. Temporary baseline app stopped and cleaned up; no business inventory was used for fixture writes.

Canonical discovery: aggregate use is finalized consumed usage with effective adjusted quantity; serialized actual installation uses its durable installed event and retains genuine later removal history. Reservations, draft estimates, transfers/count changes and unused/reversed use are not usage. Purchase/usage inventory costs are distinct from selling-price snapshots. Implementation is scoped to read-only reporting over those owners, full-scope rankings before top-N and explicit date/timezone/currency/unknown-cost coverage. Narrow backend and frontend owners work separately; root owns disposable browser/API fixtures, integration, live checks and journal. Status remains in progress, not yet implemented/verified.

Implemented locally: existing Stock view now shows Most used parts (distinct recorded-use jobs) and zero-filled Usage over time; Highest parts cost is another existing report-selector option, with a visible cost currency. One shared Shop/From/To scope is reused. Current stock quantities remain current; Stock issues uses the selected period and remains explicitly separate from the finalized-use job charts. Existing loaded-window stock CSV is preserved and explained separately from graph analytics. A shared ReportChart/formatter replaces duplicated chart code. Bars and date points open paginated usage evidence with canonical workorder links, quantity/unit, readable selected-timezone dates, human source labels and recorded cost in the cost view. Old no-date Stock callers retain rolling30day behavior.

Read aggregation uses canonical aggregate consumed/effective usage and durable serialized installation events, retaining later real removals. A source audit found tracked pending installations consumed by removal before final approval; these count only with durable pending installation evidence, the exact same-usage reuse-pending issue and matching reuse-case status. Legacy track-at-removal without earlier installation proof is excluded and visibly counted. Rankings aggregate all authorized records before top10, not the first100Stock rows. Cost queries use inventory allocations/receipt costs/latest recorded correction, never sales snapshots; null/underallocated/wrong-unit costs remain incomplete and other currencies remain separate. No migrations or inventory writers changed.

Regression evidence: backend new-section/module baseline failed before implementation; source audit counterexamples were added to the disposable fixture. Initial real integration exposed missing fixture tracking_mode (test fixture repaired, no business records involved). Protected route/browser then passed canonical counts34usages/34jobs, top27jobs beyond firstStockpage, USD1000.0000000 highest recorded cost, evidence25+2 pages, removed/pending/returned/reversed histories, missing and mixed-currency costs, role/company/shop negatives and read-only inventory fingerprints. It exposed a real PostgreSQL DATE serialization defect (human Date string rather than ISO) and clipped weekly bucket keys that selected two weeks instead of the first partial week. Both reproduced with real disposable PostgreSQL before fixes; dates now come from SQL as YYYY-MM-DD text and weekly keys retain true calendar starts for existing parent-range clipping. Permanent API/browser assertions cover both; bounded direct database checks and backend10focused tests passed.

Mounted analytics checks cover loading/empty/outage, cost evidence, exact-value job labels, pagination/Close, preceding-local-day dates, weekly clipping and late evidence selection. Readability/coverage regressions separately failed on long graph descriptions, extra fractional zeroes, omitted legacy-history coverage and omitted evidence timezone (/tmp/stock-usage-labels-red.log). Graph labels now use part number/manufacturer, descriptions stay in evidence; cost labels trim only redundant trailing zeroes while preserving all nonzero precision and server monetary strings; excluded unverified removals and evidence timezone are visible. Final mounted analytics9/9 pass (/tmp/stock-usage-ui-final.log); broader focused58passed before these final presentation corrections. Final frozen checks, fresh API/browser desktop/mobile and live CUA evidence are in external stock-usage-charts-20261130 task state. Status still verifying; no commit/push/deploy or business-data writes.

First frozen verification passed4069 unit tests (157 skipped),59 targeted unit checks, build and stock UI preservation browser suite. Independent review then found one-sided Stock dates snapping back, Ask-tab Stock selection not opening Reports, an old mobile period label and legacy coverage falsely labeling a proven older installation as missing. Live cost-view inspection also exposed an unknown-only/wrong-unit cost rendered as USD0.00. These were fixed in bounded owner tasks with behavioral/database failing baselines and new permanent regressions. Stock dates now default each bound independently and survive actual calendar edits/reload; selecting either Stock view from Ask opens Reports; column and mobile cell labels agree while standalone no-date behavior remains unchanged. Unknown-only cost groups are excluded from monetary ranking without turning them into zero; genuinely known zero cost remains eligible. Missing-history coverage now checks for installation/pending-removal proof across the usage's full history, including installations outside the selected period. A fixture installation in October removed in November demonstrates that distinction.

Updated real PostgreSQL fixture has35 usage records/jobs, top27jobs, known32/unknown3/partial1/other-currency1 and one genuinely unverified legacy removal, plus a known-zero-cost part. These are fixtures, not business totals. Final affected frontend/backend/route suite65/65 passed (/tmp/stock-usage-post-review-focused.log). Fresh protected full API/browser, independent re-review and final runtime checks are tracked externally. No feature/source inventory mutation, schema migration, commit, push or deployment was performed.


### 2026-11-30 — Stock usage graphs final verification
- Implemented Most used parts and Usage over time, with Highest parts cost as an alternate report view. Most-used means distinct actual-use jobs; evidence drilldown shows quantities and units. Missing inventory costs remain unknown, legitimate recorded zero remains zero, and currencies stay separate.
- Local disposable full API/browser regression PASS after review fixes, with desktop 1440 and mobile 390 coverage, scoped authorization, chart drilldowns/pagination, dates/currency/reload, existing CSV/PDF downloads, and unchanged inventory fingerprints. Final CUA desktop/mobile check confirmed rendered graphs and cost evidence; screenshots /tmp/stock-usage-desktop.jpg and /tmp/stock-usage-mobile.jpg. Mobile was browser viewport testing, not physical-device proof.
- npm run verify PASS: 4,072 unit tests passed, 157 skipped, zero failed; backup/restore 5, performance tooling 13, units 59, build passed. Final test-only clock stabilization subsequently passed all 22 Reports workspace behavioral tests and independent re-review; production hashes unchanged.
- Refreshed only the identified stale Workorder localhost:4173 server after build; live/ready/home 200, protected analytics 401 unauthenticated. All 75 local inventory/business table fingerprints unchanged across restart. Full signed-in feature proof used the isolated QA app, not the regular 4173 account.
- Existing dirty Stock redesign and excluded artifacts preserved. No commit, push, migration, staging deployment, or existing inventory mutation.


### 2026-11-30 — Stock graphs staging delivery and live verification
- User authorized commit/push/deploy. Report implementation and prior Stock redesign committed as 0b723c01a7897f3d4961bd37b365b11f6b2250b2 and fast-forwarded to origin/staging. Railway deployment 9f200693-1993-47af-8607-fc4f969b57bb SUCCESS for that exact SHA; served JS/CSS matched the verified local build, live/ready 200. Independent delivery review confirmed all17 finalized file hashes and no migrations/dependency changes.
- Signed-in staging desktop1920px and mobile391px browser checks passed for Most used parts, Usage over time, and Highest parts cost. Existing QA Fix Retest Shop1128 records showed QA1128-BRAKE in2jobs, Nov28 LA daily bucket2jobs, and USD40 recorded cost; evidence showed WO-000001/000002 each2ea andUSD20. No fixture or inventory writes were used.
- Desktop/mobile bar and daily-value drilldowns passed; date/calendar edits, reload persistence, cost currency USD/CAD empty-state separation, and QA shop isolation passed. No report alerts or horizontal document overflow at391px. Mobile is responsive browser proof, not a physical-device test. Screenshots /tmp/stock-graphs-staging-cost-desktop.jpg and /tmp/stock-graphs-staging-cost-mobile.jpg.
- Before/after read-only fingerprints of all75 staging inventory/business tables matched exactly. Existing196 excluded local artifacts unchanged. Product/source index clean after feature commit. Final hosted CI/deployment status is tracked in external stock-graphs-staging-20261130 task evidence; this journal-only follow-up does not change tested runtime code.


### 2026-11-30 — Chino report diagnosis and Odoo history decision input
- Read-only DIAGNOSE/PLAN, no implementation/import/deployment authorized by this turn. Fresh staging Chino Stock for Jan1-Nov30 shows100 of1,115stockrecords, empty most-used/cost rankings and zero trend, no alerts. Chino native purchase orders/deliveries are0all-time;1aggregateusage remains installed_pending_approval and0serializedusages. All1,148Chino stock movements are adjustments; all1,148receipt lines have unknown cost. These opening stock rows cannot establish historical purchases or actual-use cost.
- Separate confirmed bug: fresh Chino Overview for Nov1-30 returns “Check the report filters and try again.” Chino belongs to legacy company00000000-0000-0000-0000-000000000001, which reports.schemas.js z.string().uuid() rejects. Exact reportDefinitionSchema reproduction fails only companyId Invalid UUID; same definition with standardUUID passes. Stock route derives company internally and succeeds. Diagnosis only; no product fix applied.
- Stored company history:11,148Odoo serviceorders,27,541Odoo lines,24,714lines matched to catalog;9,493orders linked to vehicles. Source order dates2024-11-23through2026-08-04; service sync last succeeded2026-09-07. Odoo purchase snapshot tables0; purchase sync attempted2026-09-22andfailedODOO_PURCHASE_HISTORY_UNAVAILABLE, no recorded success. These are database observations, not a fresh remote Odoo connection verification.
- Current historical-service snapshot has no shop column and retains no warehouse/location in raw_metadata; no Odoo internal-location mapping for Chino found. Reports read native posted deliveries and actual-use records, not Odoo service/purchase snapshots. Need historical source coverage, shop mapping and cost evidence before combining reports. Recommended staged import of historical records with original provider IDs/dates and source labels, plus separately reconciled opening stock at cutover; historical import must not replay inventory movements or create active workorders/invoices. User has not chosen or authorized migration. Existing inventory unchanged; all diagnostic queries used READ ONLY transactions. Evidence /tmp/chino-report-audit.json,/tmp/chino-history-detail.json,/tmp/chino-overview-report-error.jpg.


### 2026-11-30 — Proposed canonical Odoo migration rehearsal
- User proposes copying Odoo business data into normal domain owners/pages rather than a separate Legacy area, to test realistic operation; asks assessment only. No import/build/deploy authorized. Fresh staging Chino November Stock still shows100of1,115stockrecords and no actual-use chart values.
- Recommended decision: isolated test company/database, inventory-preserving source snapshot and dry-run mappings, then dependency-ordered import into existing catalog/customer/unit, purchase/receipt, inventory, workorder/actual-use and unit-history owners. Preserve provider IDs/source timestamps/statuses/original financial snapshots internally; users use ordinary app pages. Service-order lines alone do not prove purchases, installed quantities, batch costs, serial identities or shop attribution. Import those from corresponding Odoo evidence, mark unresolved facts unknown, and require counts/totals/location/unit reconciliation before reporting them as proven.
- Inventory cutover must choose complete reconciled stock-ledger replay OR verified opening balances with pre-cutover history that does not move live stock; never combine both effects. Completed imported jobs must not reserve/issue again, resend invoices, create new tax totals or write back to Odoo. Import should be repeat-safe and support rollback within isolated test scope. Historical reads plus new native estimate/workorder/invoice and purchase/receipt/use/return workflow tests are both needed. This is a proposed plan, not implemented or a completed Odoo migration rehearsal.


### 2026-11-30 — Odoo snapshot audit and conditional import plan

- Scope: actual-source audit and full plan for a test company; no import. The configured Odoo RPC endpoint refused the connection, and local configuration points to the same host. The user deferred a working URL/build until tomorrow; no further remote attempts followed. Current purchases, invoices, original files and stock remain unaudited live, not zero. Stored service history last synced September 7; the purchase-history attempt failed September 22.
- The fresh read-only snapshot audit found 11,148 Odoo orders: 9,493 linked to vehicles and 1,655 unlinked. The 27,541 lines reconcile as 24,714 catalog-linked goods/services, 638 unresolved product lines across 38 source products, and 2,189 text lines. Seventeen unresolved products have unique normalized-code candidates; 21 have none. No mappings were saved.
- The 6,032 provider product mappings target 5,952 catalog entries. Seventy-seven many-to-one groups contain 157 source IDs and affect 1,136 goods-history lines. All 6,632 catalog manufacturer fields are blank and barcodes are absent. Stored service history lacks source prices, delivered quantities, shop attribution and invoice links; these links alone cannot prove consumption or cost.
- Mapping distinction: all 247 internal Odoo locations are unmatched, but outbound warehouse 28 / CHI / stock location 471 already maps to Chino shop. The other 12 stored warehouses are unmapped. Vehicle mappings total 1,593: 1,099 mapped, 25 suggested and 469 unmatched. Odoo balance and purchase snapshots are empty. A fresh signed-in Chino Stock check showed 1,115 records and no actual use; its temporary browser tab was closed.
- The full conditional plan is docs/specs/ODOO_IMPORT_AUDIT_AND_REHEARSAL_PLAN.md. Exact-match, product-review, collision, unlinked-order and warehouse CSVs are private local artifacts in the external odoo-import-audit-20261130 task directory. A new isolated QA company is proposed, not created or populated. The plan reuses normal owners/screens and covers original documents, reviewed identity, coherent inventory reconstruction, history deduplication, original financial snapshots, retry/rollback and native workflow tests.
- Preservation: 74 of 75 baseline table fingerprints were unchanged, including every inventory, purchasing, financial and service-history table. Assets alone changed from 1,802 to 1,804 rows; current Samsara rows show recent provider sync while manual rows show no updates during the window. Audit SQL was read-only and no asset writes or rollback were performed. Concurrent provider synchronization is indicated; hashes alone cannot prove every changed asset field.
- Snapshot arithmetic and CSV identity checks passed. No product code, import, company creation, migration, commit, push or deployment occurred. The actual-source audit remains partial pending access.


### 2026-11-30 — Outside-customer jobs and optional saved vehicles

- User clarified that the shop services and bills outside customers and does not always save their trucks. Missing vehicle links are not automatically bad data, and Odoo's manual practices should not become mandatory app steps.
- Updated the import plan: classify the 1,655 orders without app vehicle links into valid no-saved-vehicle customer jobs, genuinely missing vehicle mappings, or incomplete evidence. Counts within these categories are unknown until source customer/vehicle fields can be audited. No guessed units or dummy fleet vehicles.
- Requested behavior: normal customer/shop job, optional saved vehicle where appropriate, minimal optional vehicle details, ordinary parts/labor/billing and customer history. Actual job consumption should count in reports without claiming installation on an unidentified vehicle. Later verified linking must not duplicate jobs/invoices/history. Samsara is not required for outside-customer vehicles.
- This is a clarified requirement and plan update, not verified implementation. Current aggregate/serialized event constraints include asset requirements and need coordinated inspection/tests before changing behavior. No import, inventory or product code changes; live Odoo audit remains deferred.


### 2026-11-30 — Checked customer-unit history and portal plan

- User clarified the intended design: save customer trucks and service history for better repeat service, then let customers read truck reports through the existing portal. Mode PLAN; no product implementation/import/deploy authorized.
- Fresh isolated local QA with real disposable PostgreSQL: selected saved unit QA-MAINT-1 showed one prior completed inspection in Details → Service history. Customer Repair, issued $100 estimate view and Chat screens worked. The current portal serves one workorder, its estimate/invoice revision history and customer-only chat; it does not expose cross-job vehicle service history. This is local QA proof, not a fresh hosted portal walkthrough.
- Fresh actual UI intake: created QA-PORTAL-CUSTOMER-TRUCK with QA Returning Customer, Truck type, plate/model/VIN/mileage. Reload retained details and a saved customerAccountId, but DB asset_id remained null, no saved asset with that unit number existed, and history showed Unit not matched. Therefore typed job details are supported; automatic canonical customer-unit saving/linking is a real remaining gap. No claim that all current customer intake creates a saved unit.
- Existing checks passed: npm run test:customer-repair:db 17/17; manual vehicle/vehicle routes/unit history/customer directory focused tests 40/40. No tests or product code changed. Initial temporary probe URL scheme guard failure was corrected in the external runner only; no app guard weakened. Disposable app/database and temporary browser tabs were removed. Screenshots /tmp/customer-unit-existing-portal.jpg and /tmp/customer-unit-unmatched-intake.jpg.
- Saved checked plan docs/specs/CUSTOMER_UNIT_REPORT_PORTAL_PLAN.md and linked it from the Odoo import plan. Reuse directory/manual units/internal history/portal; atomically resolve or save a canonical unit during job creation; add explicitly scoped customer-safe Truck report and report export. Keep optional identity for genuinely incomplete old jobs; do not invent units or expose previous customers' work. Retain existing approval, expiry/revocation and customer-only chat behavior. No real customer messages/links, inventory changes, import, commit, push or deployment.


### 2026-11-30 — Customer trucks and scoped portal reports implementation

- User authorized minimal implementation, regression tests and desktop/mobile checks; no commit, push, deployment or Odoo import. Existing inventory and prior dirty files preserved. All new data checks use guarded disposable loopback PostgreSQL databases and labeled QA accounts, not business inventory.
- Repeated the live original failure before edits: new typed Truck + customer/VIN/plate/mileage saved as a job, but Details displayed Unit not matched. An external archived-HEAD build running the new real browser regression failed at the canonical asset assertion (asset_id null).
- Implemented atomic customer/unit resolution in the existing committed workorder creation path (also draft activation), customer-scoped matching, strong-identity conflict guards and customer unit uniqueness/concurrency protection. Draft autosave stays asset-free. New assets retain provided model; incomplete/non-ASCII identity remains unlinked rather than guessed. Existing selected units remain supported.
- Extended existing repair links with optional Include truck report, off by default, bound immutably to company/location/customer/asset. The public report includes native closed jobs for that exact scope; unverified Odoo/inspection history is withheld. Reassigned, expired/revoked, foreign and voided/superseded invoice access is denied. Immutable invoice recipient identity must also match, so customer corrections cannot disclose another customer's original invoice.
- Reused Repair/Document/Chat, one focused report destination and focused historical invoice view. Completed service, recorded mileage, customer-visible parts/labor, invoice and report downloads are available. No new customer login/dashboard, inventory movements, recommendations engine or real outbound messages. Explicit sharing does not require estimate approval.
- Fresh real browser checks passed both approval paths through existing workorder estimate/approval or no-approval, completion, Invoice, report/invoice/estimate PDFs; new typed truck persistence/returning search; explicit share/revoke/default old links; mobile geometry at 320/390 and desktop1440. Separate real UI check at actual390px confirmed report/history/invoice screen and PDF download. Screenshots /tmp/customer-truck-report-desktop.jpg and /tmp/customer-truck-report-mobile.jpg. Public PDF rendered/extracted; private sentinel content absent. Date crossover fix aligns PDF dates with the requesting browser timezone (no extra user setting).
- Regression RED/GREEN demonstrated: original intake null asset on archived HEAD; missing saved model; historical invoice previously appended below report; timezone midnight mismatch; corrected customer seeing the former recipient's invoice. The existing shared Checkbox contract caught the initial native checkbox and was corrected without weakening assertions. Initial new browser harness issues (fresh capability navigation and legacy fixture authorization/projection) were corrected in QA fixtures, not by weakening invoice readiness.
- Current focused database suite 20/20 and mounted report/approval suite 6/6 pass. Final independent review and broad verification are in progress; this entry is not hosted deployment proof. New DB/browser coverage registered in normal customer-repair suite and role UI CI.

- Follow-up independent review found the typed assetless quote path comparing its issued null asset ID against the newly created asset ID. Corrected authorization/save ordering while preserving mechanic external-customer policy. New real PostgreSQL tests now run typed truck → issued Estimate with immutable null unit ID → optional acceptance → atomic activation/reservation → completion/Invoice → scoped truck report for both classifications. An external replay reconstructed the exact pre-fix repository hash from the original review freeze (`cf9fec0742127b6085f8fdd9337cbb573e97b2358f6e32ae60f7a1db6b0dfa33`) and reproduced CUSTOMER_ESTIMATE_ACCEPTANCE_REQUIRED; fixed normal suite passes23/23.
- Selected asset type/VIN/plate contradictions now fail safely; valid company trucks can be serviced at another shop and billed to a different customer (bill-to is not ownership). Legacy assets with no new customer link are reused only through a confirmed native closed/entered job association, not owner-name guessing. Added separate regression checks for selected identity conflicts and returning legacy units with/without VIN. External guard-removal replay reproduces selected/legacy failure behavior.
- Native completed work remains visible after Office marks it entered in Odoo; this does not import or expose Odoo source rows. Closed and entered native history still requires the exact report/customer/location scope and immutable invoice recipient. Status-loss regression reproduced RED then GREEN. Final separate live mobile report PDF uses the same Nov30 service date as the screen; rendered/extracted final PDF has no private sentinel content.
- Original review freeze broad checks were green: verify4083passed/160skipped plusunits59; inventory workflows72; browser both approval flows and PDFs1440/390/320. A new frozen final verification/re-review follows the identity fixes; earlier results alone are not proof of that newer code. All prior199 baseline files preserved except this authorized journal append.

- Final hardening: selected units with missing VIN/plate cannot accept another same-company unit's strong identity; unclaimed optional details remain usable. Repair portal JSON success/errors use private,no-store cache protection. Both have RED/GREEN regressions. A full browser run then caught a real office-summary/customer-refresh deadlock; changed portal locks to grant → workorder FOR UPDATE → documents, matching canonical financial transactions. A deterministic PostgreSQL NOWAIT regression failed before the fix and passes afterward. Header Refresh now reloads the truck report independently if the separate repair-status request fails (mounted regression RED/GREEN).
- **Final verification PASS:** npm run verify (4084 passed,163 default-skipped unit cases; units59/59; syntax checks and fresh production build), npm run test:inventory:workflows:db72/72, npm run test:customer-truck-portal:browser26/26 DB/API plus BOTH approval=false/true browser flows at1440/390/320 and actual estimate/invoice/historical-invoice/report PDFs. Mounted portal suite7/7. Independent Sol review PASS. Exact logs /tmp/customer-portal-FINAL4-verify.log, /tmp/customer-portal-FINAL4-inventory-db.log, /tmp/customer-portal-FINAL4-browser.log. Verified code freeze9962cd28ea6961389507697bde5709c3d056195e8f4c3cef903852409783fdb1; this final result append changes documentation only.
- Completion is local source + isolated localhost QA evidence. Main business inventory was never seeded/modified; disposable QA databases/apps removed, temporary browser viewport reset, existing staging tab preserved. No real customer email, Odoo import, commit, push or deployment. Incomplete identity stays unlinked rather than guessed; automatic truck saving needs unit number/type/customer, VIN is optional. Public history includes confirmed native closed/entered jobs for the explicitly shared scope, not unverified imported history.


### 2026-11-30 — Checked plan for My vehicles and a lasting service passport

- User requested a full plan: different users see their own units, full vehicle/service information, customer-added vehicles, and a Carfax-like history experience. Mode PLAN only; no additional product implementation/import/Git delivery.
- Fresh isolated localhost QA with current built frontend and disposable PostgreSQL: Admin Units → Trucks correctly listed QA-MAINT-1 and another customer's QA-OTHER-CUSTOMER in staff scope. Opening the first unit showed identity, maintenance findings/actions, mileage and installed parts. Those privileged staff controls must not be copied into a customer page. Customer Repair → View truck report worked, showed only the granted truck and survived reload; no My vehicles list or Add vehicle control exists there. A same-customer trailer was also seeded for scope context. No business inventory was touched.
- Current-source inspection confirms Better Auth password/passkey/reset infrastructure with public staff signup disabled; the staff request context requires an active staff actor. Customer directory identities are company-scoped billing identities, and the new assets.customer_account_id is not ownership or multi-user access proof. A separate authenticated customer membership context is therefore required for permanent multi-vehicle access; old guest repair links must remain unchanged.
- Saved full checked build plan: docs/specs/CUSTOMER_VEHICLE_PASSPORT_PORTAL_PLAN.md. Proposed My vehicles → full vehicle page with History/Details/Documents; one short Add vehicle flow; account Manager/Viewer roles; durable private customer profiles linked to verified existing shop assets; customer-reported outside records/receipts; source-labeled timeline, protected original files, PDF/share and safe archive/transfer. No new workorder/invoice/inventory ledger or global VIN-based access grant. Existing shop units remain tenant-scoped; multi-shop consolidation requires explicit verified links/consent.
- Stress cases include VIN claims, duplicate unit numbers, customer vs owner/bill-to, account/vehicle/financial scope, kiosk sessions, transfers, legacy/no-VIN identity, mileage/source/date conflicts, receipt dedup, revoked downloads, concurrency and saved estimate snapshots. All four implementation slices must be complete before declaring the requested portal built. Odoo access/import remains deferred; external accident/title/lien coverage is not presumed.
- Proposed account invitations, customer vehicle saves/uploads, transfers and new account APIs cannot yet be live-tested because they do not exist; this check is evidence for the plan, not implementation proof. No new regression suite was run for this documentation-only turn. Temporary QA tabs/app/database were removed; existing code and inventory changes preserved.

### 2026-11-30 — Staging report audit and durable findings rules

- User prioritized Chino/older report coverage before further customer features and requested a delegated report fix plus root-owned portal/customer/revenue plan. Added rules.md, linked from AGENTS.md, and docs/FINDINGS.txt with stable issue IDs, evidence/reason/status and retained fixed history. Requested behavior is not labeled implemented without checks.
- Fresh signed-in staging Reports (current deployed HEAD9249) showed Chino Stock 1,115 rows for Jun1-Nov30, while Purchases failed with Check the report filters and try again. F-20261130-003 reproduced at schema boundary: RFC UUID validation rejects persisted default company ID. Narrow company-only DB identifier fix and regression are being verified; no hosted fix claimed yet.
- F-20261130-001 read-only staging reconciliation: Chino 6,434 on hand from opening adjustments, 1,148 original lines with unknown cost; no native PO/posted PO receipts, no consumed/serialized usage. Odoo contains 11,148 service orders/27,541 lines but lacks reliable shop attribution; imported Odoo purchases are empty after failed sync. These cannot be promoted into guessed purchases/installations/costs. Actual Odoo access remains deferred.
- Fresh isolated Office QA confirmed Customers list/search and Address/Contacts detail. Extended docs/specs/CUSTOMER_VEHICLE_PASSPORT_PORTAL_PLAN.md with staff expandable vehicles, shared history, customer/shop invoiced-sales reporting, canonical metric definitions, minimal charts and stress cases. New features remain plan-only. A timed-out earlier probe was rerun; disposable QA database/app removed. No business inventory changed.

- F003 staging verified on isolated CLI deployment318c9509-3aa1-4e3f-89ce-4e625473c3e4: Chino/Pamona Purchases load correctly, Chino CSV/PDF download, existing QA shop USD20 receipt/charts render on desktop and actual390x844 Chrome device emulation; mobile PDF downloaded and has PDF signature. Chino Stock remains1115 rows. Broad exact-release verify4074pass/157defaultskip/0fail, units59, real reports browser PASS, independent Sol review PASS. All19 read-only inventory dataset hashes unchanged before/after. No commit/push; pending portal changes excluded.
- Live monthly chart click found F004: producer uses YYYY-MM but consumer treats key as YYYY-MM-DD, creating invalid reportFrom and400. Behavioral monthly-key and real click regressions/fix in progress; do not treat chart drill-down as verified from chart rendering alone.
- F005 real staging Ask fails provider authentication. Key is present (no report-specific override); official models endpoint probe returns401 invalid_api_key. User asked to replace Railway staging OPENAI_API_KEY without exposing it. Local fake-provider test PASS is separate from hosted credential failure.

### 2026-12-01 — Final narrow staging reports release and remaining dependencies

- F003 and F004 verified on staging deployment f4172941-4c77-4187-aaf7-7e7356eda9f8. Artifact is deployed HEAD9249 plus five reviewed reports files, source fingerprint8b6de81656b6dd54ae8873ceed7308d101535e774c70eb9e10df76204700c078. Only product changes are canonical DB company-ID validation and monthly-key normalization in the existing date helper; remaining changes are regressions. Dirty customer portal, inventory and migrations223/224 excluded. No commit/push.
- Final independent verification: exact-release real PostgreSQL/browser reports suite exit0 including monthly real point click/request/URL/reload, legacy company run/Ask/CSV/PDF and tenant/malformed negatives; broad env-backed npm run verify exit0 (4074 passed,157 default-skipped, units59, syntax/build). Independent Sol review PASS. Logs /tmp/reports-final8-browser-20261130235434.log and /tmp/reports-final8-verify-20261130235512.log. New monthly regression RED exit1 on old helper, GREEN exit0 on fixed helper; initial wrong test selector was rejected and corrected before deployment.
- Live final Chrome test at actual390x844: monthly2026-11 opens Nov1-Nov30 with the same USD20 QA receipt and survives reload; filtered PDF downloaded (40261bytes, PDF signature). Desktop same chart click and reload pass; final Chino receipt report loads without validation error, with no invented receipts. Earlier Chino/Pamona filter and CSV/PDF checks retained in F003. All19 inventory datasets have identical before/after hashes across both releases; no business inventory changes. Screenshots /tmp/staging-reports-mobile-final.png and /tmp/staging-reports-desktop-final.png. Browser phone override reset, own temporary tab closed; user's staging tab preserved.
- F001 remains Open for missing Odoo purchase data and absent historical shop attribution; actual Odoo audit/import still deferred and no import performed. F005 remains Open: real OpenAI401 invalid_api_key, user credential replacement required. Fake-provider regression is not hosted Ask success. F006 records crowded phone navigation labels for later shared-navigation work; no unrelated layout changes bundled. F002 customer/vehicle/revenue feature remains plan-only in the saved passport plan. Durable rules/findings retain reasons, evidence, status and fixed history.

- User explicitly deferred credential/API follow-up and requested a reminder. F005 retains the observed OpenAI401 invalid_api_key; F007 separately records previously refused Odoo transport access without claiming a current probe or credential rejection. One-time reminder created for December2,2026 at09:00 local Pacific in this chat (review-openai-and-odoo-access). No import, credential change or automatic deployment is authorized by that reminder.

### 2026-12-01 — Fresh Chino staging report recheck

- User requested current staging proof. Fresh signed-in in-app browser, Chino shop, June1–December1: Purchases loads Received purchases with no validation error, zero recorded PO receipt lines and No recorded cost. Stock loads all1,115 rows across12 batches; Most used parts has no recorded values and usage chart has no recorded jobs for this period.
- F003 validation fix remains visibly working; F001 source-history coverage remains open. This UI check does not establish new purchase/import/consumption data or retest Odoo API access. No product code, business data, inventory, commit, push or deployment changes. Own temporary staging tab closed; existing localhost draft untouched.

### 2026-12-01 — Odoo service history versus stock-usage reports (diagnosis only)

- User asked whether cached Odoo history can power Chino reports without touching inventory. Fresh staging DB audit used REPEATABLE READ READ ONLY:11,148 Odoo service orders,13,572 goods lines across7,262 orders,13,567 catalog-linked;6,439 source effective-date completions and4,709 recorded-only orders. Saved history spans Nov23,2024–Aug4,2026. Evidence /tmp/chino-odoo-report-audit-20261201.json.
- Existing inventory-usage-analytics ACTUAL_USAGE_CTE reads confirmed aggregate/serialized usage only. Imported order lines are excluded; the earlier empty graphs do not mean service history is absent. All saved order metadata lacks warehouse/shop; mapping28/CHI exists but cannot assign individual orders. Zero exact native outbound-order links provide an alternative historical shop assignment. Current asset location must not be treated as past repair location.
- Saved line payloads lack delivered quantities and price/cost fields; report-only counts/ordered quantities are feasible with an explicit Odoo service-history label, dates and coverage. They cannot be presented as verified consumption/installed quantities or highest actual cost. Reuse canonical history/chart owners without creating stock movements. Chino inclusion requires verified per-order shop evidence or a reviewed historical association; cached history itself does not require live Odoo access to read.
- F001 updated with this correction and minimal feasible direction; remains Open, not implemented. No product code, database writes, inventory changes, imports, commits, pushes or deployments. No new tests required for this read-only diagnosis/documentation update; no fresh UI beyond the immediate preceding Chino staging check.

### 2026-12-01 — Workorder header value alignment (F-20261201-008)

- User authorized aligning Chino, G2021, SPG Transportation and inspection plus a regression. Shared WorkorderFormLayout desktop/tablet CSS now uses one label width, column gap and text inset; bordered Concern accounts for its border. Existing phone layout retained.
- Isolated localhost Chromium fixture renders actual production Create and Detail modules and production CSS; no database or business records involved. RED on original CSS: nine geometry failures across Create/basic, Create/directory and editable Detail at820/1000/1600px. GREEN: all nine within1px, unit/customer keyboard selection and concern typing pass;390px phone typing/visibility/no-overflow passes. Test waits for entrance animations before measuring.
- Final focused regression + one-page/mobile/CSS ownership contracts:37passed/0failed. Production build passes. Normal npm run test:unit discovers the new workorder-field-alignment.browser.test.js automatically; full unit suite not run. Evidence logs under /tmp/workorder-alignment-{red-final,green-final,build}.log.
- F008 moved to fixed history with local-only evidence. Authenticated full-app save/reload, hosted environment and physical devices untested. No data writes, commits, pushes or deployments; unrelated existing changes preserved.

### 2026-12-01 — Compact Work dates and Mechanic controls (F-20261201-009)

- User requested shorter controls and removal of unnecessary date-label wrapping. Shared WorkorderFormLayout CSS now content-sizes date range/inputs, caps mechanic value column at220px, and keeps label inline in schedule containers>=360px. Narrow layouts retain stacking;44px calendar targets remain.
- Existing regression fixture extended with actual production Create/Detail schedule and assignment modules and production typography. RED on original CSS:8fail. GREEN at390/820/1000/1600px: compact geometry, inline desktop/tablet label, date segments unclipped, no page overflow, calendar open/Escape, date keyboard editing and checkbox mechanic selection all pass. Prior field alignment still passes.
- Focused browser plus one-page/mobile/CSS ownership contracts45pass/0fail; npm run build passes. Regression automatically included in npm run test:unit. Logs /tmp/workorder-scheduling-{red-final,final,build}.log; screenshot /tmp/workorder-compact-scheduling.png. Full unit suite not run.
- Local component-browser evidence only: preceding localhost full app was kiosk-gated; authenticated save/reload, staging and physical device remain untested. No business data, persistence/API behavior, commits, pushes or deployments changed. F009 retained in fixed history with these limits.

### 2026-12-02 — Post-push layout test results and staging blockers

- User requested testing after staging push. Exact a698460 checkout focused geometry/interaction plus one-page/mobile/CSS ownership suite rerun:45passed/0failed (/tmp/layout-postpush-tests.log). Railway deployment90c27160-d7e7-4d23-ae55-30dc6f7a4f5b reports SUCCESS for exact commit; readiness200 ready/database available,2ms.
- First fresh signed-in G2021 detail opened before deployment completed and showed old spacing. Refreshed after deploy success; final view was still loading when Mac locked and automatic unlock failed. Desktop/phone final-artifact live checks, calendar/assignment interactions and save/reload remain incomplete. No business fields edited/saved; user's existing localhost draft and browser tabs preserved. Own extra staging tab remains until unlock permits cleanup.
- Broader GitHub Role UI regression failed at test:reports:browser, tracked F-20261202-010; error log retrieval timed out at api.github.com, so cause unconfirmed. Later served CSS check failed DNS; no asset-parity claim. Full CI not green; do not label staging layout verified from deployment readiness alone. No new fixes, commits, pushes or deployments in this test turn.

### 2026-12-06 — Isolated staging demonstration company

- User authorized a complete synthetic demo company based on already-synced Odoo examples, preserving existing inventory/source/business data. Separate DEMO — Shop workflow company d6e02026-1206-4de0-8000-000000000001 created on staging using exact deployed a698460 source; deployment90c27160 remained unchanged. No commit, push, product deployment, real historical import or outbound provider/email action.
- Read-only catalog provenance confirmed FS19915,LF14000NN,PTR001,PTR005. New demo catalog IDs/numbers, manual units and synthetic contacts/prices/recipe/tax expressly labeled; no source VINs/warehouse attribution/real transaction history invented. No global manufacturer identity or confirmed fitment fabricated.
- Canonical domain commands produced two shops, three customer/contact examples, four trucks/two trailers, quantity/measured/serialized/hourly catalog examples, published dual-filter Truck service preset, both locations' saved manual synthetic tax settings, six real estimate→activation→completion→invoice services (3 accepted,3 approval-not-required), ready draft, pending issued estimate, active reserved WO, three inspection states with a finding→linked open repair. Separate PO partial/final receipts and second batch,$494openorder, transfer/count and independently reviewed local tire removal/reuse support stock/report demonstrations.
- Staging full backup saved privately before apply. Seeder's final same-lock comparison after live checks:379,253pre-existing rows unchanged;753new rows passed tenant/global addition checks. Session housekeeping tables excluded. Current source caches/inventory/oldworkorders/customers/docs/integration queues retained. Guarded private checkpoint replay on staging completed without duplicates/reset; default CLI dry-run, independently resolved exact Railway Postgres target, URL/options/foreign-local guards, advisory lock, identity/account checks. Credentials/grants/backups stay outside Git.
- Independent code-safety review and verifier PASS on12script frozen fingerprint3a839103d1649275e6db32db80986a68c6bbb4999c3b78267064e88e001a626a at deployed source. Focused npm run test:demo7pass/4DBskips; explicit npm run test:demo:db fresh migrated/replayed disposable DB1pass0skip; existing maintenance suite13pass and customer repair lifecycle16pass0skip includes quotes before inventory/reserve-on-activation. Full main npm run test:unit4,112pass0fail168skip(4,280total). npm run check:structure and git diff --check pass. Script copies match reviewed source; mainHEAD9249f27 unchanged and baseline dirty paths preserved except authorized package commands/findings/journal appends.
- Live staging signed in as DEMO Office only: customers3/units6, requested/in-progress/completed inspection and linkedWO, applied preset in saved draft existingrows,$370+$13.13tax, both closed workorder estimate prices/consumption and accepted versus no-approval document status. Customer pending estimate left unaccepted for user walkthrough; active repair portal shows ready-to-start/noapproval. Full document desktop and389CSSpx mobile previews fit without page overflow. Actual viewport override required292device setting to yield389CSSpixels; physical phone/native Chrome not tested (Maclocked); in-app browser checks remained available.
- Live Reports Overview$2,174/9lines/2suppliers; supplier filter$176 and clear working; stock charts6jobs/filter/oil and2tire installations; cost$224fuel/$172.50oil/$168oilfilters with2unknowncost tireuses. Onecurrentdate bucket shown honestly. Stock CSV downloaded. InspectionPDF and firstestimatePDF saved through browser; later browser clicks did not produce additional persisted artifacts in IAB, so don't claim all browser-download capture succeeded. Independently authenticated staging HTTP exports for estimate/invoice in both paths plus reportCSV/PDF allHTTP200(validPDFsignatures,6exports). Poppler extracted expected totals, A4invoice1page and visualrender checked. ReportPDF2pages exposed footer-only secondpage(F013).
- Confirmed existing deployed PO tire provider mismatch F011, invoice noapproval explanatory copy F012 and purchasePDFpagination F013 remain Open; demo does not conceal them or claim fixes. Existing F005/F007 provider issues remain separately recorded; no new AI/Odoo/Ramp/Samsara connectivity fabricated. Local customer-wide vehicle-passport changes remain unshipped; per-repair portal only. Public walkthrough docs/STAGING_DEMO_GUIDE.md; private signins/customer links and screenshots in external staging-full-demo taskdirectory. No realshop/currentuser credentials altered.

### 2026-12-06 — F011/F012/F013 fixed and verified on staging without Git delivery

- User authorized fixing the PO tire issue, invoice wording and extra purchase-PDF page with regressions and both staged demo flows, preserving inventory and no commit/push. Isolated worktree codex/demo-three-fixes-20261206 started from deployed a698460; only18reviewed files uploaded through Railway CLI, not unrelated dirty portal/inventory work. Deployment84194241-a894-4ece-8527-0472812f7df0 SUCCESS/readiness200; uncommitted upload has no Git commitHash. MainHEAD9249f27 and all unrelated275baseline-dirty file hashes retained. No commit, index staging or push.
- Before implementation/live baseline: existing DEMO Create tire picker HTTP200 returned0units despite3PO tires onhand; fresh nine-line reportPDF2pages; live noapproval invoice said This estimate. F011 involved provider allowlist, Create/Details inventory queries, cost preview, Create reservation and unknown-condition eligibility. Fixed using explicit exact posted-PO accepted usable quantity/ordinal evidence, preserving unknown condition and original provider/cost. Held/external/unclassified-no-PO/foreign units still denied. Scanner now verifies exact UUID through the same scoped server picker; stale scans abort. No schema migration, source-receipt rewrite, fake new/used classification or extra operator section.
- F012: invoice copy and chat use invoice type regardless of inherited approval-required flag; invoice UI cannot offer estimate response controls. Estimates pending/optional/accepted/void and chat/confirmation retained. F013: last table row and closing note stay together;6px cell padding makes actual9row report1page while large/long-content reports retain all rows and repeated headings.
- RED evidence saved for PO provider/unknown-condition, scanner false-positive draft write, both invoice flag cases, and actual rendered orphan PDF note. GREEN independent focused87pass0skip + guarded disposable inventory DB77pass0skip; independent SolreviewPASS (75review checks + final18hashes). Final manifest aggregate039f4a41e3009b285607517755e1dff20cbc3878520e30a88c5bb2e0f6ba80d4. Main full test:unit4122pass0fail169skip(4291total); main/isolated builds and check:structure/git diff --check PASS. A previous parallel full run had unrelated WProofreader deadline169ms timing failure; unchanged isolated suite18pass and final nonparallel full rerun passed, no assertion weakened. Main demo fixture1pass and updated positive PO availability stock fixture1pass in own deleted disposable DBs.
- Fresh private QA — Demo workflow fixes company f1102026-1206-4f00-8000-000000000001 used separate catalog/stock/customers/roles; original demo/shops untouched. Both new estimate→workorder→mechanic completion→independent manager close→invoice flows ran through23hosted HTTP calls with published wet-service+tire preset and saved manual demo tax. One accepted customer estimate, one approval-not-required. Each exact PO tire installed on intended truck, original local_direct receipt/costUSD240 retained, estimate/invoiceUSD690net+41.13tax=731.13. Estimate issuance preserved inventory/reservation snapshots; actual reservation starts at activation. All four hosted estimate/invoice PDFs valid and retain tire lines/totals.
- Fresh desktop and389CSSpx mobile public invoice checks show Invoice / This invoice is for your records in both classes, no approval buttons; accepted estimate still shows accepted. Screenshot artifact optional-invoice-mobile.jpg. Existing DEMO picker now lists all3PO tires without consuming them. Actual browser Reports→ExportPDF saved report-45dc9082...pdf; Poppler1page with all9rows/note, PDF rendered and inspected. Existing demo report total remains2174/9lines; no faked history/provider/fitment.
- Private predeploy full backup31,657,498bytes SHAe3b2a10e307148d57a090038e4462ecbbd27cf45b927b67a32d0ac2caf46ce55. Final after UI/HTTP/deploy comparison:380006pre-existing rows unchanged across251inspected tables;353new QA/audit additions passed exclusive QA ownership checks. Session housekeeping excluded. Financial/stock data preserved; no restore/reset performed. F011/F012/F013 moved to retained fixed history with original observations and commands; demo guide updated. Existing F005/F007/F010 remain separate unresolved items, not claimed fixed. No physical-device/camera-hardware claim; responsive in-app browser and mounted scanner tests only.


## December 6, 2026 — Full staging release preflight
Environment: pending main worktree9249f27, origin/staginga698460; no new release
published at this checkpoint. Full source release requested, existing inventory
preserved. Independent review identified F014–F017 (see FINDINGS): immutable
customer scope bypass through ordinary repair view, contradictory automatic
vehicle identity, unpublished staff history text, sub-millisecond history cursor.
Observed local regression RED/GREEN documented in findings. Additive225 recipient
scope avoids guessing old ownership and lets new pre-document links remain valid;
unverifiable old canonical links require reissue. Historical per-document grants
remain scoped independently. Full staging deployment/live flows remain to verify.
Private staging backup and pre-deploy fingerprint saved:251tables/380359existing
rows; post-migration comparison will preserve original columns exactly, validate
new ownership/access defaults separately and allow only expected migrations and
fresh QA-company additions. No existing inventory reset/reuse authorized.

December6 release gate follow-up: F014–F018 reviewed and behavioral regressions
verified. Root's linked-grant RED32pass/2fail → GREEN34/34 actual PostgreSQL and
both1440/390/320 browser flows/PDFs. Independent final81file review PASS, original
head/remote unchanged. Broad npm verify and77inventory DB checks pass; final
unit rerun after document capability edit underway. Known compatibility policy:
new links retain issuance recipient; old unverified canonical pre-document repair
links fail closed and must be reissued, independent immutable invoice links stay
valid. No staged deployment or live result inferred from these local checks.


### 2026-12-06 — Full Git staging release and live demo retest

- User authorized all pending product source, staging push/deploy and both demo
  flows/PDFs while preserving inventory. Committed0efa68c, normal merge3dcf1f7
  preserves newer a698460; journal-only empty remote conflict retained all prior
  evidence, merged product tree identical. Exact remote SHA verified. Follow-up
  94734fa fixes observed HTTP500 for denied links using existing domain mapper,
  without changing access policy. Railwayb3c99a0e SUCCESS exact94734fa; readiness
  healthy, served entry JS/CSS matches reviewed build. Documentation-only final
  commit records these results. See FINDINGS F010/F014–F019 for RED/GREEN/review.
- Both fresh QA full hosted flows passed: service preset/labor/parts/PO tire,
  estimate without reservations, required customer acceptance versus no approval,
  workorder activation/reservation, mechanic completion, independent manager
  closure and invoice. EachUSD690net+41.13saved synthetic tax=731.13. Exact tires
  retain local_direct/cost240 and correct installed custody. Existing DEMO not
  reset or consumed. 94734fa rereads and exports both finished paths successfully.
- Actual browser downloaded estimate/invoice PDFs for both classes, truck report
  and original nine-row purchase report. All1page/expected content; rendered PDF
  checks pass. Desktop and389CSSpx document sheets fit without horizontal
  overflow; correct invoice wording/no approval buttons; estimate states differ
  correctly. Truck report scoped to one unit/customer/service, PDF and linked
  invoice work. Standalone repair-linked capabilities404; independent documents
  remain200. No physical-device or real provider-tax lookup claim.
- Local final4122unit0fail177guardedskip, explicit portal34 and inventory77 all
  pass/no skips, reports real browserPASS, full verifyPASS, independent review
  PASS. F019 unitRED20/1→21/0, focused38/38 andDB34/34. CI47713779421 on3dcf1f7
  completedSUCCESS including previously failing reports;94734fa CI inprogress
  at this checkpoint, not falsely marked complete.
- Final preserved original-column values of380359pre-existing rows/251tables;
  expected new ownership/access defaults and223–225checksums independently
  checked;381fresh-QA additions exclusively owned. Private backup/evidence/auth
  remain outside Git; generated/private baseline files preserved locally.
  No production inventory/source import, forced history rewrite or provider send.


### 2026-12-06 — Completed workorders, payments and planned-service audit (PLAN ONLY)

- User supplied screenshots and requested live tests before a full minimal plan,
  including whether to proceed, completed wording/static rows, invoice payment
  history, future services on next workorder and geofenced arrival. No product
  implementation, stock/payment write, commit/push/deploy authorized this turn.
- Signed-in staging8d83be2, freshQAOffice, closedWO-000001/WO-000002: reproduced
  estimate footer/row wording, disabled form-like labor/tire cells; correct invoice
  available but Documents defaults Estimate. Actual labor input disabled and
  closed API allowedActions allfalse, so no false claim of editable closed jobs.
  Recipe expander is current applied service preset, not a future reminder.
- Found maintenance panel's undefinedtop-levelID; hosted detail nestedworkorderid
  confirmed, correctly addressed maintenanceAPI200/items0 for this QA truck.
  Existing dated/mileage/nextvisit engine was freshly rehearsed in an isolated
  local DB:13checks + full mechanic/Office browser PASS1440/768/390, persistence,
  defer, nextvisit, provider-mileage conflict, repair planning and auth negatives.
  Command DATABASE_URL=postgresql://karanpreetsingh@127.0.0.1:5433/postgres node
  scripts/qa/run-inspection-maintenance-integration.js --browser-script
  scripts/qa/inspection-maintenance.browser.js; /tmp/workorder-maintenance-plan-audit.log;
  artifacts inspection-maintenance-browser-b36EnG. Local app4199, not user4173.
- Invoice payment ledger absent; supplier payment evidence is a different owner.
  GPS/odometer cache and shopcoords exist, arrival alert pipeline not established;
  manual QA vehicles cannot prove live geofencing. No guessed paid status or live
  geofence success. RecordedF020–F025 with reason/evidence; full plan saved in
  docs/specs/COMPLETED_WORKORDERS_PAYMENTS_PLANNED_SERVICE_PLAN.md.
- Desktop/tablet768/phone389CSS checks and screenshots captured. Empty disabled
  fields remain visually present; document pane fits. No business/inventory or
  financial records edited, only normal QA open/view/auth audit metadata and
  disposable local test fixtures. Temporary audit tabs closed, viewport reset,
  original in-app DEMOOffice session restored; regular Chrome untouched.

- End-of-audit Git check detected concurrent workspace-consistency.css and new
  inventory-viewport.browser.test.js changes from other work. Preserved without
  editing, staging or judging them; this planning task changes only findings,
  journal and its new plan document. Live evidence stays tied to8d83be2 rather
  than claiming all concurrent local changes were verified.


## December6,2026 — Side-chat Inventory viewport layout fix (local only)
- Finding F-20261206-LAYOUT01: original-CSS behavioral baseline26tests/17fail,
  fixed26/26. Reports desktop frame now fits the viewport with stationary
  controls and one content scroller; Stock/Purchasing short collections fill
  their cards and long lists scroll above bottom footers. Phone window scrolling
  retained. Office/Admin,720x450zoom-equivalent filters, loading/error/empty,
  keyboard last-row access and long receipt-review scrolling covered.
- Production fix confined to frontend/src/styles/workspace-consistency.css;
  regression inventory-viewport.browser.test.js runs in normal test:unit.
- npm run verify PASS:4149unit pass/0fail/177guardedDBskips,59units,5backup,
  13performance,structure/syntax/build. Separate actual local Reports API/browser
  and Stock UI browser suites PASS; desktop and mobile renderings inspected.
  Logs /tmp/viewport-full-verify.log,/tmp/viewport-real-reports.log,
  /tmp/viewport-stock-ui.log,/tmp/inventory-viewport-final-{red,green3}.log.
- Reports used a disposable local DB; UI fixtures mutated no business inventory.
  All196pre-existing untracked files unchanged. Main-chat findings/journal/plan
  changes preserved. No commit/push/deploy. Staging browser is unavailable in
  this side conversation, so hosted verification remains pending, not passed.

## December 6, 2026 — approved local Service and billing implementation

User clarified “Plan, then implement locally.” The companion UI contract was
written before the build. Changes were isolated from concurrent Inventory layout
work, then reviewed for exact-path integration. No commit/push/deploy authorized.

Observed in a newly created loopback QA database on localhost4173: completed
parts/labor are static text, footer says Invoice total, Documents selects Invoice.
Service opens beside the job; a next-visit plan saves and reloads without changing
finished rows or stock. Existing inspection maintenance now uses workorder.id.
Actual desktop and389CSSpx screenshots show the compact pane, with no overflow.
Admin→Locations→shop→Rules exposes opt-in arrival configuration in existing settings.

F020–F024 local fixes and F025 remaining real-provider evidence are recorded in
FINDINGS.txt. Normal automated browser runs cover both canonical approval flows,
saved tax/presets, original invoice and receipt PDF downloads, exact partial
balances, draft/error/retry and terminal invoices in standalone/repair portals.
Five QA stock-table hashes and completed workorder/invoice snapshots stay intact.
Manual receipt history is separate from card charging; older invoices retain
unconfirmed opening history. No real customer messages or money were sent.

The final source review caught and corrected mobile supporting-route coercion,
portal/staff terminal presentation, financial stale reads, cross-shop plan writes,
GPS dwell/config/dedup and alert pagination issues. All behavioral corrections
have RED/GREEN evidence; normal commands/CI include the new regressions.
Guarded isolated npmverify:4166pass/0fail/184DBskips; explicit new DB/browser suites
pass separately. See /tmp/workorder-service-final-verify3.log and browser2.log.
A later scoped settings polish passes390/1280 interactions; final shared-workspace
verification is recorded separately after integration.

Not established: hosted deployment, real mapped Samsara arrival delivery/cadence,
or physical-device behavior. Manual/unmapped units receive normal selection
reminders; ownership/GPS mappings are never guessed.

Final shared-checkout verification:4192unitpass/0fail/184guardedskips;59units,
backup/performance/structure/syntax pass. Explicit production rebuild and full
normal workorder Service browser command pass from original workspace, including
its preserved Inventory changes. Localhost4173 serves this shared source with
QA-only DB and .env disabled. Admin arrival save→reload→opt-out verified live;
final desktop1422 and mobile389px Service screenshots have no overflow. F023 also
has exact archived full-page RED against8d83, using the same current assertion.
See final FINDINGS delivery entry for logs and boundaries. No Git delivery.

Final normal-selection check: a vehicle with an unmapped customer does not
disclose customer-specific plans while the customer is blank/partial. Selecting
the saved customer (or its exact unique name) shows Upcoming work. Changing to
a different customer hides that reminder, and selecting the original customer
plus reload restores it. This is the intended matching boundary, not missing
plan data. The actual localhost flow and normal disposable browser command now
cover it: /tmp/workorder-service-final-selection-browser.log PASS. No product
code change was needed; regression coverage extended without weakening scope.

## December 6, 2026 — staging Service/billing release and QA

User authorized all pending product changes to staging. Preserved the concurrent
Inventory viewport fix; excluded generated/private artifacts. Release55a909d
deployed successfully in Railway junior/staging. Readiness200 and committed
migration226–228checksums verified independently. A pre-deploy31.7MBbackup and
251-table/380754pre-existing-row digest baseline are retained privately.

A fresh isolated QA company completed both approval-required and approval-free
estimate→workorder→closedinvoice flows over staging HTTPS. Each used a saved
preset, own purchased serialized tire, saved location tax:690net+41.13tax=731.13.
Live desktop1707CSSpx and mobile389CSSpx: next-visit service plans save/reload,
drafts survive tab switching, closed labor/parts remain static. Each invoice
records one300manual QA payment (desktop Check/mobile Cash), retains payer and
reference audit and431.13balance after reload. Actual browser downloads include
estimate/invoice PDFs for both flows at both widths and both receipt PDFs.
Mobile document fits365px inside389px viewport without horizontal overflow.

CI47737384540 found only an ambiguous pre-existing More selector in the customer
truck portal browser script: Tools and repair-link controls now both match.
F026 records exact guarded RED/GREEN replay; fix scopes the existing interaction
to Customer repair link without changing runtime or assertions. Follow-up CI,
final whole-data preservation and PDF content/page checks were pending at that
checkpoint; completed outcomes are recorded in the follow-up entries below.
Real card charging, physical phones and live Samsara arrivals are not established
by these QA checks. No real customer messages, money or existing stock used.

Staging evidence follow-up: thirteen real browser PDF downloads decode as one
page, including both payment statements (300received/431.13due) and both original
estimates/invoices731.13. Next-workorder draft793da351 displays the saved plan
for matching DEMO102/customer, hides it for another customer and restores it
after reload; actual mobile389px form also checked. Read-only audit matches
380753original rows plus one explicit Office saved-view preference exception;
374newrows are exclusive to the fresh QA company. No existing inventory changed.

F027 diagnosis: the new browser test forced bundled Playwright Chromium as
CHROME_PATH on Linux, while the existing passing PDF test uses app resolution.
Only that test override and unused import removed; explicit env still honored,
no production renderer change. Original CI is RED; guarded local full browser
GREEN with13DBchecks, both approvals/PDFs/stock and frozen documents. Linux CI
rerun is required to confirm the environment-specific correction.

Final hosted extension atbc7a739: the required-approval invoice remains partpaid
300/431.13; the approval-free invoice is now fully paid731.13/0after its second
431.13manual QA record. Bank-transfer method here is a label for synthetic payment
evidence, no actual transfer. Mobile and desktop reload persist Paid and two
receipts. Fifteen real browser PDFs are single-page; paid statement and final
receipt rendered and checked alongside the invoice.

Later QA WO000003(a44760fd) created through normal UI from the returning draft,
no parts or labor entered. Service link saves Repair planned; Keep for later with
reason restores Upcoming/open and survives reload. This proves the future-job
association without duplicating part rows or reserving inventory. Fresh final
row/QA-stock reconciliation is saved outside repo in the release evidence.

Linux CI47739505666 passed the formerly failing full workorder-service browser
step and service-presets. F026/F027 fixed history now retains both RED and GREEN
evidence. Remaining CI steps were still running at this documentation checkpoint;
root will verify the full result and exact final deployed SHA before delivery.
No runtime changes after initial release; follow-ups only targeted QA selectors/
Chrome resolution and evidence docs. Existing198excluded artifacts hash unchanged.

Full CI47739505666 subsequently reached recovery browser and found an old
closed Review tab locator (F028), while service/PDF and presets passed. Updated
only test navigation to More workorder tools→Review menuitem, retaining exact
Customer authorization assertion. Guarded normal recovery browser command passed
13DBchecks plus all downstream recovery/activation/invoice/void/replacement steps.
Root live staging8e2 also confirms closed Review authorization on desktop optional
and mobile required. Remaining CI-script scan found no other same obsolete tab
assumptions. Final Linux suite rerun is pending this test-only release follow-up;
no runtime code or existing business data changed by it.


## December6,2026 — Purchasing bottom inset (local)
- F-20261206-LAYOUT02: removed zero-bottom-padding override's touching borders
  by setting8px inset on collection panes. Existing height/scroll logic reused.
- Browser measured original gap0 (six failing desktop short/long cases), then
  GREEN26/26 including phone/native scrolling; production styles and components.
  node --test frontend/src/features/inventory/inventory-viewport.browser.test.js;
  /tmp/purchasing-bottom-gap-{red,green}.log. Desktop fixture visually checked.
- npm run build and git diff --check PASS. One CSS declaration plus behavioral
  assertions; no data changes, commit, push or deployment. Hosted not retested.

Final current-code CI47740351514: requested payments/plans/arrivals and full
Service/approval/PDF browser flows PASS, as do presets, reports, recovery, tax and
navigation. Broader role-filter check fails at statusMenuGeometry185; exactsame
12second missing-popover failure exists in pre-release8d83CI47715188661. F029
remains OPEN; no unsupported runtime edit or weaker geometry assertion made.
Its four later CI steps are NOT RUN, so do not report entire CI green.

Finalad09 hosted APIs/receipts, health and migration checksums PASS. Read-only
preservation matches380753original rows with392fresh-QA additions. Detailed
backup comparison proves the single Office preference exception is only its
updated_at timestamp, all settings unchanged. All existing inventory/financial/
workorder values preserved.198excluded artifacts hash unchanged. Fifteen actual
browser PDFs are one page. Feature results are complete; broader CI limitation,
real GPS cadence and physical-device coverage remain clearly separated.

Late concurrent product handoff: the completed Purchasing8pxbottom-inset fix
and regression arrived while CI was running. User's push-everything scope includes
these two stable source paths. Root reviewed preserved diff and repeated the
normal viewport browser file:26/26PASS. No inventory-data code changes. This
keeps the finished other-chat fix intact rather than leaving part of it behind;
final deployment/read-only smoke follows.

Final shared-source handoff b2bda7c: successful deployed SHA/parity/readiness and
226–228checksums confirmed. Purchasing's scoped inset measured8.00003px in both
desktop panes; mobile389px has no horizontal overflow. Saved Service plans and
paid/partpaid invoice balances retested on final UI and real APIs, frozen issued
invoices/workorders and QA stock digests unchanged. F-LAYOUT02 hosted result
recorded. Normal26/26viewport regression passes with the concurrent fix intact.

Final read-only audit:380752original rows exact-match; backup field comparison
proves two exceptions contain only last-saved/heartbeat timestamps, not semantic
settings, credentials, stock or financial values.395newrows are QA-exclusive.
No restore/reset performed;198excluded artifacts unchanged. FullCI limitation
F029 remains explicit; current code re-run47753549453 was pending at checkpoint.
No additional runtime changes needed for these evidence updates.

## December6,2026 — status-menu resize fix (local only)

F029 is now fixed locally. Live4173 reproduction proved the cause: Active status
PATCH updates the job timestamp; the3second detail poll changed syncToken and
reset useWorkorderWorkLog's view, unmounting the open Select. Resize made this
timing visible; no generic dropdown/CSS change was needed. The canonical hook
now preserves same-record background views, locks only initial loading/writes,
invalidates old reads on writes, handles lost access through authoritative reads
and scopes displayed state to the current record/request.

Behavioral regressions are in normal test:unit:15/15PASS after exact old-hook RED
(4pass/7fail) and four denied-save review regressions RED(0pass/4fail). Independent
review found and rechecked the access/error and bounded-fixture cases. No test
expectation weakened. Unmodified role-filter suite PASS at320/390/768/1440 and
all four roles. Guarded final npmverify PASS4207unit/184DBskips,59units,backup/
performance/structure/syntax/build; explicit role suite adds13realDB checks.

Actual final production build on4173: labeled QA-STATUS-RESIZE workorder has
no parts/labor. Open menu persists1200desktop→389phone→1440desktop and through
automatic refresh; status selection saves and survives phone reload. Recorded
localbefore/after row hashes preserve1041pre-existing rows; one QA read marker
updates from viewing and23newrows are QA-exclusive. No existing inventory, stock
cost/custody or invoice changed. All prior untracked artifacts are preserved.

No commit/push/deploy per user request. Hosted staging still runs the previous
release; this task establishes local browser-width coverage, not physical phones
or hosted CI success. Logs: /tmp/status-menu-final-verify.log and
/tmp/status-menu-final-role-filters.log; F029 retains original hosted failures.


## December6,2026 — status menu deployed and tested on staging

User authorized release of the reviewed local fix. Commit437024ab is deployed
successfully as Railway63a50f14 in junior staging; readiness200. Release began
with a fresh private pg_dump (31,821,411bytes) and381152original row hashes over
258tables. No migration or inventory mutation is required for this frontend fix.

Signed-in live QA empty workorderf9dd30ed only: Active saved, reopened menu stayed
enabled/open across5935ms including the automatic3second detail poll. Options
fit1707desktop→467phone→389phone→1440desktop; menu stays open through resizing.
At389px document scroll width also389px. On hold survives phone reload; Waiting
for office survives desktop reload. No parts/labor selected or stock movement.
Private staging task retains screenshots and live-ui-evidence.json. This proves
hosted browser responsive behavior, not physical-device execution.

All381152original rows match the pre-release hashes;10newrows are exclusively
QA-owned. All86inventory/purchasing/custody-related tables (11991rows) are
identical, including no additions. No timestamp exceptions or restore needed.
Private preservation-result.json retains the read-only comparison.

Full CI47759969386 is running at this evidence checkpoint; latest final commit
CI remains a release gate, not an assumed success. The final result will be
retained with the release task evidence. Earlier local-only
and failed-CI entries above are historical and intentionally retained.


## December6,2026 — fresh both-approval-flow staging retest (test only)

Verified current e6befda deployed/healthy before and after guarded QA commands.
Fresh isolated company9d62026b (qa-fullflow-20261206b) keeps earlier inventory
outside every test write. Hosted HTTP runs both estimate→requiredcustomeraccept
or noapproval→workorderreservation→mechanicdone/managerclose→invoice paths.
Preset two laborhours and four parts, quotation prices and tax yield690.00net,
41.13tax,731.13total. Estimate/approval leave stock unchanged; exact PO tire
reservation and final installed custody/receipt costs verified. Anonymous payment
access returns401. These lifecycle transitions use real hosted HTTP endpoints;
the following controls, persistence and downloads are actual signed-in CUA tests.

Browser1440desktop and389phone: preset selector+Apply populates existing labor/
parts, saves/reloads with four mobile cards. Closed workorders are read-only with
Invoice total caption. Both Service plans saved/reloaded, available both widths,
and only the selected truck/customer's plan appears in new-workorder entry.
Required flow check300.00 leaves431.13; optional two checks300.00+431.13 paid
with0balance. Payer/method/reference visible, balances persist reload and public
invoice summary matches staff ledger. Phone document/page width389; preview365,
no horizontal overflow. Sixteen browser estimate/invoice/receipt/statement PDF
downloads across both widths/flows all valid and onepage; six representatives
rendered and independently inspected for layout.

Two presentation concerns are OPEN F030/F031: original invoice total still says
Amount due after payments, and line Amount includes tax beside pre-tax unit
prices/subtotal. Financial arithmetic/ledger are correct; documents can confuse
a reader. Testing request does not authorize a code fix. Recorded evidence and
next-action scope in FINDINGS. No all-clear wording claim.

Preservation after31,822,143byte fresh backup:381162original rows exact-match,
one preference.updated_at-only change, all semantic values retained. All11991
oldrows across86inventory-related tables unchanged;376newQA-exclusive additions.
Plans/payments leave QA stock and frozen issuedinvoice/closedjob unchanged.
Private staging-full-flows-retest-20261206 holds manifests, logs, preservation,
screenshots and PDFs. No physical-phone/real-card/GPS claim, code changes, commit,
push or deployment.


## December7,2026 — Office collection viewport fix
- F-20261207-LAYOUT01: authenticated staging baseline showed Workorders,
  Customers,Inspections and Units short cards; Inventory's four pages fit.
  Extended existing shared Office frame with bounded per-surface scrolling.
- Actual OfficeWorkspace browser baseline43cases/40fail; expanded final71/71
  (45Office+26Inventory), including empty/long queues, phone scroll, inspection
  detail finalcheck/return and create cancellation. Full npm run verify PASS:
  4252unit pass/184guardedskips,59units,5backup,13performance,structure/check/build.
  Logs /tmp/office-viewport-{red,final,verify}.log. Local CSS preview across all
  eight main Office navigation pages fits three desktop/tablet sizes; preview
  is not hosted deployment proof. Hosted verification follows authorized push.
- No inventory/business writes. Preserve baseline findings/journal changes and
  198artifact paths. Main chat assigned read-only Reports collapsing-summary
  plan; returned sticky receipt heading/KPI fade with natural chart scroll,
  correct desktop/phone scroll owners, reduced-motion and no scroll jumps.

December7 hosted follow-up — F-20261207-LAYOUT01 verified on062026f
Railway0aa45c98 SUCCESS. Fresh browser reload (no injected CSS): all8Office
navigation pages fit1440x900,1024x768,820x600 with5px bottom margin;24checks.
All8phone390x844 width checks pass, Reports native scroll verified. Desktop
viewport restored. No inventory/business writes; physical devices untested.
Hosted evidence lives outside repo in office-viewport-20261207 task folder.
Commit/push and runtime deployment verified; full GitHubCI remains in progress
at this checkpoint. Reports collapsing-summary remains a separate plan only.


## December7 — Visible-screen correction for viewport test evidence
- F-20261207-TESTVIEW01: user's Customers screenshot revealed an emulated
  viewport larger than visible native test window. Previous DOM-only bottom
  checks did not validate native clipping. Product geometry assertions remain
  valid for their synthetic viewport; native visual claim was too broad.
- Opened clean staging context with viewport:null, closed old emulated staging
  tab only, kept localhost/other tabs. All8Office pages verified at native size;
  loaded Customers has visible bottom/radii,4.33pxouter/21.44pxinner bottom gaps.
  Left clean Customers window in front. No app code/inventory/Git/deploy changes.


## December7,2026 — Reports summary shrinks into receipt-reading context

F-20261207-REPORTS01 fixed locally, not deployed. User refinements incorporated:
one shared summary keeps exact amount/currency and all4metriclabels/values in
expanded and compact sizes; Receipt details sits below compact summary; receipt
columns stick below that title. No hidden-summary blank slot: overlay occupies
zero flow height, so charts flow directly into the receipt section. Sticky offsets
follow observed heights, not hard-coded numbers. Chart/data/route/filter/export
owners reused; no new API/data/inventory truth. Oneperiod dot and separate currency
values remain honest. Full charts remain mounted and keyboard/reducedmotion handled.

Normal Reports browser files27/27PASS including RED/GREEN for each defect; test
command node --test frontend/src/features/reports/reports-workspace{.browser,.behavior}.test.js.
Full npm run verify4256unitPASS/184guardedDBskips,59units,5backup,13performance,
structure/syntax/buildPASS. Private same-component Chromium/WebKit5/5 each and
final phone WebKit render inspected. Live4173 final desktop1622px: no reserved
blankgap (52.54px normal section spacing), same2174.00/9/2/0 data, title/column
stack aligns within0.06px; Summary/scope/filters retained. Earlier389phone geometry
fits; IAB phone screenshots inconsistent, so component-engine rendering evidence
is distinguished from live DOM/pinning evidence and physical devices.

Independent source reviewPASS final4pathfreeze. Existing document edits and all
baseline untracked files preserved. No inventory writes, commit, push or deploy.
Private evidence: reports-compact-summary-20261207 task; final live header JPEG,
WebKit phone PNG, live-final.json, review-freeze.json and /tmp/reports-unified-* logs.

## December 7, 2026 — Daily purchase interactions and November QA month

Local4173 only. See F-20261207-REPORTDAY01 and REPORTDAYQA01 for dated evidence.
Approved dailyline feature completed: exact hover/tap/keyboard amounts, same full/
compact series, selectedday receipt-only read, clear, scoped export, null gaps for
unknowncost and zero only for no receipts. Parent scope/total/chart remain. Day
selection is transient, reload restores parent period. Longer than45days retains
existing weekly/monthly grouping. All3reviewfindings fixed with RED/GREEN coverage.
Full verify4268unitPASS/184DBskips,59units/5backup/13performance/build;2additional
compactselection tests1440/390PASS; independent final8pathreviewPASS24tests.
Live desktop1422/phone390 selectedday/clear and exactamounts verified; in-app phone
image mismatch is recorded separately from liveDOM/automatedmobileengine evidence.

User-authorized synthetic November1–30 fullmonth lives in separate QA Only —
November 2026 Purchase Reports company:26deliveries/78lines,2shops/3vendors,
20activitydates/10quietdays, knownUSD18116.16 plus unknown-cost examples. Canonical
POworkflow used, received_at backdates explicitly synthetic newfixtureonly. Root
snapshotcomparison1066oldrowsunchanged/1109newexclusivelyQA. No existing inventory,
commit,push,deploy. Signed-in QA report tab retained for usertesting.

Latest request is PLAN ONLY: compare daily bars with histogram and replace supplier
bars with pie/doughnut. Current tested dailydata and supplier currency totals can
be reused. No bar/doughnut design implemented or dataset changed for that request.

## December 7, 2026 — Daily bars and supplier doughnut implemented locally

The subsequent user approval replaces the PLAN ONLY note above. See
F-20261207-REPORTBARS01: purchase daily/compactbars reuse the same data and receipt
filtercallback, supplierdoughnut slices/legend reuse existing supplierfilter. Exact
amounts/share, topfive+Others expansion, zero/unknown and one-supplier states covered.
No backend/schema/state/ledger additions; other stock/pricehistory linecharts remain.
Local4173 live1422desktop/390phone NovemberQA Chino/Pomona verified supplier+day
filters, clear, compact30bar parity, sticky receipt labels and unknownNov17costs.
Full verify4276unitPASS/184DBskips,59units/5backup/13performance/build; focused54/54,
independent frozen7pathreviewPASS17tests. Snapshot2175oldrows unchanged/zeroadditions.
No new seed, existinginventory change, commit,push or deploy. Native mobile devices
not exercised; responsive browser interaction/geometry and automatedtouch tests used.

## December 7, 2026 — Reports staging delivery preflight

User authorized committing/pushing all pending product changes and staging deploy,
then live desktop/mobile chart/filter checks preserving inventory. Exact12 product
source/test/docs paths selected; local artifacts and credentials remain excluded.
F-20261207-REPORTFILTER01 caught and fixed before delivery: expensive-report day and
supplier selections retain minimum-price scope through receipt reads/exports.
Two distinct RED/GREEN interaction tests and independent review2UI+31API/domainPASS.
Railway staging identity independently confirmed; baseline read-only snapshot spans
258tables/381544existingrows. Existing DEMO Shop workflow receipts will be used;
November QA month remains local, and no hosted import/stock seed is authorized here.

## December 7, 2026 — Staging daily bars, doughnut and receipt filters verified

Delivered12productpaths as870d94b; exactorigin/stagingparity and Railway deployment
491a8474-e57d-462e-b79c-2099b02c5d8d SUCCESS/ready verified. See REPORTBARS01,
REPORTDAY01 and REPORTFILTER01 hostedaddenda in FINDINGS. Existing staging DEMO QA
receipts reused in30dayNov8–Dec7 window, not the local November fixture; no imports.
Desktop1707/mobile389: full+compact30bars, supplier slice/legend filters and clear,
combinedday/supplier results, quietdayempty states, boundedamounttooltip and sticky
receiptlabels verified. All2174.00 reconciles supplier1998.00+176.00; expensive100USD
cutoff keeps2tirelines/720.00 throughsupplier/day and realCSVdownload. Fullverify4278
PASS/184DBskips,59units,5backup,13performance/build; independentreview passed.
Stagingread-onlysnapshot381544oldrows/258tables unchanged; no inventory/datawrites.
CI results and final docs-only release parity tracked in private execution record;
this journal distinguishes committed code, deployed runtime and actual signed-in
UI evidence. Final audit commit is documentation only and does not alter testedcode.

## December 7, 2026 — Delivery CI harness corrections

After successful hosted Reports checks, two GitHub failures were investigated rather
than callingCIgreen. CIREPORT01 is a stale CSSgrid-string assertion after the earlier
Officeflexlayout change: actual edge/sidebar checks now cover the same userinvariant.
CIREPORT02 is a globalquerytext concurrencyprobe missing an indirect policylockqueue;
exact backend/blocker-chain proof retains directrowlock and queuedwriter scenarios
with the same3seconddeadline. Taskqueuefile runs after otherparallelfixtures; a
private source-lock-bypass fault is rejected by its directcase. Both originalfailures
reproduced RED; fourroleUI GREEN and inventoryworkflow74+4=78GREEN. Only three QA
harness/testfiles changed; Office
and inventory product owners remain untouched. GitHubfinal status is retained with
release IDs and evidence in reports-staging-delivery-20261207 execution record.
Final local gate for the QA-only follow-up:4278unitPASS/185guardedDBskips plus59units,
5backup,13performance/build; both actualCI suites exercised (fourroleflows,78inventory
cases withoutskips). Independentreview passed allthreeharness paths. Reports code
hashes remain unchanged; follow-up deployment needs only parity/ready and a Reports
smoke check, with full earlierdesktop/mobile evidence retained.

## 2026-12-07 — Staging minimized report bar follow-up
Environment e70c936 staging, read-only existing DEMO Chino receipts. Userreported
missing minimizedtopbar; sameSHA was deployed but native1509x1140 short9rowreport
maxscroll could not reach receipt-position trigger (F-20261207-REPORTCOMPACT02).
Requested behavior: expandedtotal/details become pinned summary as metricsleave
view even with shortlist, same bars/filters, receipt title and columnsbelow.
Local10browserregressions pass after realRED; staging remainsunverified for this
follow-up until deployment. CI revealed separatetestexpectation issue
F-20261207-CIREPORT03; do not alter service-arrival productlocking or inventory.

Independent review found F-20261207-REPORTCOMPACT03 keyboardfocus edge while
summarypins over scrollingchartcontent. Generalized existingfocusreveal covers
fullchart and receiptlinks; samecompact/receiptheadercontrols remainpinned.
Bothwidths realRED→GREEN; all51Reports tests pass. Finalfullverify and independent
re-review before commit/deployment.

## 2026-12-07 — Minimized report follow-up verified on staging
Deployed ecb1eeb, Railwaycdd25d0aSUCCESS. F-REPORTCOMPACT02/03 nowverifiedfixed:
same native1509x1140shortlist pins summarywherebeforehidden;30samebars bothsizes.
DesktopdoughnutsliceRegional1receipt176.00; actual389phoneFleet+Dec6filters8/1998,
compactNov23tapemptyandclearworks; titlebelow144pxsummary, nohorizontaloverflow.
NormalSummaryreturnworks; final53Reportsbrowserchecks and independent6targeted
checksPASS, fullverify4282PASS185guardedDBskips +59units5backup13perf/buildPASS.
Existing381544rows unchanged on followuphashcheck. No stagingbusinessdatawrites.
CI remains separatelytracked in private deliveryexecutionrecord; docs-only followup
changes no app/testsource and requires no syntheticrecords or inventorymutation.

## December 7, 2026 — Monthly engine-oil reporting audit on staging
Mode DIAGNOSE: user asked to test more reports, not implement or redeploy. Signed-in
junior-staging release a9a46f9, existing DEMO Chino records; read-only reporting.
Rolling Nov8–Dec7 and calendar Dec1–31: DEMO-OIL stock issues5gal/available15gal;
part evidence2workorders×2.5gal December6 11:49PM LA. Highestparts cost57.50USD,
2×28.75 reconciles. Daily jobs shows2December6 and zero others; December5drilldown
empty. Selecting part opens evidence; selecting day drops part and opens8all-part
rows. No part selector in Stock Filters. F-20261207-REPORTUSAGE01 records missing
per-part dailyquantity chart and combined part/day selection. Jobs is current
intended chart metric; it cannot answer gallons/day. Future days mean no recorded
activity, not a completed-month forecast.
Actual CSV downloaded and inspected:19rows, currentstock fields; missing5galusage,
period metadata andusagecost/trend (F-20261207-REPORTUSAGEEXPORT01). Ask realoil
question blocked by providerauthentication (existingF-20261130-005), no keyprobe or
envchanges. Source schema supports only purchase/price intents; liveusageinterpreter
untested. Askerror also remains visible after returning to manualReports.
No app/source changes, seed/import/stockwrites, commit/push/deploy. Findings/journal
only updated. Testmonth is existingdemoactivity, not newlyfabricated transactions.

## December 7, 2026 — Broad Ask reporting plan and live capability audit
User requested TEST THEN PLAN, not implementation. Three actual staging Ask
questions (DEF received/used byyard, truckrepaircostranking, truckDEFfillcounts)
all blocked by provider-authentication message. Providerkey fix is prerequisite,
not fullfeaturedelivery: sourceonly fourpurchase/priceintents, oneentityfilterkind,
truck rejection and15second synchronousinterpretation. Existing27focusedtestsPASS.
Readonly repeatableread QA scope includes demoChino/Pomona only: Chino3posted
deliveries9lines,6consumedaggregateusages all vehiclelinked,2completedvehicleWOs,
2currentvehicleinvoices; Pomona no nativepurchases/workorders/aggregateuses. NoDEF
catalogmatches here; do not generalize torealcompanies.1knowninternalcost laborrate
and1sellingrate exist, notcompletejobcostproof. No explicitphysicalfill-eventstore.
Recorded F-20261207-ASKCAP01/DEFFILLEVENT01 and retained priorusage/export/authissues.
Full reusablebuildplan docs/specs/ASK_REPORTS_DATA_ASSISTANT_PLAN.md covers source
ownership, clarifications, metricdimensions, jobs/conversation, fullreportpage,
refillcapture/singlestockposting, costversuscharges, scope/coverage/exportstresstests.
Planonly: noappcode, envchange, import/seed, stockwrites, commit/push/deploy.
Corrected previous auditentryplacement in FINDINGS title/open-section, retaining
all issue/historytext. Newcapabilities remainproposed until individuallyverified.

## December 7, 2026 — Full staff Ask product specification
User requested a complete PLAN for customreports and a simpleappchatbot. Expanded
the same canonical docs/specs/ASK_REPORTS_DATA_ASSISTANT_PLAN.md rather than
creating competingplans. Newsections10–20 cover automatichelp/record/report routing,
sharedrightpanel/fullworkspace/phone UI, fullmetriccapabilitycatalog, curatedversioned
producthelp, conversation/run/toolcontracts, read-onlystaffpermissions, operational
reliability/budgets, buildpackages/releasegates and goldenjourneys/definitionofdone.
Freshliveapphelpquestion estimate->optionalapproval->workorder->invoice stillblocked
by providerauth. Existingmechanicchat inspected: humanworkorder audience and
part-requestcreation mean it cannot serve as generalread-onlyAskexecution. Retain
F-20261130-005; newF-20261207-ASKHELP01 recordsmissinghelplayer/conversationpath.
Producthelp knowledge must be curated/versioned, not rawAGENTS/findings/internalnotes.
ExistingUIanddomainservices are reusecandidates; automaticbusinessactions, customer
portalchat, voice, arbitrarySQL and dataimports remain outside this staffreadscope.
No appcode, envchanges, humanmessages, inventorychanges, commit/push/deploy.

## December 8, 2026 — Ask appearance preview
User requested how the buildplan would look. Created a conversation-only interactive
design preview outside the product repository: Apphelp, clarification, report and
phone states. Quantities/costs explicitly exampledata, not imported transactions.
Checked4chartpayloads and localmockinteractions: yardfilter, Receivedclarification,
apphelp andphone report/back (388px width/content). Fullconcept in Askplansection21.
No new stagingcheck claimed, and no appcode, inventory, commit/push/deploy changes.

## December 8, 2026 — Ask local implementation in progress
Authorized staff Ask build, no commit/push/deploy. Existing localhost4173 uses
loopback isolated demo database (not the repository .env default database).
Live baseline: selected current QA Chino; ordinary December purchases empty;
Ask app-help question returns provider-authentication configuration error. Fresh
server-module provider probe confirms REPORT_ASK_NOT_CONFIGURED. User requested
opening local .env to replace key; opened in TextEdit without displaying secrets.
No provider recovery verified yet. Deterministic curated help must remain available.
Assistant migration229 replayed twice on two new disposable local databases only.
Global launcher browser fixture passes desktop1440 and phone390: opens/closes,
restores focus, retains unsubmitted repair input, dialog within viewport. This is
fixture evidence, not a live client/API/provider acceptance claim. Existing
inventory and business rows snapshotted privately before changes; final comparison
pending. Work continues on real routes, durable runs, scoped analytics and exports.
Local provider recheck after user saved .env: interpretAsk called the real configured
OpenAI endpoint and returned HTTP200 with a schema-valid daily purchase report
plan for Dec1–8. Credentials were never printed. This verifies the saved local
key only; current running app process has not yet been reloaded and staging key
status is unchanged/unverified. Continue real localhost client/API acceptance.

## December 8, 2026 — Ask local vertical verification
Environment: localhost4173, current loopback QA/demo database preserved. User
replaced the local OpenAI key; real provider HTTP200 and signed-in UI verified.
No staging deployment, commit or push. Findings: F-20261208-ASKBUILD01.

Implemented and checked: shared staff Ask panel and Reports workspace, personal
conversation history, scoped context, durable leased runs, cancellation/retry,
structured report planning, generic clarification replies and entity choices,
fixed saved-report Refresh/chart actions, snapshot CSV/PDF and curated app help.
The published registry contains15 metrics for receipts, actual usage/known part
cost, current stock, workorders/turnaround, inspections/plans and invoice/payment
summaries. Unsupported measures are not advertised as available. Current record
lookup is saved-workorder status; general arbitrary-record chat, complete repair
cost, physical fill-event counts and the entire future metric catalog are not
implemented by this local slice. Missing data is not synthesized as zero.

Fresh real UI checks, desktop DOM1600x1000 and phone390x844 (responsive browser,
not physical-device proof): apphelp for approval-free estimates, month/day chart
reports, exact-day mobile tap/back, same-day all-yard followup, generic quantity
versus money clarification, saved history, global desktop/phone Ask panels and
CSV/PDF downloads. No horizontal document overflow at390px. Desktop dialog760px;
phone dialog390px. Browser regression suites also cover320px, keyboard focus,
company switches/draft isolation, stale async responses and stored scope filters.

Independently reconciled live November received-value report: Chino8323.97USD,
Pomona9792.19USD, known subtotal18116.16USD,5 rows with unknown/incomplete cost.
Nov1 exact-day action preserves company/yard/currency and returns1182.02USD.
The previously failing same-day followup now keepsNov1 and expands only to both
freshly authorized yards. Generic clarification plus 'Money in USD' retains the
original November/all-yard request. Scope chips show the latest validated plan.
Plain-language clarifications contain no internal metric identifiers.

Monthly and day PDF downloads each contain1 page; extracted PDF/CSV values and
scope match the saved report (monthly Chino8323.97USD), no orphan source page.
Live unsupported physical-fill count and complete parts/labor/vendor repair-cost
questions now return short explicit unavailable messages with supported alternatives.
Supported quantity wording remains eligible; no fill count is replaced by job count.

Regression evidence includes RED->GREEN for replay disclosure, lookup revocation
and old-choice expiry, report/series scope, cross-yardA6+6>B10 ranking, history/retry
causality, latest period versus original period, generic clarification context,
company/draft isolation, old-report selection, mobile Ask entry and compact rail,
receipt rounding, missing-cost subtotals, PDF orphan layout and readable wording.
Normal npm test:ask:db creates a strictly named fresh loopback test database,
replays immutable migrations twice, runs8 database tests and drops only that DB.
Final frozen full verification result is recorded below when complete.

Preservation:2175 pre-existing business rows compare byte-for-byte by primary-key
and canonical JSON hash; zero changes/deletions/additions in original business
tables. Only2 additive schema_migrations rows were added for229/230. New assistant
conversations/runs/messages are separate tables. Private database backup retained.

Final frozen verification complete, source42819a537406efd3e1f878e3f36f24db503d28d9d4eea0f6eada8f3cf0fd3540:
`npm run verify` EXIT0: standard unit4338pass/190opt-in skipped,4528total;
separate units59pass; structure, backup/performance, syntax and production build
passed. `npm run test:ask:db` EXIT0,8pass with fresh migration replay. Independent
review PASS and `git diff --check` PASS. Latest UI browser10pass; root global/rail
suite9pass; current tests are discovered by normal unit runner. Final negative
source guards retested live after restart. Final private preservation comparison
again2175unchanged/0changed, original tables onlyschema_migrations+2. Cleaned only
2agent-created disposable test databases. Existing inventory remains untouched.
F-20261208-ASKBUILD01 moved to FIXED HISTORY for localhost only; older staging and
broader coverage findings remain open with explicit local implementation updates.
No commit/push/deploy. Localhost4173 remains running with reviewed source and the
original demo database override, rather than switching to the .env default DB.

## December8,2026 — Ask staging delivery and first live checks
User authorized all product/docs commits, origin/staging push and staging deploy;
production unchanged. Committed c494c5b, fe6a846 whitespace-only test cleanup, then
8394101 real Ask/Reports CI adaptation. Remote SHA parity and Railway SUCCESS for
8394101 verified; live/ready200 and unauthenticated Ask401. Staging configured
provider HTTP200 valid structured plan; no environment changes needed.
Private predeploy PostgreSQL backup31.86MB and inventory snapshot84tables/18873rows
captured before push. Postdeploy table counts/content digests all match exactly.
Actual signed-in staging desktop1920x1200 apphelp for approval-free estimates PASS;
real provider received-purchase daily report2174USD/9receiptlines onDecember6
matches independent read-only SQL. First PDF attempt FAIL500: missing /app/.tmp.
F-20261208-ASKPDF01 records local parent-recreation fix and RED/GREEN regression;
remote PDF retest pending. F-20261208-PRESETCI01 records hosted test focus timing
failure and test-only synchronization; quantity assertions retained, local full
preset command passes, original local failure not reproduced. Neither local proof
is labeled staging/hosted-CI success. Existing inventory remains untouched.

December8 staging followup onb616621: same original purchase run651cdf12 now
downloads PDFs desktop1920x1200 and responsive389x844,2174USD and one Letterpage.
Oil custom question clarified engineoil ambiguity; exact DEMO-OIL answer5gal
matches independent actualusage query. All-yard followup changes scope to both
DEMO shops; tappingDec6 produces a new scoped report. History reload retains
conversation/reports. Mobile invoicepayment apphelp has sources. CSV2174 verified;
oilPDF5gal/1page verified. No inventorywrites; repeat84tables/18873rows digests
unchanged. F-ASKPDF01 moved to FIXED HISTORY. Mobile Refreshlabel squeezed into
3lines; F-ASKMOBILE01 CSS+browserregression REDoldgeometry/GREEN14 currenttests,
hosted visual retest pending. Presetstep onCI48204486025 passed; fullCIpending.

Staging74ccd00 Railway5c45078e SUCCESS, actual389px header actions now below
full heading/scope, Refresh intact, no pageoverflow; original PDF still downloads.
Exportlink height35.625px prompted ASKMOBILE01 touchfollowup min44px, same mobile
CSS/behavioraltest only; RED/GREEN11 confirms all3controls. Hosted followup pending.
Both additive Ask migrations229/230 match staging migration ledger checksums.

December8 final staging Ask check, a2ecec4 (Railwaya19c8191 SUCCESS): fresh mobile
389x844 purchase report60899f9f matches2174USD/December, daytapnewrun7a34f448
correctly filtersDecember6 with same2174. Report actions below fullscope and all
three controls44px, pageWidth389. MobilePDF and finaldesktop1920x1200 PDF download
successfully. F-ASKMOBILE01 now FIXED HISTORY, regressionRED/GREEN retained.
F-PRESETCI01 now FIXED HISTORY for actual hosted presetstep pass onb616621;
full latestCI stillpending and tracked in release evidence, not claimed green.
Staging existing inventory untouched throughout; final contentdigest comparison
required before completion. No changes to production, taxconfiguration or stock.

Final docs-only739fba4 deployed SUCCESS. CI48205984134 failed customerportal
estimatePDF download15s timeout; F-PORTALCI01 investigating independently from
AskPDF (live downloads passed). b616621 fullCIpassed, a2ecec4 sameportalstep passed.
Old F-20261130-005 invalid-providerkey moved to FIXED HISTORY based on current
real staging provider200 and authenticated reports, with no credential changes.

F-PORTALCI01 normal guarded disposable integration passes34tests/bothapproval
scenarios/8PDFs; hosted timeoutnotreproduced. No product/test change justified.
739fba4 failed job rerun; full74ccd00CI48205161337 SUCCESS. FinalCodea2ecec4
CI48205605753 stillrunning withoutfailure. Remaining CI outcomes kept in private
release task evidence; no blanket timeout increase or weakened assertions.

## December8 — Complete Ask coverage authorized, local build
F-ASKCOMPLETE01 records requested expansion separately from deployedbb230d4.
Threeboundedteamtracks ownrecord/help, cost/history, and fluidfills; rootintegrates
contracts/UI/readers/testing. Initiallocaltabwasstale; freshreloadshows current
Askbaselinehelpworks. Sourcecode gaps separatelyaudited beforechanges. Existing
demo DB overrideconfirmedwithactivePID1002, privatebackup+259table/1955rowbaseline
captured beforeadditivemigrations. No existingbusinesswrites. DisposableAskDB21/21
passed afternewreaderfixtures; fullschema233/relatedlookup work stillinprogress.
No productionchange, imports, commits/push/deploy inthis build.

December8 expanded Ask local final checks: F-ASKCOMPLETE01/F-ASKREVIEW01 cover
scoped record families, explicit workflow help, comparisons, calendar grains,
reviewed product groups, recorded fills and reviewed actual repair evidence.
Independent review drove source authorization, duplicate-cost, stale-attestation,
Odoo lifecycle, choice replay and context-reference corrections with RED/GREEN.
F-ASKKEYBOARD01 records test direct-focus mistake; genuine grid navigation and
independent actualTab entry pass; no speculative product focus workaround retained.
Current real localhost4173 same preserved demo DB: OpenAI purchase8323.97Chino,
18116.16bothyards with5unknown source costs disclosed, correct November/October
comparison,1440x900/390x844 no page overflow. CSV and1/2pageLetterPDFs downloaded
and rendered with readable values. Saved part lookup/history/refresh and exact
Stock source21gal, Office reporting group readonly verified; originalpartnotedited.
Current QAOnly role correctly denies other DEMO company scope. Fresh disposable
production app verifies customer/vehicle/record privacy and first-touch/mouse part
source, fill stock conservation, classification replay, actualcost review/reload,
and approval-required/free estimate/invoice/PDF flows. Fullverify4412pass/200guarded
skips and29AskDBpassed before latest offlinehelp43+ReportsPASS; final rerunpending.
Baseline correction:9ephemeral auth_session rows were included in initial1955;
one session renewed timestamps, all1946non-session rows/258tables and196existing
artifact files unchanged. No stockwrites/imports/stagingdeploy/commit/push.

December8 closure: F-ASKCOMPLETE01, F-ASKREVIEW01 and F-ASKKEYBOARD01 are now
FIXED HISTORY for local verification. Final frozen97-path d7f816c5 source passes
npm run verify:4415unit checks/200guarded skips, units60, backup5, performance13,
syntax/build; freshAskDB29/29zero skips. Both independent reviewers PASS. Last
known-process offline-help correction passes Reports fullbrowser and focused43;
both approval/free customerportal flows and PDFs pass. Original saved comparison
refreshed after final cold backend restart returns18116.16USD with both yards.
Full final business/artifact preservation checks pass; auth session renewal is
separately classified, not hidden as a business-data match. No staged changes,
commits, pushes or deployments. Odoo connection/import and missing historical
facts remain separate existing concerns. Runtime localhost4173 retains configured
integrations but unrelated scheduled workers are paused during preserved-data QA.

December8–9 Ask report UI refinement (F-20261208-ASKUI01): current localhost
comparison showed repeated title/date/chart sections and all methodology text.
Requested answer-first layout with supporting disclosure, preserving source facts.
Local implementation now shows KPIs and one primary chart; rows/morecharts/data
notes are native keyboard disclosures. Known/Unknown and structured partial-data
labels remain visible. Record searches retain immediate rows AND coverage notices
(the latter has a separate reproduced RED/GREEN guard).26focused browser checks
pass at1440/390/320, chart originalindices retained, selected cohort prioritized;
build and contrast/44px checks pass. Live and independent final verification pending.
No stock, API, report definition/export changes, commit/push/deploy.

December9 Ask UI closure F-20261208-ASKUI01: fixed locally.27focused browser tests,
build, independent review and prior canonical Reports API/browser pass. Source-
evidence warnings stay visible; normal notes/rawrows/extra charts are progressive
disclosures. Real390x844/1440x900 views have one main chart and no horizontal
overflow. Mobile exported actions share one44px row after scoped legacy CSS fix
with true stylesheet RED/GREEN. Live saved/provider report18116.16USD, chart
Chino drilldown8323.97, keyboard2rowdetails/Aboutnotes and CSV/PDF downloads work.
Original289 excluded files and1946persistentrows/258tables unchanged. No backend,
report/export data, inventory, env, commit/push/deploy changes; staging not claimed.

December9 staging Ask release (in progress): df765e5 pushed origin/staging with
exact SHA parity; Railway f25c346d-e7de-4c7a-b32c-f8d741291a35 SUCCESS, ready200,
new asset index-DaVHrrMg.js. Migrations231-234 checksums match. Private PostgreSQL
backup and 89table/18828row inventory baseline retained; disposable restore and
two migration runs preserve all rows under confirmed UTC session defaults.
Preflight npm run verify4422pass/200guardedskip plus29AskDB pass. Authenticated
DEMOoffice QAcompany Chino December purchases2174USD matches read-only source.
Desktop1440x900 and phone391x844 fit page, one primary chart, closed details/notes;
keyboard Viewdetails and About expose intact facts. Day tap creates Dec6 scoped
report with2174USD; mobile Viewreport opens generated follow-up. Desktop/mobile
CSV and1pagePDF downloaded with correct2174.00, dates, currency and source notes.
Saved conversation/history recovered after reload; refresh creates fresh report.
CI repair-cost correction overflow28px on Linux blocks release completion,
F-20261209-ASKRELEASECI01. No conclusion that staging inventory is unchanged until
final after-test hash comparison. No production/environment settings changed.

December9 release follow-up local regression fixes: Linux repair-cost fieldset
intrinsic minimum width reproduced390px overflow, fixed by panel-scoped min-width0;
Linux and macOS full390/1440 regression+13DB pass. Current-location clarification
was reproduced route-to-worker;33AskDB/45focused cases now pass for deictic refs,
demonstrative shop names, stale lookup recovery and mixed-name clarification.
Unknown/ambiguous names remain unresolved rather than guessed. Current refers to
visible latest validated cohort. Original deployment full role-filters CI passed;
ask-entry failed only the Linux overflow. New combined build/CI/hosted recheck
pending. Existinginventory18828rows/89tables and198excludedentries unchanged.

December9 hosted follow-up a6a5139: deployment699f6dfc SUCCESS/ready200, fresh
index-SttbNmAr asset. Original persisted failed conversation recovered by exact
"Use the current selected location" reply. Exact "this Chino shop" fullmonth
prompt also passes with Dec1-31 Chino2174USD, supplier176+1998. Keyboarddetails/
Morecharts/About, desktop1440x900 and phone391x844, CSV and1pagePDF allverified;
actual downloaded files contain2174.00,176.00,1998.00,Dec6 and intactnotes.
Phone secondarychart correctly produces Fleet1998USD Dec6. Existing89tables/
18828inventoryrows unchanged; no inventory writes. CI48375402396 stillrunning,
localfullverify4422pass/200guardedskip, AskDB33/33, focused45/45 and repaircost
Linux/macOS regression pass. Do not interpret pending CI as passed.

December9 release verification closure: code commit a6a5139 workflow48375402396
SUCCESS, bothjobs including repair-cost browser. Initial Ask job timed out before
build/tests while apt+browser setup consumed9m30s; one same-SHA exact-job rerun
passed. Role-filters succeeded initially. Both release findings now retained in
FIXED HISTORY with RED/GREEN and hosted scope boundaries. All requested desktop/
mobile chart actions, details and downloads verified against real staging QAdata,
with no inventory writes and exact before/after89table18828row match. Final notes
are documentation only; deployed source assets are unchanged by this closure.

December9 Ask full-chat redesign requested (F-20261209-ASKCHATUI01). Current staging
81d3b4d authenticated1519x1139: history expands above messages; Reports wrapper
1065px high versus Ask500px, composer ends near666px. History opens saved chat
and1998USD supplier report successfully. Design decision: reuse existing Ask
state/API and report renderer; desktop history rail with Newconversation, readable
chat column and bottom composer. Phone/tablet use existing accessible modal for
history and conversation/report views. This is requested local design, not a
verified implementation or staging deployment. Preserve inventory and existingfiles.

December9 Ask chat local review: persistent desktop history and full-height empty
chat work; phone390 empty composerbottom758 sits above fixed nav786. Opening the
same real14-message saved conversation expands page2891px/composer2804; this is
not fixed yet. Root Office element has min-height100dvh only, causing indefinite
percentage-height growth through the Ask-only descendants. Added long-data case
to the required gate; scoped height fix escalated to a separate owner. Report
history18116.16USD/partialnotes remains accessible. No inventory writes or restart.

December9 Ask fullchat local closure (F-20261209-ASKCHATUI01): desktop left history,
Newconversation, centered readable chat and bottom composer verified at1440x900;
phone390x844 historydrawer/Escape/focus, directNew,14-message savedchat with page
height844/transcriptscroll2276/composerbottom758 above nav786. Report closes and
reopens; fullmonth18116.16USD plusChinotap8323.97 andpartialnotes stay correct.
Actual CSV/PDFdownloads on bothlayouts contain expectedvalues/date and1pagePDF.
Newchat/apphelp viaEnter and sharedglobalassistant work. Reports tab restores
nativephone document scroll; no blanket change to inventory pages. Fullverify4439
unitPASS/200guardedskips +60units/5backup/13perf/syntax/build;94focusedAsk/Reports,
14shell layout,21finalworkspace keyboard/IME/manual-scroll checks pass. Independent
reviewfound no substantive defect. Original95inventorytables1501rows and196files
preserved. Localfrontendservedbyexisting4173process; no serverrestart, backend,
commit/push/deploy. Responsivebrowser evidence, not physicalphonekeyboard proof.

December9 Ask history simplification requested (F-20261209-ASKHISTORYMIN01): live
local drawer confirms bottom Newconversation is a saved default-title record,
not the create action. Keep that record as Untitledchat in UI, top create action
fixed above independently scrolling single-line quiet history rows. No dedupe or
record deletion; all prior uncommitted fullchat work preserved. Four browser
regressions fail against prior layout; local recheck/build pending.

December9 Ask history local closure F-20261209-ASKHISTORYMIN01: smaller14px
single-line quiet rows preserve full accessible question/hover title.44px target
height retained. Newconversation remains separate above scrolling list. Default
saved record shows Untitledchat; real selection reopens original ID and new-action
clears local chat without deleting data. Four behavioral RED cases now GREEN;
51Ask/globalassistant checks and build pass.50-row desktop/phone fixtures verify
top action pinning, actual1440x900/390x844 list/render/selection checks pass. HIG
contrast5.7 andtarget44 pass. Existing uncommitted fullchat work preserved; no
inventory/data/backend/server restart or Git/deployment changes.


2026-12-09 — Ask history hover reveal, F-20261209-ASKHISTORYHOVER01.
Requested: long titles gently move left and back on hover, preserving minimal
single-line history. Baseline live localhost4173: static ellipsis. Implemented
local overflow measurement on mouse-enter/focus, CSS pan with end pauses and
reset, stationary short titles and reduced-motion fallback. No timers/observers,
dependencies or backend changes. Two behavioral RED tests now GREEN;53 Ask tests
pass, final6 history cases pass and build passes. Live desktop1440 and phone390
keyboard reveal/fit verified; hover/reversal/reset automated because CUA has no
hover API. Final served build refreshed and reveal confirmed. No business data
writes or Git/deployment actions; all previous uncommitted work retained.


2026-12-09 — F-20261209-ASKHISTORYSPEED01: user requests quicker hover title
movement. Replaced proportional end pauses with150ms initial delay and roughly
90px/second back-and-forth movement. Both responsive speed regressions RED before
fix;27 Ask workspace browser cases GREEN and build PASS. Refreshed localhost4173
shows150ms delay. Reduced motion, reset and short-title checks retained. Only
local UI timing/tests/docs changed; existing work and inventory preserved.


2026-12-09 — Ask chat staging release and full regression in progress.
Product9file commit f21a41e pushed origin/staging exactparity; Railway e67941a7
SUCCESS/ready200 serves index-CmVPjMmr. Fullverify4447pass200guardedskip,60units,
5backup13performance/build; Ask DB33pass; independent source reviewPASS.
Live QA DEMOoffice: app help; purchase supplier/day2174USD (1998+176) source SQL
match; chartselection1998USD Dec6; clarification then allauthorizedyards;
DEMO-OIL20galreceived5galused; partlookup->actualstock; truckdirectory and
DEMO-101closedWOservicehistory; financial1462.26charges1031.13paid431.13due;
phone391x844nooverflow/composer757px; history14px44pxtarget150msreveal;
cancel/retry; desktop/mobileCSV andsinglepagePDF. Stockbaseline89tables18828rows.
Discovered F-ASKFOLLOWUP01 andF-ASKREPAIRTYPE01 have localRED/GREENfixes under
review. CI F-ASKCHATCI01 olddesktopHistoryexpectation updated, fullReportsDB/UI
rerunpending. Broader request 'any report' remains gapF-ASKCOVERAGE01; missing
engineoilfamilyassignment is reported honestly, exactpartworks. No stock writes.

Follow-up preflight: independent sixfile source review PASS; fullverify4447pass
201guardedskip plus60units/syntax/build; all35 AskDB tests ran/passed on disposable
loopback; completeReportsAPI/browserregressionPASS after desktopHistory update.
Staging interim hashcomparison89tables18828rowsexactlyunchanged. Next push bounded
followup and retest original supplier/date and truckrepair requests on hosted SHA.

0615079 hosted: originaltruckrepair question nowruns partialdata report665.50USD
knownparts across2trucks; incompletefulltotal/labor/vendorunknownretained. Mobile
391x844 nooverflow andvalid2pagePDF (secondpage300words, notblank). Same supplier
wording passedonce1998USDDec6, thenfailedonrepeat. Realproviderdiagnostic emitted
saved supplierUUID as supplier-name lookup. Secondboundedfix/test now honors
unambiguousretentionrequest from reauthorizedprior irrespective of modeltext;
exactUUIDRED and sevenvariantGREEN35DB+28focused. Explicitreplacement/clear/
negation/no-priorcovered. Noinventorywrites. Need finalpush/deploy/repeatverification.


2026-12-09 — Final Ask product verification onb464916 (Railway04b121b9SUCCESS).
Four consecutive original supplier-followup replays (2desktop/2phone391x844)
retain1998USD/Fleet/Dec6. Refresh andfinaldesktop/mobileCSV/PDF preservefilters;
CSVvalueschecked andPDFtext/pagevalidityverified. Supplier-explicitreplacement
Regional176USD andclearfilter2174USD pass. Truckrepairoriginalcase fixed:
665.50knownparts/fulltotalUnknown, phonefits/PDFvalid2nonblankpages. Full prior
livecoverage includeshelp,clarification,purchases/oilusage,financials,service
history,source-navigation,cancel/retry/history/fasttitlehover.89inventorytables/
18828rows exactlyunchanged; original196private/generatedfiles unchanged.
F-ASKFOLLOWUP01/F-ASKREPAIRTYPE01 closed withhostedproof; F-ASKCHATCI01 closed
localAPI/browser+remote061CI-success evidence. Finalproductb464CItrackedrelease.
OpenF-ASKSWITCH01: implicit 'Switch to DEMO Regional...' once became location
lookup;4directproviderreplayscorrect, actualbadcandidateunknown. Explicitsupplier
wordingworks. No speculativepatch. F-ASKCOVERAGE01 remains: arbitraryunregistered
fields/reportscannotbeclaimed; demofamiliesunassigned, exactpartworks. Therefore
shipping/testscomplete forverifiedflows doesnotmean unrestricted Ask iscomplete.


2026-12-10 — Continue Ask release CI; F-20261210-DRAFTLABOR01.
Final a7CI retrypassed priorportalPDFstep thenworkflowrecovery failed before
revisionPOST, renderedinvalid laborrate/emptyproduct. Exactunchangedlocalworkflow
passed. ActualhookbrowsercontrolledloadorderingRED reproduces lostsavedlabor and
incorrectbaseline reset. Atomic state updater fixes that real race: currentdraft
selection survives bothorderingcases; newCreate defaults andexplicitlocation
change preserved.20focusedPASS, fullworkflowPASS, independentfrozenreviewPASS.
ExactCIeventorderunproven; no fabricatedcausalcertainty/no timeoutweakening.
Finalcheck/staging/CIpending. ProductAskSWITCH/COVERAGE gaps remainopen; noinventory
writes or arbitraryAI expansion. Existingprivate/generatedartifacts preserved.

F-DRAFTLABOR01 finalpreflight: fullverify4450unitpass201guardedskip/60units/5backup/
13performance/syntax/buildPASS. Frozen3sourcefiles reviewedPASS unchanged during
checks. FullworkflowrecoveryfinalPASS afterfix; customerportal34integrationPASS
andapprovalrequired/optional desktop1440/mobile390/320 workflows withestimate/
invoice/truckreportPDFsPASS. Existingstagingstockbaseline refreshed89tables18828
rows beforedeployment; source/tablemutationslimitedtoisolatedloopbackfixtures.

2026-12-10 — Release continuation, labor picker and commercialprofile readiness.
021e708 Railway e760291d SUCCESS; CI48729972414 portal/recovery/Ask passed,
role suite failed premature companyfallback field read. F-PROFILECI01 deterministic
heldadminlocations reproduces exactemptyassertion; targeted test synchronizes
requestedprofile/value before publishing, product remains unchanged.
Live staging labeleddraft e7b772ca-489d-4826-b2ff-d7ead9d1b590 with DEMO-PM/1hr
found F-LABORMETA01 strictschema rejecting actualpicker taxCategoryCode; no stock
or workordercreated. Schema accepts/strips boundedmetadata and retains saved
catalogtaxauthority. Realserializer RED,145focused/20routes/fullworkflowGREEN;
staledraftfabrication metadata cannot override ordinaryrepaircatalogtax.
Independentfrozenreview/fullverify and hostedretest pending. No claims of arbitrary
Askcoverage; prior gaps retained.

Releasegate: finalfullverifyPASS4451unit/201guardedskips,60units,5backup,13performance,
structure/syntax/build. PROFILECI normalrolebrowser13DBchecks/all4rolesPASS.
Independent4sourcefilereviewPASS frozenpatch8174a5ee. LABORMETA fullworkflow
estimateapproval/optional/recovery/invoiceandvoidPASS. Hostedverificationpending.

Hosted7c40957 Railway84911310SUCCESS. SameQA draft retains DEMO-PM/1hr/rate after
reload andissuesDEMO-EST-000003110USD withoutnotification/workorder/stockreservation.
Phone391x844previewfullfixedpagedocument. OriginalAskconversation/reportrestored,
charttapfiltersRegional/Dec6to176USD; mobilePDF25onevalidpage anddesktopCSV14exact
supplier/value. Desktop1264x1139/phone391x844nohorizontaloverflow. CI48732057542
recurrentF-PORTALCI01firstestimatePDFtimeout beforelatersteps, no claimgreen.
Inventoryinterim89tables18828rowsexactunchanged. Diagnosticcapturepending.

F-PORTALCI01 diagnostics normalportalPASS34DBtests/bothapprovalscenarios/8PDFchecks.
Disposable503fault records path/status/contenttype/timing withoutgrant/query;
faultremoved. No productbehavior/timeouts/assertionsmodified. NextCI will capture
exactfailureifrecurs; localpassdoesnotresolveunknownCIcause.

2026-12-10 — Final hostedfollow-up, same sourceartifact on67f3334.
Railway596b1809SUCCESS exactSHA. FreshAsk apphelpfollowup answeredpart/laborlineentry;
savedRegional/Dec6report reopened176USD. Desktop1264x1139 andphone391x844fit.
PDF26validsingleletterpage176USD/Regional; originalreport/run retained. Final89
inventorytables/18828rows identicalbefore/after;196preexistingprivate/artifactfiles
unchanged. CI48733237782 portalPDFs, Reports/Ask/recovery/tax/navigation and full
fourrole/profilebrowsersteps passed; remainingCIstocksteps trackedprivately.
F-PROFILECI01movedtofixedhistory; recurringPORTALCI01stillopenwithdiagnosticcapture,
notdeclaredcausallyfixed merelybecause thisrunpassed. ArbitraryAskcoverage and
implicit supplierswitch gaps remainrecorded. No stockwrites duringhostedchecks.


2026-12-13 — Complete remaining Ask coverage; baseline a0e195e.
Read findings and inspected canonical report/record/help owners. Localhost4173
health200, PID5007 preserved; separate browser Ask tab requires sign-in, existing
Create draft untouched. Authorized existing demo QA account API sign-in succeeded
without changing credentials or permissions. Local stock baseline90tables/1444rows
captured read-only. GUI sign-in remains separate; API proof is not UI proof.
Source and behavioral audits confirm F-ASKHELP01, F-ASKANALYTICS01 and F-ASKRECORDS01.
Supplier wrong-kind candidate reproduced through real DB; source payload of the
original staging occurrence is still unknown. New fixed queries reuse canonical
readers; no arbitrary SQL, stock writes or inferred tire measurements. Three
bounded agents own analytics, records/help, supplier/detail helper; root owns
integration, findings, runtime and UI verification. Implementation not yet claimed
live verified. Existing inventory and private/generated artifacts preserved.


2026-12-13 — Implementation preflight (local only; no deployment claim).
Help/supplier/calendar/pricing/source tests are green. New fixed-source operational
lookups cover suppliers, estimates, payment events, plans, stock tasks/receipts,
fills and serial identities. Selected workorder service/usage details come only
from the canonical protected detail projection and are reauthorized on saved
history/export. A selected-customer pronoun follow-up lost its UUID in the original
core route; real duplicate-name fixture RED, narrow fix GREEN. Void estimates,
void fills, refunds/reversals and blind receiving are explicitly exercised.
Root created a separate disposable demo DB on local port4174 for fresh UI sessions,
with a labeled synthetic December timeline of31 canonical PO creation/approval/
receipts (delivery dates backdated/forward-dated only inside that scratch fixture),
plus reviewed oil-family assignment in that fixture only. No historical-stock
balance claim is made from those synthetic dates. Existing4173inventory untouched.
All source writers now frozen; full normal Ask DB, broader verification, review,
actual provider and desktop/mobile checks still pending. Source docs show fixing
until these checks succeed. Local provider keyvalid/modelmissing diagnosed;
new local model config returned a typed purchase plan successfully.


2026-12-13 — Ask completion verified locally (staging unchanged).
Finalsource34files c5d9da1e... independently reviewed; full npm run verify PASS,
4485 unit pass/204 guarded database skips,60unit checks and syntax/build PASS.
Normal npm run test:ask:db58PASS, no skips; real DB isolates pricing/calendar,
required-currency continuations, all17kind list parsing, eight new source fixtures,
revoked memberships/modules/history/export, voids/refunds/blind transfers.
Live CUA on isolated4174 with real OpenAI: month oil99galreceived/15galconsumed,
dayfilter4gal, cheapest recordedprice10USD/gal, implicit supplier switch750USD,
protected WO request/diagnosis/work performed/actualusage; desktop CSV/PDF and
phone391x844 charts/details/history/PDF work. Scoped all-yard estimates and refresh
retain both shops. Single-workorder mobilePDF one letterpage;32rowmonthPDF two
content pages. No viewport overflow; temporary viewport reset.
Actual4173 safely reloaded with original DB/port and local model setting; authenticated
help, purchase report and estimate list succeeded. Existing Create draft tab untouched.
Final repeatable-read comparison90stocktables/1444rows exact unchanged;198excluded
private/generated artifacts hash-identical. Synthetic31day receipts and family
assignment exist only in disposable QA DB4174. No commit/push/deploy.
Fixed history records ASKMODEL01/ASKHELP01/ASKANALYTICS01/ASKRECORDS01/ASKSWITCH01
and live-discovered ASKFOLLOWUP01/ASKRECORDS02. ASKCOVERAGE01 retains the truthful
boundary: unsupported fields/calculations require registered canonical sources;
unrecorded tire measurements are unavailable. This is not a staging verification.

2026-12-13 — Requested tire-mileage behavior (design discussion, not implemented).
User proposes starting each tire's tracked miles at vehicle installation. Source
inspection finds existing canonical asset mileage observations/freshness/correction
logic and serialized part lifecycle, but no installation/removal odometer capture
in serialization owners inspected. Suggested connection: durable tire identity,
installation interval with dated start/end readings, accumulated completed/current
interval miles. Rotations preserve life total; removal ends an interval; another
vehicle starts a new interval. Unknown start readings/prior used-tire life stay
unknown. Trailer distance needs its own trustworthy source. No current live tire
installation flow was tested in this discussion; full implementation planning
requires that live check. No source code, inventory or runtime changes. Corrected
previous findings bookkeeping placement under the actual FIXED HISTORY heading;
asserted every finding ID retained.

2026-12-13 — Release scope and future request confirmed.
User requested commit/push current Ask work to staging then test. Tire mileage is
deferred, optional for advanced record-keeping users and off by default; no tire
tracking code or mandatory installation fields are part of this release. Durable
request FUT-001 recorded in docs/FUTURE_UPDATES.md. Private/generated artifacts
and local environment files remain excluded from Git. Hosted checks pending.

2026-12-13 — Staging delivery in progress,24484cb.
Push origin/staging verified exactSHA. Railway5b26f4a8 SUCCESS; existing90stock
tables/18689rows captured read-only before deployment. Postpush npmverify PASS
4485unitpass204guardedskips/60units/build; AskDB58PASS no skips. Authenticated
staging QA help, all-yard estimates8, suppliers2, stockreceipts3 and protected
selected-workorder service/usage pass. Actual provider report found unavailable
configuredmodel; keyvalid/models200. Only staging REPORTS_OPENAI_MODEL changed
to already testedgpt-5.4-mini; replacement01777e19 SUCCESS sameSHA. Report retest
running. GUI sessionexpired; desktop/mobile hosted rendering still needs signin.
No inventory, purchase, tire or customerfinancial writes during these checks.

Staging actual-provider retest same24484cb PASS: purchase/supplier/day report,
implicit supplier switch and exactDEMO-OIL missingcurrency ->USD preserveDec1-31
and bothshops. CSV/PDF exports200 for purchase/price/workorder, allPDFs single
letterpage with actual source labels/values (oilprice11.5000USD/gal). Final read-only
inventory90tables18689rows unchanged. CI49184062151 ask-entry success, rolefilters
ongoing withoutfailures at inventory-price presentation step. Hosted CUA Signin
expired; desktop/mobile check remains blocked until user normal sign-in.

2026-12-14 — Signed-in hosted UI checks and bounded follow-up fix.
User signedAdmin in existing IAB. Accountcompany has main/QAshops but no DEMO
membership; no permission expansion. Existing QA StockReleaseShop1129 selected.
Desktop1707x1200 help plannedservice matches actual pane; supplier/day report20USD
Nov29, detailstable andCSV16/PDF30 downloads pass. Phone391x844 nooverflow, daytap
filtersNov29, PDF31validdownload; historyreloadrestores same20USDreport. Native
viewport840x1056 restored. CI49184062151bothjobsSUCCESS on24484cb.
Additional source-link navigation reproduced F-20261214-ASKDRILL01: Allselectedyards
link omittedshop/currency andopenedAZyard0receipts. Browserback restored QAAsk URL.
Bounded fix/regressions/redeployment required; no completion claim until retested.

F-20261214-ASKDRILL01 local fix: effective authorized location IDs passed to
existing receipt/stock source-link helper; retain selected single-shop/currency/
day/part/supplier. Multi-yard aggregate without a representable single-shop
destination has no misleading link. RED unit/browser/DB observed,24targeted
GREEN (actual sourceclick1440/390), normalAskDB58GREEN no skips. Source5files
frozen at24484cb before root fullverify/review. Old saved snapshots retain links
until report Refresh; no extra reads/recalculation or historical-record rewrites.
Staging deployment/retest pending.

2026-12-14 — Hosted Ask completion and DRILL01 verified on9585c19.
Railway84e8d0da SUCCESS exactSHA. Refreshed same original savedQA report, retained
Nov29/supplier/USD20, then source link opensmatching QA StockReleaseShop1129
with20USD/1receipt. Actual phone391x844tapPASS; desktop keyboard activationPASS,
automatedpointer1440/390PASS. Enlarged IABdesktop pointer was unreliable; no
product pointer defect inferred. Previous desktop help/report/details/CSV16/PDF30,
phone daytap/historyrestore/PDF31 andupdatedPDF32(singleletterpage20USD) pass.
Phoneviewport391x844nooverflow; override reset. No stock/financial writes.
Root fullverify4489unitpass204guardedDBskips,60units/backup/performance/syntax/build
PASS; normalAskDB58PASS no skips; targeted24PASS; independentreviewPASS. Original
24484cb CI49184062151bothjobsPASS. CI9585c19 run49364507779 tracked separately;
final docs-only release does not alter tested application code. Existing hosted
90stocktables18689rows/local90tables1444rows exactunchanged,198excludedartifact
hashes preserved. Tire mileage remains deferred/offbydefault FUT-001 in
docs/FUTURE_UPDATES.md. Earlier savedreports need report Refresh for corrected
links; no historical values silently changed on reads. Final parity/deployment/CI
evidence retained in private ask-staging-delivery-20261213 task.

2026-12-14 — Pinned reports baseline and agreed local implementation.
Environment: signed-in localhost4174 disposable DEMO office; original4173 untouched.
Live Ask saved full-month supplier report opens USD750 with charts, exact daily
values, details, Refresh and CSV/PDF. No pin action. Reports selector contains
only seven built-in views; no Your reports. Existing snapshot is dated evidence,
not a fresh report. Requested: personal pinned report definitions, fresh on open,
fixed dates or explicit rolling periods, existing report viewer and selector.
Current periods end today; weeks begin Monday. Comparisons retain fixed dates
until a relative comparison policy is explicitly defined. User authorized local
build/test only; no commit/push/deploy. Fresh inventory baselines captured for
4173 (90tables1444rows) and4174 (90tables878rows). All new physical fixtures will
be in a new disposable4175 database, preserving both existing databases.
Implementation and desktop/mobile verification pending.

2026-12-14 — Pinned reports implemented and verified locally (not staging).
Server owns personal saved executable plans, exact scope, policy and hidden durable
runs. Each open resolves rolling dates once and executes current authorized data
without AI. Original Ask messages unchanged; failed/partial runs explain/retry.
UI reuses shared Ask viewer, existing Reports selector Your reports and existing
Pin/edit sheet controls; fixed default, rolling week/month/last30 explicit.
Comparisons retain fixed primary/comparison periods. Existing native view/filter
URL state preserved. Reload keeps reportPin through asynchronous shop hydration;
known company switch clears it, delayed unpin cannot close another selected pin.
Normal AskDB59PASS/no skips; final npmverify4501PASS/205guardedDBskips plus60units,
backup/performance/structure/syntax/buildPASS. Independent review PASS. Regression
RED/GREEN covers missingPin, terminal unavailable, staleUnpin, nativecontrol and
async hydration; dates coverDST/leap/year/localweek boundaries.
Signed-in full app QA4175 desktop1422x800 and phone390x844: createfixedpin, menu,
freshopen, editrolling/rename, reload(new run), details, emptyNovember, Unpin and
CSV/PDFdownloads pass; no horizontal overflow. QA month31canonical receipts.
Fresh pin3114->3159USD after dedicatedQA45USD receipt; rollingDec1-14=2639USD vs
fixedDec1-31=3159USD. DesktopPDF33/phonePDF34 valid1letterpage. One transient
shared PDF output failure while broadtests ran is unresolved PINSPDF01; exactsame
run later exported200 twice and realdesktop/mobile downloads passed. No renderer
fix or blanket reliability claim.
Local4173 updated additive235twice/current API200;4174 updated likewise; both
existing stock snapshots90tables unchanged(1444/878rows),198excludedartifacts
unchanged. All physical QA writes isolatednew4175DB. No commit/push/deploy.

2026-12-14 — PINSPDF01 investigation and bounded local correction in progress.
Existing2639USD QA4175 pinned report PDF35 baseline succeeds. Real process tracing
plus direct Chrome tests identify graceful deadline termination: Node execFile
can return errornull/exit0 while child.killedtrue and no PDF. Four simultaneous
exports under full browser/unit load reproduced missing PDFs at12s. No inventory
writes; original4173/4174 and dedicated4175 stock90tables each snapshotted.
Canonical renderer extracted, private staged output validated before atomic
publication; existing PDF preserved on failure. Safe bounded diagnostics omit
paths/content. FIFO1active/8pending limits Chrome processes. A ready completePDF
is accepted even if Chrome exceeds process deadline while shutting down; missing/
truncated/unrelated process failures reject. SafeAsk503 and existing PDF download
helper keep user in the report; duplicate/stale error requests guarded.
Initial12srender/30squeue limits still cut off valid printing or waiting under
heavy tests. Measured same original report6valid completions10.206/11.431/6.762/
4.966/8.157/18.264s with diagnostic60s ceiling; choose30sactive/120squeue based
on measured results, retaining1active8pending/noauto retries. Final verification
pending after budget change. Live injected exit0/no-output failure on QA4175
shows safe inline retry in same pinURL/2639USD on1422desktop and390x844phone;
no horizontal overflow. Fault runtime must be restored before final delivery.

2026-12-14 — PINSPDF01 fixed locally; no Git delivery or staging claim.
Final factory uses30sprocess/120squeue deadlines after measured18.264scompletion,
1active8pending. CompletePDF validated beforeatomicpublish; existingoutput safe.
Gracefuldeadlineexit0 detected fromChildProcess.killed; readycompletePDF remains
deliverable; missing/truncated/unrelatednonzero fails safe. PDFerrorstaysinreport
withmanualretry rather than navigating toJSON. Fullreason/evidence inFINDINGS.
Normal CI regressions RED/GREEN for originalfalse-success/rawerror/UI navigation,
queue/concurrency/expiry,gracefuldeadline andmeasuredbudget. Finalnpmverify4525
PASS/205guardedDBskips plus60units,build/syntax/structure/backup/performancePASS;
normalAskDB59PASS/no skips includes API503error→200recovery/unchangedplan+CSV.
Independent reviewsPASS. Applicationfreeze352edfd4 onunchangedHEADf80cc7c.
DefaultrealChrome8exports duringfullsuite,4concurrenteachwave:8HTTP200, all
parsedvalid1page2639USD/Dec1-14; longestqueuedrequest35.872s.
Signed-inQA4175desktop1422x800/phone390x844 actualfault503retains samepinURL,
2639USD andcontrols. Faultremoved; samePDFlinkkeyboardretryPDF36passes/error
clears; phone37andfixed38/CSV18/desktop39pass. Fixed3159USD datesDec1-31;rolling
2639USD Dec1-14. Bothreloadskeep pin/newfresh run;details33rows/editcancelpass,
nohorizontaloverflow. DownloadedPDFs36/37onepage,38/39twopages,no blankpages
andcorrecttotals. Sharedestimate/invoicecontrolsonepage; main4173PDF200.
Normal4173/4174/4175readiness200;all90stocktables unchanged(1444/878/895rows),
207excludedbaselinepaths preserved;2frontendoverlaps intentionallyfixed. All
preexistingpinnedchanges retained. No physicalQA writes, .env changes, commits,
pushesordeployments. TemporaryChrome diagnostic/fault overridesremoved.
OlderhostedPORTALCI01 notclosedfromlocaltests; actualphysicaldevicesNOTRUN.


2026-12-15 — Report card/icon toolbar baseline (F-20261215-REPORTTOOLBAR01)
Environment: signed-in QA localhost4175, current rolling Dec1–15 report2679USD.
Observed: five text actions and report flush within Reports workspace; same shared
Manifest serves Ask and pinned reports. Existing pin table has source_run_id but
metadata omitted it, so source matching for restored Ask toggle needs that safe
owner-authorized field. Requested: rounded inner card, same pushpin toggle with
drop/pull motion, export menu, Edit under More, no visible Refresh. Not yet verified
implemented. Inventory snapshots recorded before changes; no stock writes.

2026-12-15 — Automatic Ask charts (F-20261215-ASKCHART01)
Requested: choose a suitable chart automatically, including columns for purchases
by date. Local Chromium AskWorkspace replay of saved December QA data before
change showed 17 horizontal rows. After change 17 columns, 17 exact values,
December 11 tooltip USD 44.00, 17 after reopening, no page overflow at 390px.
Local UI tests covered original follow-up index, keyboard, comparison priority,
unknown gaps and categories. Short ungrouped PO totals (2–31 days) keep summary
rows and add a series for multiple recorded dates. Explicit day/week/month totals
use columns, prices and average turnaround use lines, categories use bars.
No invented receipts on omitted dates. Disposable DB 59 passed, Ask 207 passed
with 17 guarded skips, Reports/stock 61 passed, isolated build and structure passed.
4175 showed sign-in in a fresh browser. Saved response replay used local test
server with real UI and fixture transport. Signed-in end-to-end prompt, hosted
deployment and physical devices unverified. No business inventory writes.

2026-12-15 — Icon toolbar local verification (F-20261215-REPORTTOOLBAR01)
Local QA4175 live1358x949: innercard16pxradius,3approximately44pxicons, nooverflow.
ExportPDF40valid1page2679USDDec1–15;CSV19works. MoreopensEdit,Cancelkeepssaved
rollingpolicy. FreshAskreport2679USD pinnedasQAiconcheckDec15thenunpinreturned
false; oldpinskept. NativeChromeTesting400x613previewshowsroundedcard/iconrow.
NativeAXclickinemulationdidnotactivatewebcontrols; coordinateserror10005.
Phoneinteractions/reducedmotioncoveredbyactualbrowserregressions, notphysical
devices. All90stocktablesunchangedoneach3localdatabases. OnlinebeUIanimation
adaptedtoexistingPin01/CSSwithMITnotice, no dependency added.
ConcurrentcharttaskfinishedIDLEanditschangesretainedundercommitallrequest.
Combinedreview41checksPASS;59realAskDBintegrationtestsPASS. Fullcombinedverify
finishing; sourceunchangedsincefreeze. Stagingnotyetupdatedfromf80cc7c.

Combined release gate: npm run verify PASS4533/205guardedskips/0failed;60units,
5backup,13performancechecks plus structure/syntax/build. FreshDB59PASS0skips;
independentreviewPASS. Combined4175renderdailycolumns,Dec3keyboardtooltip52USD,
same2679USDtotal/Dec1–15/17rows;nooverflow. Threeownedlocalserversrestartedwith
originaldatabase/storageconfigurationandhealth200, all90stocktablesoneachunchanged.
196excludedgeneratedartifacts(includinginventoryspreadsheets) matchpriorhashes.
PrecommitstagedcheckfoundonlyanextraemptyEOFlineinnewsharedviewer; trimmedit,
reranaffectedAskbrowserchecksandbuild. No semantic code change. Hostedgatepending.

2026-12-15 — Staging report delivery (F-20261215-REPORTTOOLBAR01, PINS01, PINSPDF01)
Committed/pushed8e1e25c; Railway58edd541SUCCESSexactSHA/readiness200.
ExistingadminQAStockReleaseShop1129Novemberreport20USD: savedQAtoolbarpin,
openedfromReports,MoreEditnamepersisted,CSV/PDFdownload, reloadnewrun20USD,
unpinremovedpinURLandAskrestoredunpressed. Desktop1707x960/phone391x844
nooverflow;3controls44x44,card16/12px. PDF41/42onepage20USD;CSV20/21.
Phonebrowseroverrideworkedonstagingtab(activecreatedtab), supersedingearlier
local/nativepreviewcontrolblocker. Viewportreset. Physicaldevicesnotchecked.
DemoofficeAPIrollingDec1–15/fixedDec1–31both2174USD;all4exports200/newrunon
reopen;noauthpins401. All90stocktables18689rowsunchangedfrompredeploysnapshot.
CI49607615590failedoldReportsUIexportlinkcount(line689);newmenuregressionkeeps
APIstatus/bytes/date/valueandscopetests,addsCSVexactrunhref. Isolatedsource
archiveof8eplusonlytestfixpassesfullReportsAPI/browserandindependentreview.
Followuptest/docscommitwillnotincludeotherchat'slaterchart/pricingchanges.

2026-12-15 — Point previews in Ask, pinned reports and Reports (F-20261215-CHARTPREVIEW01)
Requested: hover or focus for context, preview on first tap, explicit details and
motion with a reduced-motion path across current charts. Local replay had shown
date and value only. A tap sent an Ask message. New browser regression confirmed
the failure at 320, 390 and 1440px before implementation.
Local verification: shared timeline, compact sparkline, category bars, supplier
ring and legend, and stock usage/cost. Previous/next on timelines. Source links
and exact lists remain direct. Counts come from scoped data. Missing metadata
on old snapshots is omitted. Incomplete supplier totals suppress percentages.
Signed-in disposable PostgreSQL and Chromium with a fixture Ask interpreter,
production UI build, real report execution and export. Both 1440 and 390px
showed USD 45.48 / one posted receipt in Reports and 2.000 ea / one receipt in
Ask. npm run test:reports:browser passed after retesting rapid close/reopen.
Inventory digest unchanged. Separate Playwright touch and keyboard checks pass,
including supplier action focus, partial/unknown and original action indices.
npm run test:unit 4545 pass, 205 guarded skips, zero failures. npm run test:ask:db
59 pass. No physical phone, production model, staging or deployed verification.

### December 15, 2026 — Shared Ask report planning

- Observed on staging: the QA Ask report offers CSV/PDF through Export. Back to conversation keeps the same chat and restores focus to View report. On localhost:4175, the existing pinned report offered the same two export formats.
- Source review: Ask runs and pins are owner-scoped. The existing customer document email flow reuses the app's SMTP mailer, and its grants are specific to customer documents. Report sharing needs its own authorization over the shared report and its sources.
- Requested design: replace the Back label with an accessible arrow, and use a compact animated Share control for Export, Email and Copy link. The sender chooses Can view or Can edit for named collaborators. Editors can use Ask to propose and apply changes to the same saved report. Microsoft sign-in and Excel handoff are integration options. This is a plan, and collaborative access and email delivery have not been tested.

### December 15, 2026 — Shared Ask reports built and tested locally

- The Share menu offers CSV/PDF, email, and a link for teammates with access. The sender can grant Can view or Can edit, update access, or remove it. The Back arrow keeps the same conversation and restores focus. Shared links survive sign-in.
- Shared reports use a report definition and version history. Ask runs a preview and an editor explicitly applies it. A stale preview cannot overwrite a teammate's edit. Current company, shop and metric permissions apply independently of the sharing role. If a refresh fails after a save, the saved version is acknowledged and the view offers reload.
- `npm run test:reports:browser` passed using two signed-in QA accounts in a new disposable PostgreSQL database and Chromium at 1440px and 390px. Covered sign-in from a link, role change, Ask apply, version history, PDF/CSV downloads and revocation. The inventory digest matched before and after. Existing local inventory snapshots across three databases also matched.
- `npm run test:ask:db` passed 60 tests, including two concurrent Apply requests, permission revocation, restore and retry after refresh failure. Migration 236 replayed twice. QA used fixture model and mail responses. No staged deployment. Microsoft and Excel are tracked in FUT-002.
- Repeated the authenticated browser and database checks after adding per-account generation limits, with passing results. `npm run check` and `npm run test:units` also passed. The combined repository suite had two invoice overview timeouts that passed when rerun in the full Ask report layout file. The suite finding remains open as F-20261215-REPORTSUITE01.

### December 15, 2026 — Shared Ask reports verified on staging

- F-20261215-REPORTSUITE01 fixed the desktop and mobile invoice test fixtures and waits. The full local `npm run verify`, the 61-test Ask database suite and the Reports browser suite passed before the release was pushed.
- F-20261215-REPORTSHARE01 verified on Railway staging for `fc376ce`, with migration 236 checksum matching. Two signed-in demo QA accounts checked the Share icon, Back arrow, shared link, Can view restrictions, Can edit upgrade, real Ask preview and Apply at 1440px and 390px touch emulation, version history through revision 3 and revoked access.
- The test used Grant access only. Before and after database digests matched for all 18,689 rows across 90 inventory tables.

## 2026-12-15 — Compact report overview and Ask focus (F-20261215-REPORTFIT01)

Requested a shorter chart, visible breakdowns, helpful purchase context and
questions during creation. Baseline signed-in local QA T9E9LA exercised Ask,
Reports and export. Wide fixture reproduced a 1086px plot. Browser tests
now cap the plot at 640px and check highlights and open rows at 1920 and
390px. A broad purchase request asks for a focus and preserves the original
question and shop filters. Explicit measures proceed directly. PO creator is
the recorded order author, not evidence of who decided to buy.

Local QA u6YST7 passed signed-in API, new conversation, focus choice, outage
retry, purchase highlights inside the pane at 1440 and 390, chart navigation,
CSV/PDF, access negatives and inventory preservation. Disposable DB, Chromium
emulation and deterministic intent service. Tested the frozen redesign apart
from concurrent sharing changes. No live model, hosted or physical-phone proof.

## 2026-12-15 — Report-wide questions and highlights (F-20261215-REPORTALL01)

Requested relevant questions and a visible overview on all reports. Local
baseline ran 43 Ask/Reports browser checks. The added chart-free customer case
reproduced the missing highlights at desktop and phone widths. The new focus
flow asks for the subject, then the relevant measure when needed, and permits
sending the original question. Specific requests bypass the focus prompt.
Highlights read the selected report and its authorized scope. Price history,
expensive items and stock use their own source facts. Previously saved snapshots
do not gain newly collected server metadata until regenerated.

CBE5OM local signed-in Chromium and disposable PostgreSQL passed Reports, Ask,
share permissions, download, receipt drilldown and stock checks with unchanged
inventory digest. Intent interpretation was deterministic. Desktop and phone
fixtures checked the 30 grouped measures and chart-free balances. The fixture
matrix verifies visible highlights, not every possible combination of real
labels, filters or measures in a single viewport. Rows remain scrollable.

2026-12-15 local report verification follow-up. Separate npm run test:unit
runs timed out on pinned PDF retry or phone chart restore. Both interactions
passed a focused rerun (3/3) and the same discovered suite with Node
--test-concurrency=3 (4568 pass, 206 skipped, 1 unrelated workorder service
preset focus failure). See REPORTPDFWAIT01, REPORTPHONEWAIT01 and PRESETFOCUS01.

2026-12-15 • First-screen audit, REPORTSCREEN01 and ASKFOCUSSCREEN01
Signed-in disposable localhost:59874 Chromium build sCDDb2, touch emulation
with keyboard closed and native 1200x756 Purchase window. Viewport-audit.html
has 471 screenshots. Four sizes in order 1440x900, 1366x768, 390x844, 375x667.
Summary plus charts before clipping in Reports 7/5/0/0 of 7. Reports > Ask
25/24/24/3 of 30. Separate Ask 27/26/26/24 of 30. Excludes notes and rows.
Replayed 12 populated QA query results and 18 sample layouts per Ask surface.
34 request routes agreed at 1440 and 390, with outgoing messages intercepted.
Purchase > Spend by date also used the signed-in API with deterministic intent
on both sizes. Inventory digest unchanged. No live AI, hosted or device claim.
Requested key facts without scrolling remain unverified as a universal outcome.

2026-12-15 • User clarification for REPORTSCREEN01 and ASKFOCUSSCREEN01
The single-screen overview requirement applies only to desktop and large
screens. Phones may scroll vertically. Assess mobile readability and access
to controls separately. Earlier phone counts describe initial visibility only.
Reclassified the existing screenshot audit without changing application code.

2026-12-15 • REPORTSCREEN01 / ASKFOCUSSCREEN01 local implementation and retest
Signed-in disposable localhost:64793, QA 4N73J8. Rebuilt after the mixed
price action correction and restoration of desktop history. Report-retest.html
has 705 linked screenshots. Tested 7 built-in views and 30 measures in
each Ask presentation. Desktop 1200x756, 1366x768, 1440x900 and 1920x1080
all fit visible headline figures, highlights, partial alerts and chart frames.
Long rankings scroll inside the chart. Full tables and explanatory notes may
continue below. Native window 1200x756 checked Purchases. Replayed 12 populated
QA query results and 18 sample layouts per Ask surface, including simulated
archive layouts for the restricted Office role. Not all data combinations.
Phones 375x667 and 390x844 emulated with keyboard closed. 120 Ask layouts
reached the final row and Back control with zero horizontal pane overflow.
100 guided touch selections checked submitted text. 34 requests matched across
desktop and mobile with intercepted sends. Full signed-in regression elYQOE
passed npm run test:reports:browser with deterministic intent provider, sharing,
revocation, drilldowns, reloads, downloads and unchanged inventory. No live AI,
physical phone, hosted or production verification. No new overdue or low stock
calculation. Guidance explains the available data.

## 2026-12-15 — Live Ask and report accuracy on localhost

Requested verification of every report, question relevance and numbers on
desktop and phone. Tested the current build on localhost:50668 against an
isolated copy of the database serving port 4173. Existing DEMO December and QA
November records only. No new business transactions. The 15 read-only source
extracts matched the copy. Test logins, Ask history and migrations were confined
to the copy. Test server stopped, database copy and dump removed. Chromium
1440×900 and 390×844 touch emulation. No staging, production or physical phone.
Live provider gpt-5.4-mini-2026-03-17 returned 85 HTTP 200 responses including
retries. Guided choices come from the UI. Provider success alone did not prove
valid reports. Verification used signed-in UI, actual response payloads and
independent PostgreSQL extracts with decimal arithmetic and Los Angeles dates.

Seven native views and November overview/trend on both layouts. Chino USD
2,174 from 9 lines, 3 deliveries, 2 POs. November USD 8,323.97 known with
one missing cost, all 36 receipt IDs verified across two pages. Three native
price dates wrong on each layout (PRICELOCAL01). Tested all 30 Ask measures,
November spend, combined repair costs and six more groupings on both layouts.
Populated values checked matched, including 6 invoices USD 2,353.78, 11 jobs,
3 inspections, 2 plans, 17 ea and 2.5 gal available, USD 564.50 known usage.
Two tire costs missing. No fully costed closed jobs. Payment history unconfirmed,
so payments unavailable and balances unknown. No positive examples of fills,
recorded labor, external costs, due inspections, direct receipts or Odoo archive
rows. Archive phone check started wide and resized before typing. Phone-only
launch unresolved. Missing dates failed or defaulted for archive choices, while
standalone purchase spend asked for dates. All 10 USD clarification paths per
layout retained the requested measures. Direct low-stock and overdue questions,
irrelevant cost labels and repeated repair summaries remain open. See
F-20261215-ASKARCHIVE01, ASKLIMITS01, ASKCOSTLABEL01 and reopened REPORTSCREEN01.
Evidence in Live-report-audit.html and live-report-evidence (92 screenshots)
under ~/.codex/visualizations/2026/12/15/01a27abe-6068-7cd2-ad57-659ca6df4feb.
Testing only. No application changes.

## 2026-12-15 — Five report fixes and live retest

Requested local fixes and repeat verification. F-20261215-PRICELOCAL01,
ASKARCHIVE01, ASKLIMITS01, ASKCOSTLABEL01 and REPORTSCREEN01 now have local
fix evidence in FINDINGS. Browser regressions reproduced the missing admin
menu entry, duplicate summary, clipped fourth vehicle and wrapped currency.
Service regressions reproduced UTC rollover, misleading columns, unsupported
intent handling and undated archives. All passed after fixes. Direct questions
now state the limits of the data and offer supported alternatives. No new
overdue or reorder calculations were introduced.

Signed-in Chromium on localhost:53225, 1440×900 and touch 390×844. Fresh
build, disposable snapshot of the 4173 database, 15 source extracts matching
the original. Unrelated background jobs disabled. Real Ask worker, 77 HTTP 200
provider responses from gpt-5.4-mini-2026-03-17. App guidance handles some
questions locally. Tested 7 native views plus QA November overview and trend
per layout. 40 Ask cases each including all 30 measures, two additional
reports, six groupings and two direct limits. Both admin archive choices
asked for dates and respected December on both layouts. More → Ask worked
from phone Locations and Ops. All ten currency replies per layout retained
the intended metric. Reopened the live combined repair report after final
spacing changes at 1366×768, 1440×900, 1920×1080 and 390×844. All four rows
per chart fit internally. Desktop summaries and chart frames fit. Phone
scrolling remains expected. All three Chino price points and highlights now
agree with Dec 6 receipts. Independent decimal and source comparisons matched,
including 36 November receipt IDs, USD 8,323.97 known with one missing price,
USD 2,174.00 December purchases, USD 2,353.78 charges and USD 564.50 known
usage. Same absence limits as prior live audit. No production or physical
phone verification. Test server stopped, clone and dump removed.

Passed npm run build (isolated output), npm run test:ask:db (61),
npm run test:reports:browser and the 134-test focused command below.
The layout test also covers 320px. Concurrent export work is outside this audit.

```sh
node --test frontend/src/app/ask-assistant.browser.test.js frontend/src/features/ask/{ask-report-layout.browser,report-focus.browser,report-focus}.test.js frontend/src/features/reports/report-insights.test.js src/server/modules/ask/{ask-capability-coverage,ask-record-query,ask-analytics.service,ask-help.service,ask-provider}.test.js src/server/modules/reports/reports.service.test.js
```

Evidence: Reports-retest.html and 100 linked captures in verified-report-evidence
under ~/.codex/visualizations/2026/12/15/01a27abe-6068-7cd2-ad57-659ca6df4feb.

### December 15, 2026 — Local receipt dates and Excel export

Retained the report-timezone correction for PRICELOCAL01. Restored the old
UTC chart label in a test-only import to verify the local-midnight regression
fails, then passed the same test with the corrected label and added CSV
timestamp assertions. The Reports API/browser fixture uses an October receipt
whose UTC date differs from its Los Angeles date. The price chart, table and
downloaded workbook agreed on both desktop and touch-mobile Chromium.

Excel is available in the existing Ask Share menu and the built-in Reports
Export menu. The downloaded workbooks contain Summary and Details and reuse
the existing authorized data queries. Browser downloads from a version 2
shared report matched the approved edit on both layouts. A route regression
checked current, stale, cross-tenant and revoked workbook access. Scoped
receipts, missing values, safe text and high-precision decimals were checked
without writing to existing inventory. Reports browser, 61 Ask DB tests,
45 focused tests, structure and build passed. Inventory checks matched across
90 tables on each of the three existing local databases and the disposable
browser fixture digest matched. See FUT-002 for Microsoft integration.

### December 15, 2026 — Excel and price-date verification on staging

Staging deployed commit `8557c8c` through Railway deployment
`7e7c3c36-5aa7-4ec8-a32a-d6dbc34c60a9`. A signed-in QA user downloaded and
parsed purchase price workbooks and current shared report version 3 from the
live Export and Share menus. Desktop used 1440×960, mobile used 390×844 touch
emulation. For PRICELOCAL01, the existing demo receipt had a December 6 UTC
timestamp and a December 7 report date in Asia/Tokyo. The deployed chart, table,
and Excel matched that report date. The XLSX retained both timestamps.

Read-only inventory digests matched all 18,689 rows across 90 staging tables.
The release included only Excel/date source, tests and supporting docs. The
pre-push gate passed 29 focused checks, 61 Ask DB checks and the Reports browser
workflow. See PINUUIDTEST01 for a pre-existing test assertion that passed on
rerun.

## 2026-12-15 — Low stock and overdue invoices in Reports and Ask

Requested support for both measures. Added shared current single-shop reports,
native report selector and criteria, Ask choices and follow-ups. Stock uses
enabled shop minimums or an explicit inclusive threshold in each part's unit.
Available is local on-hand less reservations, floored at zero. Overdue uses
the latest issued active invoice, confirmed positive current balance and a due
date earlier than today in the reporting timezone. Recognized terms include
Net N, due on receipt and explicit Due YYYY-MM-DD. Optional fallback days run
from issue only when a due date cannot be determined. Unknown histories and
unrecognized terms are counted separately. No rules or invoice terms saved.

Verified at localhost:57322 in signed-in Chromium, 1440×900 and touch-emulated
390×844. Snapshot of the existing localhost:4173 DEMO Chino records. Original
and isolated source extracts agreed. No enabled minimums. The test limit 4
matched 5 of 6 parts, including 1 available fuel filter after 2 reservations,
2.5 gal oil, 3 tires and 4 each of air filters and brake components. Six
invoices lacked usable terms and confirmed opening payment history. Net 30
supplied dates but did not establish unpaid balances. No positive live overdue
case. Isolated PostgreSQL tests cover actual overdue calculations, partial
payments, refunds, revisions, voids, currency and scope. No physical phone,
staging or production test. Test server stopped, clone and dump removed.

After F-20261215-ATTENTION01 fixes, 16 live gpt-5.4-mini responses on the final
run. Direct, guided, numeric and recorded-rule follow-ups matched native
results. 12 native default, custom and reload responses. Both report types rejected
out-of-scope shop/company (404), invalid inputs (400) and guest access (401)
on the native endpoint. Browser phone scrolling reached the last stock row.
Evidence at ~/.codex/visualizations/2026/12/15/01a27abe-6068-7cd2-ad57-659ca6df4feb/Stock-and-invoice-audit.html
and 29 captures. RED then GREEN for report selectors, Ask choices, missing
parameters, service contracts, provider and authorization guards. Passed
npm run build with isolated output, npm run test:ask:db (65), npm run
test:reports:browser, and focused node --test for affected files. The final
reply parsing change passed the nine capability tests and the live rerun.

### 2026-12-15 · Chino positive fixtures and live Ask retest

Requested saved overdue examples and minimums, with local desktop and mobile
checks. After a rehearsal, persisted QA-261215-1 through -6, six supporting QA
assets and closed workorders, two QA receipts, five policies and three alerts
in the localhost DEMO Chino database. The demo invoice sequence advanced six.
No prior documents, workorders or stock balances changed in pre/post digests.

Observed on a fresh matching database copy with isolated login and current
build at localhost:57756. Chromium 1440×900 and touch emulation 390×844.
16 live GPT-5.4 mini Ask results and 12 Reports views including reloads
matched independent date, receipt and stock calculations. Three balances
of USD 1,250.00, 595.50 and 310.40 were 12, 5 and 1 day late. Paid, due-today
and future invoices excluded. Six old records lacked confirmed payment
history even with Net 30 fallback. AIR, FS19915 and OIL qualified under saved
minimums. Threshold 4 also included TIRE and BRAKE. Desktop saved rows fit,
mobile scroll reached the final detail. Local evidence in Positive-report-audit.html
beside Stock-and-invoice-audit.html. Temporary databases removed, fixtures
retained. No physical phone, existing port 4173 process or deployment tested.

### 2026-12-15 · All reports after Chino invoice and stock setup

Requested live desktop and mobile retest across related reports and Ask.
Fresh local build at localhost:58179 on a matching disposable database copy,
Chromium 1440×900 and 390×844 touch emulation. Nine native views, 30 native
captures including custom settings, reloads and November QA checks, 108 Ask
scenarios including all 32 measures, 108 HTTP 200 GPT-5.4 mini responses.
Independent comparisons via /tmp/wo-allpositive15/final.py passed, including
expected unavailability. See F-20261215-ASKRECEIPTS01 and F-20261215-ASKLINKED01
for two remaining presentation limitations. USD 5,704.93 issued over two months,
2,839.18 in December, 2,800.90 known QA balances and 2,155.90 confirmed overdue.
Three saved low-stock matches and five at threshold 4. Purchase and usage
extracts unchanged. Additional mobile swipes reached final detail rows.
All-report-retest.html beside Positive-report-audit.html includes 141 verified
screenshot links. Original demo extract unchanged. Disposable copy removed.
No changes to product code, physical phone check or deployment.

### 2026-12-15 · Mixed payment histories and customer links

Requested both financial fixes and live retest of all reports. Chino DEMO
and existing QA data on matching local snapshots, Chromium 1440×900 and
390×844 touch. Localhost 59888, 60801 and 60800. The final payment column
change was checked again for all payment periods on 60801. Daily, December
and November–December payment reports showed USD 300.25 and USD 250.00
with a scope warning for six histories. December charges USD 2,839.18 for
8 invoices, two linked customers and two unlinked invoices. Two-month
charges USD 5,704.93 for 12 invoices with two linked customers and six
unlinked invoices. Balances preserved unknown groups and overdue was USD
2,155.90. Low stock had three saved matches and five at a threshold of four.
See ASKRECEIPTS01, ASKLINKED01 and open ASKLOWPRICE01 in FINDINGS.

Nine native views, 32 Ask measures, 30 native captures and 108 final Ask
scenarios. Independent source checks passed after one desktop price retry.
115 live GPT-5.4 mini HTTP 200 responses including repeated checks.
Financial-fixes-retest.html beside All-report-retest.html includes 142
screenshots. npm run test:ask:db passed 66 and npm run test:reports:browser
passed. Original demo extract unchanged, isolated copies removed. Physical
phones and hosted environments were outside this run.

### 2026-12-15 · Guided prices and first-attempt audit

Requested a lowest-price fix and full localhost first-attempt retest. See
ASKLOWPRICE01, ASKAVAIL01 and ASKSTART01. Final independent run on localhost
64741–64744 used fresh matching snapshots and Chromium at 1440×900 and 390×844
touch. All 120 submitted cases matched their first conversation, checked
against POST logs including expected follow-ups. No submitted question was
retried. One mobile startup timeout before submission is recorded separately.
120 live GPT-5.4 mini HTTP 200 responses. All 9 native views, 30 native captures
and 32 Ask measures checked. All 18 guided price cases matched the selected
currency and source values. Three low-stock parts and USD 2,155.90 overdue.
Source extracts unchanged. Empty results verify absence only. Physical phones
and hosted environments untested. Temporary databases removed.

node --test src/server/modules/ask/ask-provider.test.js passed 13 after RED
checks for classifier, scope, category and inventory. npm run test:ask:db passed
66. npm run test:reports:browser passed. /tmp/wo-fresh15/first.py and final.py
passed. First-attempt-audit.html next to Financial-fixes-retest.html has 153
verified image links.

### 2026-12-15 · Ask shop loading and first interactions

Requested a fix for ASKSTART01 and a first-attempt localhost retest. Held
the real /api/office/template response at localhost:50635 and reproduced
early draft loss before editing. The corrected build showed Loading shops
without a composer or an all-locations context. Held the live response for
at least 900 ms on each layout. The first low-stock prompt submitted to
Chino and returned five matches at threshold 4. A separate forced HTTP 503
check recovered through Retry on both layouts without a reload.

Localhost:50817–50820, Chromium desktop 1440×900 and touch emulation 390×844,
matching disposable copies of the existing database. All 120 Ask scenarios
passed without restarting or resending, including 18 guided price checks.
POSTs matched expected initial questions and follow-ups. 120 live GPT-5.4
mini HTTP 200 responses. Nine native views and 32 Ask measures, including 30
native checks. Independent source comparisons passed. Empty results verify
absence only. Original extract unchanged, temporary copies removed. Physical
phone and deployment verification outside this run.

Two browser regressions failed before the fix. All 69 focused inventory and
Reports checks passed afterward, including startup tab routing and draft
reset on shop change. npm run test:ask:db passed 66 and npm run
test:reports:browser passed including exports and revocation.
Shop-startup-audit.html beside First-attempt-audit.html has 159 verified
screenshot links. See /tmp/wo-start15/first.py and final.py for comparisons.

### 2026-12-15 · Staging release and hosted Reports audit

Requested push to staging followed by a first-try audit with live AI and
staging data. Pushed 64484fd after reconciling 8557c8c. Git remote and
Railway staging reported the same SHA, readiness passed and the deployed
JS/CSS entry assets matched the tested build. Signed-in Chromium 1440×900
and touch emulation 390×844, December 2026 DEMO Chino office and admin
service history. No data imported from localhost. No physical phone tested.

Nine standard views per layout including saved rules, custom rules and
reload for both attention views. Two pins and three shared views per layout.
Read-only source comparisons found USD 2,174.00 received, six invoices for
USD 2,353.78, 10 workorders (8 closed), three inspections and five of six
parts available at or below 4. No enabled minimums, payment events or
usable invoice terms. Zero confirmed overdue is not proof of no debt.
No positive overdue or confirmed collections coverage on this fixture.
Hover and tap matched the FS19915 receipt. Touch scrolling reached stock
rows. See F-20261215-STAGESESSION01 for the initial 429 responses. All 11
affected pages opened after pacing. No changes to rate limits. Desktop
payment history captured from the same conversation after the initial
screenshot caught the loading state.

Staging configured for GPT-5.4 mini. Live provider-dependent paths ran
without mocks. No provider-side billing or per-call trace inspected.
All 92 Ask conversations (46 per layout across 32 measures) matched the
expected scope and outcome. 126 accepted messages including 34 follow-ups,
each with one server attempt. 90 reports and two expected unknown-payment
answers. Source extracts unchanged. /tmp/wo-stage-report15/audit.py,
attention.py and savedCheck.py passed. Staging-report-audit.html beside
Shop-startup-audit.html has 132 verified screenshot links.

### 2026-12-18 · Session checks during repeated report loads

F-20261215-STAGESESSION01. Requested fixed session checks and hosted retest.
node --test src/server/auth/session-window.test.js frontend/src/features/auth/session-window.browser.test.js
failed twice on archived 64484fd with 429 instead of 200 and a password form
instead of Retry. Both passed after the change. Local in-memory auth tests
cover steady authenticated reads, excess traffic, IP isolation and revoked
cookies. Chromium tests cover the real session client receiving a simulated
429 then a valid session on desktop and touch. 98 auth and limiter tests
passed. Build passed. Staging verification pending.

Railway staging 5dd5cc1, December 18 hosted follow-up. Remote and deployed
SHA matched, readiness passed and JS/CSS entry assets matched local build.
134 session reads (68 desktop and 66 touch) returned 200. No second loads
required. 1440×900 and emulated 390×844 Chromium. Nine standard, two pinned
and three shared views on each layout. Staging GPT-5.4 mini configuration,
no mocks. 92 first submissions and 34 expected follow-ups, one server attempt
each. 90 reports and two correct unknown-payment answers. Chino demo data
unchanged from December 15, same coverage limits for unconfirmed payments
and missing stock rules. No provider-side trace or physical phone test.
Read-only source comparisons, touch scroll and price previews passed.
bash /tmp/session18/finalcheck from /tmp/session18 passed. Session-retest.html
alongside Staging-report-audit.html contains 132 verified screenshot links.

### 2026-12-18 · Staging positive overdue and minimum-stock audit

Requested persistent staging test records and full live Ask and Reports
retest. Railway 5dd5cc1, DEMO Chino only. After rollback rehearsal, a
scoped QA database transaction reserved three invoice numbers and created
three isolated test vehicles, closed workorders, historical invoices and
issue events with automatic payment tracking. QA-261218-1 through -3.
Office API recorded two simulated receipts and set minimums with alerts
for FS19915 3, AIR 4, OIL 4 gal, TIRE 2 and LF14000NN 4. No target levels,
outbound messages, real funds or stock movements. Three alerts. Existing
records unchanged. Nine invoices USD 5,059.93, confirmed payments 550.25,
confirmed overdue 2,155.90. Six prior histories unconfirmed. 13 workorders,
11 closed. No production change.

Chromium 1440×900 and touch emulation 390×844. Nine built-in views, two
pins, three shared reports per layout. Staging GPT-5.4 mini configured,
live requests without mocks. 95/96 Ask cases passed first time. See
F-20261218-ASKDUE01 for one unexpected echo. 96 verified reports after
one resubmission. 38 expected follow-ups. 141 successful session reads.
bash finalcheck and python3 preserve.py passed in /tmp/stagepositive18,
including explicit case inventory and after-run source comparison.
Staging-positive-audit.html beside Session-retest.html, 137 links checked.
No physical-device or provider-side trace verification.

### 2026-12-18 · Ask due inspection selection

F-20261218-ASKDUE01. Requested fix, staging push and live first-attempt
audit. The earlier staging capture showed a valid office shop and period.
node --test src/server/modules/ask/ask-provider.test.js failed the echo
regression on archived 5dd5cc1. The guided schema now fixes the selection
and uses the active period for a bare request. A qualified request keeps
vehicle type and named shop clarification. The provider and report-focus
tests passed 20/20. npm run test:ask:db passed 66/66. Hosted verification
pending.

December 18 hosted follow-up for F-20261218-ASKDUE01. Independent review
and npm run test:reports:browser passed before push. origin/staging and
Railway SHA 7989d28 matched, readiness and asset checks passed. Signed-in
1440×900 desktop and 390×844 touch Chromium. First submissions passed for
Inspection report, Inspections and Report → Inspections → Due inspections.
All three Chino inspections lacked due dates. node --env-file=.env
/tmp/due18/positive.mjs separately verified the hosted plan against temporary
local tables, counting two due records and excluding completed, cancelled,
future, missing-date and other-shop rows. Rolled back afterward.

bash finalcheck from /tmp/due18 passed. Staging GPT-5.4 mini configured,
live provider paths, no mocks or repeated submissions. 100 reports, 38
expected follow-ups, one server attempt per message. 143 successful session
checks. Nine standard, two pinned and three shared views on each layout.
Source extracts unchanged. 141 verified image links in Due-inspection-retest.html
beside Staging-positive-audit.html. No physical phone or provider-side trace.

### 2026-12-18 — Staging overdue inspection fixtures and full Reports and Ask retest

Railway staging 67e1286, Chino demo shop. Created unassigned weekly
INS-000004 through INS-000006 on QA-261218-1 through -3 via the office API,
due December 8, 12 and 16 respectively. All open and past due in PostgreSQL.
Three prior inspections unchanged. Only the inspections extract changed
during setup. The fixtures remain on staging.

Signed-in Chromium desktop 1440×900 and emulated touch 390×844. Nine standard,
two pinned and three shared views each. Live Ask with GPT-5.4 mini configured,
no mocks. Of 102 first submissions, 100 yielded reports including 38 after
expected follow-ups. Two direct overdue prompts stalled (ASKDUE02). All six
guided due cases returned three, one per vehicle, oldest December 8. Singular
copy issue ASKDUE03. Six inspections requested, three currently due. All 140
messages had one worker attempt each, 148 successful session reads. No
provider-side trace or physical phone. Outside repair chart ordered its seven
unknown costs differently across layouts. Labels and values matched.

In /tmp/duepositive18, python3 inspections.py and bash finalcheck validated
the above outcomes including both failures, 148 chart points per layout and
unchanged post-setup source extracts. The original 100-case interim checker
excluded the extra direct conversations. The extended check includes both.
Purchases USD 2,174.00, charges USD 5,059.93, known payments USD 550.25,
confirmed overdue USD 2,155.90, six histories unconfirmed. Three low stock
items. Empty results only verify absence. Overdue-inspections-staging.html
includes 143 verified screenshot links. No product changes or deployment.

### 2026-12-19 — ASKDUE02 and ASKDUE03 staging verification

Railway staging f0d25ea. Signed-in Chino demo office and authorized admin,
Chromium 1440×900 and 390×844 touch emulation. Live Ask configured with
GPT-5.4 mini. Both direct December by-vehicle questions and all six picker
cases returned the three open inspections, one per QA truck. December 8
was oldest. Chart, summary and hover/tap labels used the correct number.

In /tmp/ask19, bash finalcheck passed 102 Ask cases, 38 expected follow-ups,
140 messages with one worker attempt each, and 145 successful session reads.
Nine standard, two pinned and three shared views per layout. 151 chart
points checked per layout. Source extracts unchanged. USD 2,174 received,
5,059.93 charged, 550.25 known payments, 2,155.90 confirmed overdue.
Six payment histories remain unconfirmed. Three parts at saved minimums
or below. No populated-case claim for empty sources, physical phone test
or provider-side trace. Ask-staging-Dec19.html links 145 screenshots.

### 2026-12-20 — Populated the previously empty staging reports

Railway 3e5b49f, Chino demo shop. QA20 staging-only data remains in place
after a transaction rehearsal and source comparisons. WO-QA20-LABOR on
QA-261218-1 has 45 and 75 minutes by the active demo mechanic. Two plans
were created, one resolved and one cancelled. QA20-DEF received 20 gal
directly for USD 65. Two standalone fills consumed 4 gal costing USD 13.
16 gal remain. Six existing stock records, alerts and invoices matched.
Two synthetic company-wide archive orders list five filters and four seals.
No Odoo sync was performed. These listings do not establish usage.

Compared all 11 previously empty cases to December 19. All returned data
at 1440×900 and emulated 390×844. Signed-in real Ask with GPT-5.4 mini
configured. /tmp/ask20 bash finalcheck, python3 complete.py and python3
verify-new.py passed. 102 reports, 38 expected clarifications, 140 messages
with one worker attempt each, 145 session checks, 169 chart points per
layout. Nine standard, two pinned and three shared views per layout.
Source snapshots unchanged during testing. See Ask-staging-Dec20.html
for 145 screenshots. ASKUNITS01 and ASKUSD01 remain open. No physical
device or provider-side trace. No application code changed.

### 2026-12-20 — ASKUNITS01 and ASKUSD01 display verification

Railway staging e315696. Signed-in Chromium 1440×900 and 390×844 touch
emulation, live Ask configured for GPT-5.4 mini. Local Ask and Reports
tests passed 158/158 plus npm run build. In /tmp/display20, bash finalcheck
verified count labels, USD cents through hover and tap, unchanged unit
prices, 102 Ask reports, 38 expected clarification turns and one worker
attempt per message. 145 successful session checks. Nine standard, two
pinned and three shared views per layout. All eleven previously empty
cases populated. 169 chart points per layout. The outside repair chart
ordered unknown costs differently, with matching values by vehicle.
Source extracts unchanged. Ask-staging-Display20.html links 147 screenshots.
No physical phone test or provider-side trace.

### 2026-12-20 — Floating Ask launcher and bottom sheet

Requested a bottom-right chat icon and centered, upward-opening Ask sheet.
Replaced the staff rail, header, office phone and admin menu entries with
one launcher. The Reports Ask tab retains its scoped workflow and suppresses
the duplicate launcher. Kiosk exclusion retained. Global conversation
history also opens from the bottom. Desktop and phone Chromium fixtures
verified preserved draft and URL, focus return, navigation clearance,
reduced motion and sheet entry/exit. Observed at 320, 390 and 1440 px.

The four updated launcher checks failed on the prior layout and passed
afterward. node --test --test-concurrency=3 frontend/src/app/ask-assistant.browser.test.js frontend/src/features/office/office-viewport.browser.test.js frontend/src/features/ask/*.test.js frontend/src/components/layout/role-navigation-rail.test.js
passed 148/148. npm run build passed. Local UI fixtures only. No staging,
physical phone or live model checks in this change.

### 2026-12-20 — Purchasing bill and original (F-20261220-BILLPANE01)

Requested centered, distinct bill and in-pane original. Local Chromium fixture
verified bounded width and gutters at 2016, 1366, 390 and 320px. View original
decoded the image without navigating. Back to invoice restored totals.
No hosted or physical-device check. PDF display untested.

### 2026-12-20 — Staging Purchasing retest (BILLPANE01, BILLPROVIDER01)

Pushed f48e981. Signed-in in-app browser tested descendant 263f740.
Image opened in place, zoomed and returned to same total. PDF showed
fallback only, though download matched upload. Test PDF remains failed
in AZ yard after provider error. No approval or receipt submitted.

### 2026-12-20 — Compact Purchasing documents and PDF preview

BILLPANE01 and BILLPROVIDER01. User requested narrower paper on both sides.
Local Chromium verified 540px cap at 2016×1139, divider extremes, matching
unlinked card and mobile fit. Retained staging QA PDF rendered locally in
the original pane under unchanged CSP even with failed extraction status.
A separate provider failure test produced a review-required local OCR draft.
Combined focused suite 114/114. Production build passed with chunk size warning.
No hosted changes, physical device test or live OCR/provider call in this pass.

### 2026-12-20 — Compact Reports and Ask selector

F-20261220-REPORTTABS01. Requested more room for both views. Local
Chromium fixtures verified a 132×32 desktop selector, keyboard switching,
and 132×48 on emulated touch with 44px buttons. Reports toolbar ends 12px
higher at both widths. Ask starts 50px higher on desktop and 22px higher
on phones. No changes to saved conversations or report data. Railway staging 03666f6, Dec 20. Signed-in Office and Admin passed
Reports to Ask and back, report reload, visible composer and no horizontal
overflow at 1440×900 keyboard and 390×844 emulated touch. Selector measured
132×32 and 132×48 respectively. Evidence in /tmp/selector.yINTS8/live.
Physical device untested.

## 2026-12-20 — Floating Ask and staging report audit

- Verified staging 263f740 with signed-in office and admin accounts, 1440×900 and emulated 390×844 touch. All 104 report answers and 38 expected clarifications ran once. Checked 172 chart points per layout, nine report views, two pinned and three shared reports. Source extracts unchanged. History opened left on desktop and briefly showed a false empty state. Evidence in /tmp/livefloat20/outcome.
- Updated request supersedes the centered sheet. Expand from the launcher, minimize while working, keep ordinary replies inline and link generated reports. A copied link requires the signed-in user's existing access.
- Local Chromium verified corner placement, saved history, delayed responses, progress while minimized, navigation, one send and reopening a specific older report via link. Local build passed.
- Staging 6f00a12, Dec 20. Railway success. The two layouts above passed 52 paired Ask scenarios with 38 follow-ups, two plain chat answers and 149 session checks. All 144 message runs had one worker attempt. Real configured service, no per-message provider trace. All six linked reports matched in another tab. Both clients displayed progress while minimized, restored a saved conversation and returned focus. Nine report views, five saved/shared reports, 172 chart points per layout and unchanged source extracts passed. Evidence in /tmp/livefloatfixed20/outcome. Phone is Chromium touch emulation. Forced failure and workorder navigation cases were local fixtures.

## 2026-12-20 — Minimized Ask notification

- Requested a small ready indicator that opens the completed conversation.
- F-20261220-ASKREADY01. Local Chromium fixtures at 1440 and emulated 390 verified spinner to green check, reopening and clearing, direct report link, and no false ready state for unavailable results or failed reads. The badge belongs to the current mounted chat. No cross-tab or reload persistence. No hosted changes.

### 2026-12-20 — Deployed Purchasing verification

BILLPANE01, PDFRANGE01 and BILLPROVIDER01. Pushed 2694fee. On 03666f6
the JPEG and PDF previews worked but a fresh PDF extraction still failed.
Deployed 5b4ca36 on junior and invoice-ocr. Signed in at 2016×1139, checked
30/50/70 splits, existing QA purchase order and unlinked invoices separately.
Both originals opened inline and zoomed to 125%. After reload the new AZ yard
QA-BILLPANE-1220 PDF draft matched QA TEST SUPPLIER, 12/20/2026, USD,
QA-TEST-001, QA preview part, qty 1 at 12.50, subtotal/total 12.50, zero tax
and shipping. No PO or unit supplied. Confirmed needs_review, local_generic,
pdfium:4.30.0, native-table-v1, no error and no review timestamp. Remote
provider unavailable. No order created, inventory received or bills approved.

### 2026-12-20 — Remote invoice authentication check

BILLPROVIDER01. Provider-only calls from the workspace using junior staging
configuration failed HTTP 401 invalid_api_key on synthetic JPEG and PDF.
No hosted uploads in this diagnostic step. The prior QA draft used local
PDFium. Five provider policy tests passed. Replacement key and fresh
signed-in staging proof remain pending.

## 2026-12-20 · Purchasing invoice review in place

INLINEREVIEW01. On signed-in staging the QA PDF review link displayed the
source and a separate review form, replacing both purchasing panes. No approval
was submitted. Requested behavior keeps the bill and purchase order visible.
Local Chromium checks with synthetic responses verified the same document
during editing, original image preview, discard confirmation, narrow layout
and approval without receipt posting. A direct PDF draft retained corrections
through page navigation and a rejected review. The same retry key was reused
until edits changed. Hosted save and reload remain unverified. BILLPROVIDER01
remains separate. A repeat staging credential check returned invalid_api_key.

## 2026-12-20 — Ask launcher status colors

- Updated design for F-20261220-ASKREADY01. The off-white launcher swaps its blue chat icon for a blue loading ring, then a blue check with a separate plain green dot. Opening the finished chat clears the dot.
- Local Chromium at 1440 and emulated 390 verified all three states and reopening via the dot. The launcher browser suite passed 2/2 and npm run build passed. No hosted verification for this change.

### Staging retest on e3d9b8d, Dec 20
INLINEREVIEW01 verified in signed-in AZ yard Purchasing. Both QA bills stayed
beside the unlinked PO pane through editing and original preview. Approved,
reloaded and reopened QA-REV-PDF-1220 and QA-REV-JPG-1220 from the inbound list.
Six PDF edits and nine JPEG edits matched the database at version 2, zero
inventory receipts. The PDF used hosted PDFium. The initial JPEG failed
(BILLPROVIDER01), so an isolated fixture used local Tesseract with the generic
parser and the same JPEG bytes via the repository. Remote AI remains unverified.

## 2026-12-20 — Ask notification staging check

- F-20261220-ASKREADY01. Railway deployed 32f9b85. Real staging Ask configured for gpt-5.4-mini. Chromium desktop and touch emulation passed the minimized answer and inspection report paths. Desktop clicked the launcher and phone tapped the dot. Reopened messages and links matched the originating conversation and message IDs. All four cleared on read without resubmission. Both reports listed three overdue vehicles. Evidence in /tmp/asknotifyship20/verified. No physical device or individual provider trace verification.

## 2026-12-20 — Floating Ask panel

- User requested an uncluttered chat and yard selection through conversation. F-20261220-ASKPANEL01. Removed the company picker, shortened scope to one line and added editable question suggestions. New questions with a yard in another authorized company open a separate conversation. Shared yard names require a company name. History can reopen earlier conversations across authorized companies.
- Local Chromium fixtures at 1440, 390 and 320 checked button alignment and size, draft editing, duplicate names, switching companies, history, mixed-company prevention and supplier names. No hosted, real AI or physical-device test for this revision.

## 2026-12-20 — Named yard staging audit

- Railway 2044c5b, real staging AI, signed-in office demo company, 1440×900 and emulated 390×844. Each layout opened the new panel, filled a suggestion, opened a completed notification, switched stock from Pomona to Chino in one conversation, opened report links and restored the original from History. Both returned three Chino overdue vehicles and 14 Chino workorders. Pomona stock had one item versus seven at Chino. All quantities and status groups matched unchanged staging extracts.
- Eight conversations, ten submissions and ten worker attempts. Nine matching reports. Desktop requested clarification for a complete Pomona overdue question. See F-20261220-ASKDUEYARD01 and /tmp/askyard20/outcome. Multi-company switching had local fixture coverage only. No physical phone used.

## 2026-12-20 — Ask overdue inspections by yard, Railway staging 739304b

Requested first-attempt verification of F-20261220-ASKDUEYARD01. Live AI,
signed-in Chromium 1440×900 and touch emulation 390×844. The original
December Pomona prompt now returns zero, Chino returns three, and switching
back returns zero. Verified minimized notification, report links, history,
reset and stock switches against unchanged staging source data. 11/12
first submissions passed. Desktop Chino workorders requested clarification
(F-20261220-ASKJOBYARD01), mobile returned 14. No retries or physical device.
Evidence in /tmp/dueyard20/outcome, attempts.json and Ask-yards-739304b.html.

## 2026-12-20 — Chino workorders, staging 59e10da

F-20261220-ASKJOBYARD01 passed the original first question on signed-in
1440×900 Chromium and 390×844 touch emulation with live AI. Verified 14
created in December, status counts, notification, link and restored chat.
Both inspection switches passed. Ten of twelve first attempts passed.
Mobile Pomona stock and its dependent follow-up missed expected reports
(F-20261220-ASKSTOCKYARD01). Read-only source snapshots matched before
and after. See /tmp/jobyard20/outcome and Ask-yards-59e10da.html.

## 2026-12-21 — Stock by yard, Railway staging 16132a9

F-20261220-ASKSTOCKYARD01 passed on desktop and emulated mobile Chromium.
Live AI and read-only staging source comparisons, 12/12 with one submission
and one worker attempt each. Pomona returned two units of DEMO-FS19915.
The Chino follow-up returned three of that part among seven parts totaling
20 ea and 21 gal. Stock notifications, links, history, Chino workorders and
overdue inspection switches matched expectations. No source changes detected.
See /tmp/stockyard20/outcome and Ask-yards-16132a9.html. Separate local
browser timing concern recorded in F-20261221-ASKBROWSERTIME01.

## 2026-12-21 — Ask polling test, staging bfcc00d

F-20261221-ASKBROWSERTIME01 addressed in the browser fixture. Live signed-in
1440×900 and touch-emulated 390×844 Chromium used real timers and AI.
12 submissions, 12 single-attempt reports across eight chats. Verified
stock per part and unit (Pomona 2 ea, Chino 20 ea and 21 gal), 14 Chino
workorders by status and three Chino versus zero Pomona overdue inspections.
Notifications, links, yard switches, reset and restored history passed.
Source snapshots unchanged. See /tmp/askclock21/verified and Ask-yards-bfcc00d.html.

## 2026-12-21 — Floating Ask close animation

F-20261221-ASKFLASH01 reproduced locally in a Chromium browser fixture.
Minimize, Escape and outside dismissal briefly restored backdrop opacity.
After the CSS fix, all 12 frame traces in Chromium and WebKit at 1440×844
and touch-emulated 390×844 faded without a rebound. Focus restoration,
reduced motion, draft retention and notifications passed in the Ask tests.
Evidence in /tmp/askflicker21. No staging or physical device verification.

## 2026-12-21 — Ask close animation on Railway staging 0a58256

F-20261221-ASKFLASH01 verified on signed-in desktop 1440×900 and mobile
touch emulation 390×844. Chromium and WebKit minimize, Escape and outside
dismissals plus Chromium live chat minimizes yielded 24 exits, 533 sampled
frames and no opacity rebound. All 12 live AI requests returned the expected
reports in one attempt. Quantities and units, workorder status counts,
inspection yard switches, links, notifications and saved chats passed.
Source records unchanged. Evidence in /tmp/flashship21 and Ask-yards-0a58256.html.
No physical phone test.

## 2026-12-21 — Ask input focus

F-20261221-ASKRING01 verified locally in Chromium at 1440 and touch-emulated
390 and 320 widths. The floating composer retains a blue rounded outer
border with no inner shadow, border or outline. Empty and typed screenshots
in /tmp/askring21. No deployment or physical phone test.

## 2026-12-21 · Ask pause and resume · local QA

Requested one composer action and removal of inline Cancel. Verified the
working and paused states, draft retention, minimize/reopen, report scope
and late response recovery. Queued work waits. An active provider call may
finish while paused. Its output is held until access is checked at resume.
The history race found in review is covered by interleaved concurrent resumes.
See F-20261221-ASKPAUSE01 and F-20261221-ASKHISTORY01.

- node --test frontend/src/app/ask-assistant.browser.test.js frontend/src/features/ask/*.test.js src/server/modules/ask/*.test.js src/server/routes/ask.routes.test.js
  passed 279 with 19 skipped. Browser checks failed before the controls and scope changes.
- npm run test:ask:db passed 66 on disposable PostgreSQL after the initial
  pause and history regression failures. Includes migration 237.
- /tmp/askpause21/e2elog2 records one worker attempt and one reply per
  local Chromium session at 1440×900 and touch-emulated 390×844 with a
  QA user, local API, real worker and simulated interpretation. No physical
  phone, production data, live model, staging deployment or business DB migration.

## 2026-12-21 · Ask controls · Railway staging 37647d3

F-20261221-ASKPAUSE01 and F-20261221-ASKHISTORY01. Railway deployment
cfe753c3-6a96-459e-b920-aa452700be93 succeeded. Migration 237 matched the
file SHA-256 and validated the status constraint. Pre/post status counts for
1,582 existing runs matched before testing. The signed-in Office demo account
used the staging AI provider and actual DEMO data. Five Chromium submissions
across 1440×900 and 390×844 touch emulation each had one message, one Pause,
one Resume, one worker attempt and one reply. Both widths covered an active
resume and a minimized pause held past completion. Draft and report links
survived. December Chino workorders matched SQL (11 closed, 1 accepted,
1 in progress, 1 open). Pomona stock matched DEMO-FS19915, 2 ea.
Evidence in /tmp/shippause21/{live,cross/live,quick/live,before,after}.
No physical phone or production test.

## 2026-12-21 · Reports Ask composer · local Chromium

F-20261221-ASKPILL01. Requested matching floating Ask. Verified a shared
round arrow, empty/typed states and one outer focus border. Before the fix
node --test --test-name-pattern='Reports Ask occupies' frontend/src/features/ask/ask-chat-layout.browser.test.js
failed at 1440, 768, 390 and 320. Afterward all 98 passed with
node --test frontend/src/app/ask-assistant.browser.test.js frontend/src/features/ask/*.test.js
and 10 focused tests passed with the same patch applied locally to staging
source 37647d3, including chat pins. No hosted or physical phone test.

### Ask staging check · 2026-12-21 · f0405d7

F-20261221-ASKPILL01. Both signed-in surfaces returned Chino 14 workorders
at 1440 and Pomona DEMO-FS19915 stock 2 at touch-emulated 390. All four
first submissions matched SQL, paused and resumed once, and opened the
report. The 54px bars matched except for inherited font stacks and arrow
sizes. New rendered icon and font checks failed then passed in both views.
node --test --test-name-pattern='Reports Ask occupies|floating Ask keeps' frontend/src/app/ask-assistant.browser.test.js frontend/src/features/ask/ask-chat-layout.browser.test.js
See /tmp/shipbar21/{live,red,green}. Follow-up style change verified locally.

### Ask staging verification · 2026-12-21 · 66f9b83

F-20261221-ASKPILL01 fixed on Railway staging deployment 08299b09-f22d-4936-8fe6-ac6d52c65ecb.
Chromium 1440×900 and touch emulation 390×844, Office DEMO. Both views
matched on measured empty and typed styles including 20px SVG, system font,
44px button, 54px bar, single blue border. Width followed available space.
All four fresh AI submissions had one worker attempt and one published
reply after pause/resume. Reports opened and matched underlying SQL rows
(Chino December workorders 14, Pomona stock DEMO-FS19915 2). Floating
minimize/reopen preserved drafts and held results. No physical device.
Evidence /tmp/shipbar21/final/{live,compare.py,deploy} and screenshots.

## 2026-12-21 · Staging 66f9b83 · full Ask and Reports checks

Signed-in staging Office and Admin DEMO, live provider, Chromium 1440×900
and touch-emulated 390×844. 32 capabilities × 2 views × 2 widths. Each of
128 fresh chats had a single submission, worker attempt and reply. 122 passed
first time. Five clarifications and one shortened date range. Reports Ask
31/32 on each width, floating Ask 29/32 desktop and 31/32 mobile.
See F-20261215-ASKARCHIVE01, F-20261220-ASKJOBYARD01 and F-20261221-ASKMONTH01.
Separate 14 additional requests included four company archive access errors,
four successful floating archive queries, four matching combined repair
breakdowns and two successful workorder rechecks. All nine standard views
checked at both widths. Database checks used read-only staging snapshots.
No wrong numerical result found among the 123 initial reports. Dec 1–21
purchase tables, charts and metrics matched the full month in this data.
No physical device, export or exhaustive permission and filter testing.
Scripts and captures in /tmp/fullask21, including go.mjs, native.mjs,
rich.mjs, attempt.mjs, check, native.py, partsNative.py, verified and shots.

## 2026-12-21 — Staging Ask retest, c659dd6 then 5636c3d

First run 126/128. Added regression cases for explicit inspection counts
by yard and daily direct receipts. Both failed before the follow-up and
passed after. Final Railway 214bd927, live GPT-5.4 mini, staging demo data,
Chromium 1440×900 and touch 390×844. Reports Ask 64/64, floating mobile
32/32, floating desktop 31/32. The first available stock request failed
with ASK_PROVIDER_INVALID. Separate identical fresh prompt succeeded and
is excluded. 14 supplemental cases passed and all nine standard views
checked at each width. Compared source records, scopes, periods, rendered
reports, links and attempt counts. No physical phone or exhaustive filters.
Evidence /tmp/fixthree21 and /tmp/fixthree21b, including verified, attempt.log,
native-verify, shots and probe. Local post-deployment record only.

## 2026-12-21 — Staging 7536a6d available stock

F-20261221-ASKAVAILPROVIDER01 passed all four fresh cases after 6a14eab
and 7536a6d. Staging GPT-5.4 mini, 1440×900 and 390×844 touch Chromium.
127/128 first attempts. F-20261221-ASKMONTH01 reopened for unit cost.
Nine standard views at each width and 14 additional comparisons verified.
Four combined reports had different row ordering from a standalone cost
report. Full rows matched by ID. See /tmp/avail21b/verified, verified-id
and native-verify. No physical devices tested. A local 1440px chart focus
test timed out once, then passed alone and in the rerun (367 pass, 19 skip).

## 2026-12-21 — Ask answer visibility, ASKANSWER01

User screenshot and local Chromium desktop fixture show title-only chat
when a report contains the amount. Opening saved QA history displayed
the pane without a click on View report. Back left no amount in chat.
Localhost:4173 required sign-in. No signed-in query or persistence check.
Requested simpler answers. Inline presentation remains unimplemented.

## 2026-12-22 — Ask cross-surface baseline, F-20261221-ASKANSWER01

Current local source. Chromium saved-history replay using the first 13
lines of ask-workspace.browser.test.js harness with variant switched
between workspace and panel, mapping Dec 21 /tmp/avail21b/runs outputs
to assistant messages. 128/128 title-only first paragraphs. No new
staging calls. Localhost:4173 /api/ask/context returned 401, no signed-in
live provider check. explicitRecordQuery resolved “list purchase orders
this month” for Dec 1–22 but returned null for “show me purchases this
month” (fallback still possible). Low stock and overdue clarification
probes returned rule choices. No new design implemented.
node --test --test-concurrency=3 frontend/src/features/ask/*browser.test.js frontend/src/app/ask-assistant.browser.test.js src/server/modules/ask/*.test.js
285 pass, 19 skipped. node --env-file=.env scripts/qa/run-ask-integration.js
66 pass, no skips, disposable PostgreSQL including saved results, permission
checks and export. Logs /tmp/ask-plan22-19170.log and /tmp/ask-plan-db22-*.log.

## 2026-12-22 — Answer-first Ask, F-20261221-ASKANSWER01 / F-20261221-ASKMONTH01

Local branch codex/developer-integration, dirty checkout based on 2694feeed.
Disposable loopback PostgreSQL and Chromium at 127.0.0.1:42837 with isolated
cookie prefix and QA admin. Original localhost:4173 and inventory untouched.
Initial UI smoke sent purchase typo and workorder-count questions through
both surfaces at 1440 and 390. Separate 49-question authenticated API run
used a seeded supplier and seven POs. All 32 analytics plans selected the
expected metric. 15 record queries returned a result or an empty state.
Parts and vehicle histories asked for the part or unit. The analytics
dataset was sparse. The 49 requests ran once, not four separate times.
Named December 2026 unit cost covered Dec 1–31. Staging retest outstanding.

Final built client reopened all 49 saved chats via History on both surfaces
at 1440 and 390 (196 checks), expanded the purchase list, and exercised
Make a report and Back whenever a report or record result existed.
Also replayed 128 populated Dec 21 saved analytics snapshots with intercepted
history responses, 32 per surface/width. Checked visible answer, no automatic
pane, no horizontal overflow. Browser fixtures additionally cover 320px.
Actual hosted provider output can vary. No production, hosted deployment or
physical phone tested. Evidence in /tmp/askinline.c5t1FL (matrix.log,
follow2.log, replayed2.log, live*.json, saved*.json and screenshots).
Snapshot projection adds no model or database round trip. Local timing over
1280 formatter calls measured about 0.04 ms p95, not end-to-end latency.
PO search uses order creation, supplier and number. Received amounts remain
separate from order commitments, payments and supplier bills.

RED and GREEN commands (local working directory at repository root)
- node --test --test-name-pattern='inline answers|ordinary purchases|worker persists the answer' frontend/src/features/ask/ask-workspace.browser.test.js src/server/modules/ask/ask-worker.test.js
  Eight original failures in /tmp/ask22red then eight passes /tmp/ask22green.
- node --test src/server/modules/ask/ask-inline*.test.js
  RED /tmp/ask22red2 and /tmp/ask22red3 for projection, ranking and history.
  An additional archive-only fixture reproduced missing date evidence.
- node --test src/server/modules/ask/ask-{provider,record-query}.test.js
  Purchase typo, report followup and month regressions in /tmp/askintent-red.log,
  /tmp/askintent-record-red.log. 60 list paraphrases cover six local periods.
- node --test --test-name-pattern='explicit report opens on completion' frontend/src/features/ask/ask-workspace.browser.test.js
  4 failures then 4 passes, including explicit refusal of a report.
- node --test --test-name-pattern='usage dollars show cents' frontend/src/features/ask/ask-report-layout.browser.test.js
  Adjacent tooltip intercepted hover in /tmp/askhoverred. Passed after fix.
- npm run test:ask:db (67 passed, 0 skipped) includes access revocation, history,
  report persistence, purchase date boundaries, sharing, pinning and export.
- npm run build -- --outDir /tmp/askinline.c5t1FL/frontend/dist --emptyOutDir passed.
- node --test --test-concurrency=3 frontend/src/app/ask-assistant.browser.test.js frontend/src/features/ask/*.test.js src/server/modules/ask/*.test.js frontend/src/features/reports/*browser.test.js
  Initial hover failure and history fixture mismatches retained in
  /tmp/ask22verified{,2}.log. Updated the mock history to supply record,
  completion date, source and status as the historical query does.
  Final independent rerun /tmp/ask22verified3.log 359 passed, 0 failed,
  19 gated skips. DB suite above ran separately. No changes to the running
  4173 app. Temporary test app stopped and disposable database dropped.

### 2026-12-21 — Personal Reports Ask history

F-20261221-ASKSIDEBAR01. Signed-in localhost Office reopened a saved thread
and started a blank conversation at 1440 and 390. User requested one-way
hover motion and collapsible chat groups. Local browser fixtures verified
the loop, reduced motion, leading pin actions without selecting a chat,
draft preservation, failed pin recovery and per-user collapse on reload.
Pinned chats survive the 100-recent window. Unpinning restores original
activity order. Desktop rail stays independent of the chat scroll.

## 2026-12-21 · Ask explicit scope and month regression

On staging 66f9b83, 122 of 128 first submissions passed. Five requested
clarification and one cut December off at the 21st. Separate company-wide
archive checks failed with ASK_ACCESS_REVOKED in Reports. Evidence in
/tmp/fullask21. See ASKARCHIVE01, ASKJOBYARD01 and ASKMONTH01.
Local node --test src/server/modules/ask/ask-provider.test.js reproduced
six incorrect interpretations and passed all 34 checks after the fix.
npm run test:ask:db on disposable PostgreSQL reproduced the single-shop
conversation failure and passed 67 checks after the fix, including role
revocation. No schema or permission changes. Evidence in /tmp/fixthree21.

## 2026-12-21 — Staging c659dd6, explicit scope verification

The original archive, purchase and workorder prompts passed in both chats
at 1440×900 and 390×844 touch Chromium. Live staging 126/128 first tries,
14/14 supplemental and nine standard views at each width. Inspection count
by yard needed clarification once and non-PO direct receipt value used a
partial month once. Evidence /tmp/fixthree21/verified and native-verify.
Both variants reproduced in provider regressions before extending explicit
count and calendar handling. Separate deployment verification required.

## 2026-12-21 — Named-shop stock availability

F-20261221-ASKAVAILPROVIDER01. 5636c3d first run 127/128 on staging.
Desktop floating Ask failed once and succeeded separately. Local regression
coverage now distinguishes available from on-hand stock when a shop is
specified. Live release checks pending.

### 2026-12-22 — Signed-in staging Ask, second clarity pass

The request was to simplify every Ask question and verify desktop and phone in both Reports and the floating assistant. Railway junior staging ae8d6bc, synthetic office and admin users, Chromium 1440×900 and touch-emulated 390×844. No stock or financial writes. Direct questions stayed inline. The purchase typo showed three December orders with supplier and creation date. The one-day purchase question showed USD 2,174.00 on Dec 6. An explicit report opened. F-20261222-ASKCLARITY01 records issues found in the actual output including a missing comparison period and broken mobile identifiers despite zero horizontal overflow.

Regression commands in the staging integration checkout
- `node --test src/server/modules/ask/ask-inline-analytics.test.js` failed on grouped counts and unknown costs, then on the empty period and paired dates before their respective fixes.
- `node --test src/server/modules/ask/ask-inline-records.test.js` failed on padded quantities and missing exception status. A comparison with no additive total also failed before preserving the populated side. Both formatter suites passed 25/25 after fixes.
- `node --test --test-name-pattern='phone keeps purchase' frontend/src/features/ask/ask-workspace.browser.test.js` initially passed in a shell wider than staging. With the observed 247px content width both variants failed on split IDs before the change and passed afterward.
- `node --test --test-concurrency=3 frontend/src/app/ask-assistant.browser.test.js frontend/src/features/ask/*.test.js src/server/modules/ask/*.test.js frontend/src/features/reports/*browser.test.js` passed 373 with 19 database skips. Separate disposable database suite on the initial integration passed 68.

### 2026-12-22 — Ask hosted verification on Railway junior staging

First pass ae8d6bc returned 226/228. The two desktop timeouts are retained in F-20261222-ASKSUBMIT01. After the clarity fixes a fresh 28a6fc1 run used 57 prompts in Reports and floating Ask at both 1440×900 and touch-emulated 390×844. Staging demo staff sessions, live provider and real authorized records. 228/228 first submissions received one worker attempt and one assistant reply each. All 128 analytical checks across 32 measures reconciled to read-only staging sources. The remaining 17 lookup families and 8 additional prompts covered each layout. Record presentation was compared with the authorized responses. No horizontal page or chat overflow. Show all worked 56 times. Only four explicit report requests auto-opened. No production or physical-device check.

Median submit-to-result was 22.65s and maximum 33.18s with eight concurrent test contexts. This is a batch timing, not an isolated latency benchmark. The unsupported forecast prompted clarification without inventing sales. One balance answer led with the highest known amount while explaining that the total was unknown. See F-20261222-ASKCLARITY01 for the remaining narrow label follow-up. Local regression command `node --test --test-name-pattern='phone keeps purchase' frontend/src/features/ask/ask-workspace.browser.test.js` failed twice and passed twice after CSS correction. Same full suite as above passed 374 with 19 skipped. Evidence in /tmp/askship22.LJZhku/final.

### 2026-12-22 — Final narrow layout verification

Railway junior staging 96162d5 ready with database available. F-20261222-ASKCLARITY01 verified. Reopened the 228 saved conversations from the 28a6fc1 run via a test-supplied history index pointing at real staging IDs, using the authorized hosted conversation endpoints. All summaries matched, no page or chat overflow. Fresh UI submissions on 96162d5 covered both purchase wordings, service plans and inspection counts on all four surfaces. 16/16 single attempts with one reply. Phone screenshot confirmed intact label, PO number and date. F-20261222-ASKSUBMIT01 did not recur, original cause unconfirmed. These were Chromium viewports, no physical device. Searchable evidence and screenshots saved locally in Codex visualizations. This final note postdates the push.

### 2026-12-22 — Ask answer usefulness, F-20261222-ASKVALUE01

Requested each purchase amount, overall total, and useful facts for all Ask questions. The previous QA checked display against the snapshot, so it did not detect fields absent from the snapshot. The original December demo list had three POs. Read-only scoped order lines gave USD 494.00 ordered and USD 176.00 and 1,998.00 received. The merchandise total on the orders is USD 2,668.00. The received-value question has a separate answer of USD 2,174.00.

Locally verified both the answer and View results. PO date scope uses creation time. Unknown amounts are distinct from zero. Placed totals exclude drafts, orders awaiting approval and cancellations. The first ten matching orders remain available, with totals over up to 5,000 matches. Above that bound the preview subtotal is explicitly limited to shown records. Money stays separate by currency. Latest invoice issue status, reviewed supplier amounts, estimate exceptions, listed payment adjustments, fill units, receipt dates, task kind and inspection outcomes inform the previews. Financial analytics retain their separate confirmation and coverage rules. Old saved orders without prices prompt another question rather than fabricating amounts.

Evidence at /tmp/useful.MbAL. Baseline failures included absent purchase prices, omitted totals in View results, a missing reviewed bill field, payment scope wording and a split monthly date range. Unit and integration negatives include excluded shops, cancelled and draft orders, missing prices, mixed currencies and truncated previews.
- `node --test src/server/modules/ask/{ask-inline-analytics,ask-inline-records,ask-purchase-projection,ask-record-query}.test.js` covers the projections, date routing and usefulness regressions.
- `npm run test:ask:db` ran 67 disposable database checks including saved results and access rechecks.
- `node --test --test-name-pattern='purchase list and details' frontend/src/features/ask/ask-workspace.browser.test.js` went from four failures to four passes.
- `node --test /tmp/useful.MbAL/matrix.mjs` replayed 57 prompts in four layouts with local code and saved staging fixtures. Scoped read-only queries refreshed the PO and customer invoice fields. Chromium 390×844 and 1440×844. `node /tmp/useful.MbAL/real.mjs` submitted the purchase question in the actual local floating launcher and workspace with fixture transport. These checks did not exercise a new hosted AI request or physical device. No push or deployment in this task.
- `node --test --test-concurrency=3 frontend/src/app/ask-assistant.browser.test.js frontend/src/features/ask/*.test.js src/server/modules/ask/*.test.js frontend/src/features/reports/*browser.test.js` passed 387, skipped 19, failed 0.

### 2026-12-22 — Signed-in Ask amount and usefulness checks on junior staging

Railway 96d8cbb ready with database available. F-20261222-ASKVALUE01 verified for the demo records. In /tmp/asklive.dWkobS, bash launch.sh with that directory as argument ran fresh Playwright submissions through Reports and floating Ask at 1440×900 and touch-emulated 390×844. Live provider configured for gpt-5.4-mini, normal deterministic routes retained. No interception or business record writes. Eight concurrent contexts, median 21.83 seconds to observed completion during the batch. No physical phone test.

57 prompts per layout including 32 analytical measures, 17 record categories and eight additional questions. 227 of 228 first submissions returned replies. 219 met the usefulness and first delivery checks. The Odoo retry brought this to 220, see F-20261222-ASKPROVIDER01. Eight replies need clearer guidance, see F-20261222-ASKGUIDE01. Only four requested reports opened automatically. No page or chat horizontal overflow observed in delivered answers.

Read-only SQL source comparisons matched 127 analytical first answers plus the Odoo retry. node recordsrc.mjs and python3 records.py checked 108 rows across 24 answers including repeated layouts. Three orders USD 494, 176 and 1,998. Issued invoices USD 5,059.93, estimates USD 3,120.04, net listed payments USD 550.25, confirmed fills 4 gal. Supplier invoice intake empty. The company scope in floating Ask includes Pomona, explaining one extra truck. Evidence in final and retry subdirectories. Local integrated Ask and reports browser suite 393 passed and 19 skipped. Separate disposable database suite 68 passed.

### 2026-12-22 — Ask document links and recovery checks

F-20261222-ASKGUIDE01, ASKPROVIDER01 and ASKLINKS01. User wants the original invoice or PO directly in each relevant reply. Before rollout, signed-in navigation to the 3 orders in each layout on junior staging 96d8cbb opened the expected details (12/12). The sample orders lack supplier invoices. Use isolated fixtures for originals and fallback links. Direct non-PO receipts have no invoice run by schema.

Evidence in /tmp/asklinks22. Before changes, node --test on ask-help.service.test.js failed both new cases, ask-provider.test.js failed the two transient retry checks, and ask-analytics.service.test.js plus ask-workspace.browser.test.js failed five link checks. The purchase lookup in scripts/qa/run-ask-integration.js lacked both expected invoice links. Local reruns passed the help, provider, receipt, rendered panel/workspace and scoped PO checks. The live AI error is not assumed to be reproducible. Retry only the transient planning call once within the worker lease. Hosted retest pending.

### 2026-12-22 — Receipt links on narrow screens

Junior staging 0193475, F-20261222-ASKLINKS01. Receipt PO number wrapped across three lines even though horizontal overflow was zero. Put the link below the reference. In /tmp/asklinks22, node --test --test-name-pattern='phone receipt links' frontend/src/features/ask/ask-workspace.browser.test.js failed for workspace and panel before the CSS fix. Both passed after it along with seven related purchase checks. The receipt layout needs a fresh staging check.

## 2026-12-22 — Named-month unit costs

F-20261221-ASKMONTH01. Provider tests now cover both orders of currency
and month for weighted, minimum and maximum costs, with a named shop or
selected scope. The month-first wording passed at baseline. Currency-first
failed until the parser change. Deployment checks pending.

### 2026-12-22 — Final staging verification for ASKLINKS01, ASKGUIDE01 and ASKPROVIDER01

origin/staging and Railway junior matched 7c14994. The first pass on 0193475 delivered 228/228 but revealed the narrow layout issue. Fresh submissions after the fix passed 228/228 on first send, 57 per layout with signed-in staging demo data, real provider and deterministic app paths. No overflow. Each of 12 receipt PO links fit one line below its reference. Opened all three order destinations in each layout and confirmed 12/12 selected the correct PO. Only explicit requests opened reports. 128 analytical checks and 108 listed rows matched database evidence. Verified forecast alternative with four further submissions. Median completion was 21.7s under eight concurrent browser contexts, maximum 47.3s. Touch emulation only. The three staging POs have no linked invoice. Invoice link tests used disposable fixtures, without an actual staging supplier document.

Evidence /tmp/asklinks22/recheck/final. Local browser rerun 155 passed, DB 69 passed, earlier combined suite 400 passed 19 skipped. Commands and evidence in the task record and testing logs.

### 2026-12-22 — Staging PO and invoice navigation, F-20261222-ASKLINKS01

User requested one staging order with an attached invoice and a real link check. On junior staging 7c14994, used the authorized office account in DEMO Chino shop. Created PO-5F991E52 via the purchasing API and received one new QA-ASK-261222-1352 unit for USD 12.34 because bill attachment requires receipt. Attached QA-INV-261222-1352.pdf. Left this QA order, receipt, unit and bill in staging. Monthly ordered total rose from USD 2,668.00 to 2,680.34. No supplier send or payment.

In /tmp/askdocs22, node verify.mjs and node chrome.mjs chrome submitted Show me purchases this month in four fresh conversations each. Both links passed in Reports Ask and floating Ask, desktop 1440×900 and mobile touch emulation 390×844. All order details matched number, supplier, SKU and price. Chrome opened the PDF. The separate Chromium downloads matched the uploaded file byte for byte in every layout. SHA-256 d153ed0103886e816138cef9a075c75ea31d36fb65d0b6083900809886be5f9b. No physical phone test.

## 2026-12-22 — Related records in Ask

Requested behavior is to open the relevant record from chat without manual lookup, including the floating assistant.

- Before changes, some summaries dropped row navigation and some totals offered general queues. The first signed-in checks found that a PO receipt UUID returned a 404 from standalone inbound detail. Both resolved and cancelled plans for one truck opened the same collapsed history.
- Local changes preserve document actions on condensed replies and show contributing records progressively. The receipt link now selects the delivery for PO receipts. Standalone receipts show the stock receipt. Vehicle groups use company and unit IDs. Service links select the exact plan in its originating workorder. Supplier links select the supplier in Purchasing. Archive evidence shows up to 100 lines per linked order, with an explicit notice when abbreviated. Large workorder, stock and fill answers show up to 5,000 links without truncating totals.
- Chromium replay used saved planner decisions from 228 staging runs and current QA data via read-only queries. At 390×844 and 1440×844, both Reports Ask and the floating launcher showed actions for all 216 data responses and four help responses. The eight clarification or unsupported responses had no record target. No horizontal message overflow. The harness exercised one action per actionable reply, intercepting navigation and PDF requests and checking archive detail against the run. This was a local replay without new model calls.
- Separate checks used a local frontend build over authenticated staging reads, suppressing workorder opened writes. Checked representative workorders, inspections, units, customers, serialized stock, supplier filtering, fill history, transfers and purchase destinations. Verified invoice QA-261218-3, estimate DEMO-EST-000008 and the USD 250.00 receipt in returned PDFs at both widths. Final destination checks matched PO-5F991E52, the 20 gal direct receipt, the selected service plans and the exact unit at both widths. Additional standalone receipt line details depend on the new backend and were exercised by local database and browser tests.
- Evidence in /tmp/allask22 includes red, bigred, historyred, inv-receipt-red, planred2, finalui, finalnav, finalsuite and finaldb. Local build passed. The targeted Node suite passed 439 with 19 skipped, and npm run test:ask:db passed 69. No hosted deployment, physical phone run or exhaustive live opening of every link. Previously stored results can require a fresh question for new contributor metadata.

### 2026-12-22 — December unit costs on staging 0be030c

F-20261221-ASKMONTH01 passed both word orders in Reports Ask and floating
chat at 1440×900 and 390×844 touch Chromium. Each returned December 1–31
and seven matching prices in USD. 228/228 main prompts plus 4 additional
prompts had a single submission, worker attempt and reply. 128 analytical
cases matched source data, 116 listed row observations checked. Nine
standard views verified at both sizes. Live GPT-5.4 mini and built-in
answers. Eight concurrent browser contexts, median 21.2s, max 42.0s.
One long invoice label wrapped, F-20261222-ASKLINKS01. Local audit record
after deployment. See /tmp/unit22/final and /tmp/unit22/variant.

### 2026-12-22 — First deployed record-link audit

Junior staging 9fccb23 was confirmed live before new questions. Signed-in Office opened the selected workorders, documents and units, but the general Workorders source opened Units with a saved Units preference. Generic yard labels in detail could lead to different vehicles or dates. See F-20261222-ASKRECORDLINKS01. Two unpriced open workorders also declined optional estimate preview with CUSTOMER_DOCUMENT_EMPTY_ESTIMATE while their workorder details opened correctly. A request for a report opens the report immediately, so the chat must be visible before expanding its records. The QA run stores first observations separately from reopened conversations.

### 2026-12-22 — Repeated document checks

F-20261222-ASKPDFPROCESS01. The initial staging run exposed repeated timeouts exporting customer invoice PDFs late in mobile Reports Ask. The protected revision IDs matched. Container cleanup is covered by the PDF process cleanup workflow. The QA check uses five isolated real Chromium renders and inspects the remaining processes.

## 2026-12-22 | Ask staging record and document checks

Requested full signed-in validation after publishing. On staging 9fccb23
all 57 questions across Reports and floating Ask at 1440×900 and touch
390×844 produced 228 replies, one worker attempt each. Used the live AI
configuration and QA company records. Checked 390 distinct destinations
by layout and role, including 334 record targets. Reopened four explicit
reports to check their records when the report panel covered chat.
Ordered USD 2,680.34 and received USD 2,186.34 differ by one open order.
On f7a49d7 the four Office queue links passed after a routed-tab fix.
All 168 invoice and estimate exports matched numbers and amounts on
replay after 11 failed mobile downloads. Ran 28 additional live questions.
One status report clarification and the earlier misleading service month
are tracked under F-20261222-ASKPLANVEHICLE01. Evidence in /tmp/asklive22
includes auditlinks.json, attempts.json, reexports.jsonl and retest/runs.
No physical handset tested.

## 2026-12-22 | Full first-pass Ask retest on 5752f6e

Requested every case against the latest staging deployment. Verified
Railway 8e42f8f7-a4e3-4318-b607-1d3b4960e673 before and after. Live QA
data, configured AI and built-in handlers, Chromium 1440×900 and touch
390×844 in Reports and floating Ask. All 228 fresh conversations had
one attempt and one reply. 216 inline answers, four how-to responses,
four threshold clarifications and four unsupported forecasts. No amount
mismatches in source checks. 390 unique destinations by role/layout,
168 protected PDF downloads, 16 archive actions. Two unpriced jobs
correctly refused empty estimate previews. F-20261222-ASKPLANVEHICLE01
verified. F-20261222-ASKLABORDATES01 remains a navigation concern.
Evidence /tmp/askfresh5752/{results,attempts.json,auditlinks.json,ids.log,
preview-log}. No physical phone or application changes in this retest.

## 2026-12-23 | Ask labor dates on one workorder

F-20261222-ASKLABORDATES01. Local build with recorded Ask questions,
locally generated daily reports and staging work-log API reads. Reports
and floating Ask at 390 and 1440 each opened WO-QA20-LABOR for Dec 19
(45 minutes) and Dec 20 (75 minutes). Close removed the date.
No staging deployment or historical answer migration.
Regression command `node --test src/server/modules/ask/ask-labor-links.browser.test.js`
failed before the fix (both dates missing, dialog absent), passed 3/3
afterward including refresh, multiple entries and no match. Isolated
PostgreSQL 16 Ask integration passed 69/69. Evidence /tmp/laborfix.

## 2026-12-23 — Protech automatic tax setup on junior staging

Requested all seven Odoo addresses and a usable setup screen including Arizona.
See F-20261223-PROTECH04 and F-20261223-PROTECH05. In deployment
0282a490-241d-4cb7-bcaf-5a97c774bbf4 the Protech administrator saved the
user-confirmed Chino number with the Odoo parent locality and the exported
Indianapolis and New Jersey warehouse addresses via Settings > Taxes.
Reload preserved shop type and ZIP. At desktop and mobile widths Chino and
Indianapolis reached review. New Jersey required address confirmation.
Phoenix, Grand Prairie, Memphis and Pomona had editable blank fields.
With public test addresses, Phoenix, Clinton and Pomona reached review.
Memphis initially returned provider_unavailable and reached review after
the rate load. Canceled each preview and checked persistence. No tax setup
activated, billed transaction or production write. Shop-specific verification
requires the four missing streets and a match for New Jersey.

Follow-up the same day, PROTECH04. Saved Phoenix, Grand Prairie and Memphis
from the operator photo and corrected NJ to the confirmed Hampton 08827.
All six state refresh commands exited 0. Texas initially failed until the
street load completed. Grand Prairie returned 8.25% in agreement with
https://comptroller.texas.gov/taxes/sales/city.php. Importer warnings for
inconsistent TX rows and held CA historical data limit broader claims.
With Standard customer repairs selected, all six saved addresses returned
200 and enabled review on 1440 and 390 px. Pomona City Hall passed preview
only. Database reread confirmed seven shops, Pomona blank and no tax setup
versions. Temporary Railway key removed and empty key list verified.

## 2026-12-23 — Protech Workorders business setup prompt

F-20261223-PROTECH06. Fresh authenticated staging checks with both sidebar
states opened Business setup at All locations, step 3, then Set up billing
opened the company form. Company profile GET returned 404 and the new form
showed no active USD tax profile. Direct settingsTab=business also opened.
No edits or publication. User session click failure remains unconfirmed.

## 2026-12-23 — Business setup planning walkthrough

Protech junior staging, Chromium 1510×860 and 390×844. See PROTECH06–08.
Workorders opened step 3 for Both. Back submits a save, so browser-only
simulated save responses exposed steps 2 and 1 without persisting anything.
Opened company billing and manual tax creation. Selected Phoenix, reopened
billing on reload and viewed the sample estimate. Separate Phoenix lookup
reached review, all seven location tax statuses needed attention. No saves,
activation or publication tested here. Proposed guided shop review remains
a plan. Keep fleet maintenance separate from billing eligibility.

## 2026-12-23 — Guided setup implementation, junior staging

PROTECH06–09. Direct staging deployment a82d4287-faee-46ff-a455-2ed1022c1195
from the prior staging snapshot plus scoped changes. Additive migration 239
adds versioned preferences. Existing profiles, price records, issued documents
and approval enforcement remain authoritative. Pricing fill requires opt-in
and targets only eligible existing unpriced catalog entries. Authorization
preferences provide document wording. Confirm each approved scope explicitly.

From Workorders in signed-in Chromium at 1510×860 and 390×844, Protech opened
the overview and the seven-shop list. Pomona’s empty editor disabled Save.
Six tax reviews returned 200. Selected the six reviews and discarded them.
Opened preferences and each available estimate and invoice, asserted exact
addresses and sample part, and reloaded final review. No configuration write
sent. All seven shop records and tax summaries matched the initial reads.
Full local unit run on migrated PostgreSQL 4,788 passed, 209 skipped. The
optional discount test and structure baseline exceptions are PROTECH09.
Disposable browser checks used caps on scope and writes, applied a reviewed
automatic setup and published a first profile. Adding a third shop and
saving its first address incremented the setup version. Now the unbound
shop is eligible, the already configured shop remains excluded. Real
Protech activation, issuance and physical device tests remain unperformed.

Final retest at 15:24 PST on 9d31c35d-bd45-43da-8ae7-94cb0d909f16 repeated
both signed-in walkthroughs with the six address and tax matches, 12 sample
documents per viewport, missing Pomona, final reload and no changes verified.
Estimate tab now fits one line per browser range check, including 390px.

## 2026-12-26 — Protech staging six-shop retest
PROTECH11–14, Railway 0aac823d-8446-464a-b263-c88bd728d9cb. Signed-in
desktop Chromium, new QA workorders 8–13. Clicked replce → replace for
each Concern (12/12 spelling checks HTTP 200, local provider). Marked
work done, reviewed and issued invoices 7–12 without false change notices.
Reloaded each, downloaded six PDFs and verified $200 and $120 lines,
$320 subtotal and unchanged tax in prior shop order. Saved estimates and
invoices matched on lines, shop and totals. No payment or delivery actions.
Transient incomplete draft and stale preview responses cleared before
issuance. External grammar service access remains unresolved.
