# Odoo import audit and test-company rehearsal plan

Date: November 30, 2026, America/Los_Angeles. Status: PLAN ONLY; no import, company creation, migration, product-code change, commit, push or deployment performed.

## 1. What is confirmed and what is blocked

The configured Odoo endpoint, `protechrepair-july16staging-36196899.dev.odoo.com`, refused the read-only connection attempt. Local and app-staging configurations point to the same host. This is a transport failure, not evidence of rejected credentials. The user deferred restoring live access until tomorrow, December 1. No more remote attempts are planned today.

The results below come from a fresh READ ONLY audit of the Odoo snapshots already stored in the app's staging database. They do **not** establish current remote completeness. The service snapshot last succeeded September 7, 2026; its order dates run November 23, 2024 through August 4, 2026. The purchase snapshot's last recorded attempt failed September 22 with `ODOO_PURCHASE_HISTORY_UNAVAILABLE` and has no recorded success.

The target is a NEW `QA Odoo Import Rehearsal` company in an isolated test database after import implementation/authorization. It has not been created or populated. Four existing QA companies were found and deliberately left untouched. Do not repurpose the business company or an existing QA dataset.

A fresh signed-in staging Stock check still shows Chino's 1,115 stock records and no actual-use chart values for November. Browser navigation initially timed out; the loaded page was then inspected successfully and the temporary tab closed. No controls that change business data were used.

## 2. Actual stored-data audit

Counts apply to the default business company, not all tenants. Categories may overlap where explicitly stated.

| Area | Confirmed result | Import interpretation |
|---|---|---|
| Odoo service orders | 11,148 | Source identities available; not yet normal imported workorders |
| Orders linked to app vehicles | 9,493 | Existing relationship is a candidate to preserve after source/vehicle validation |
| Orders without an app vehicle link | 1,655 | Classification queue, not 1,655 errors: may include valid outside-customer jobs with no saved truck, missing mappings, or incomplete source evidence |
| Stored completion evidence | 6,439 `verified_completed`; 4,709 `recorded`; all orders have Odoo state `sale` | Do not mark all orders completed merely because state is `sale`; preserve evidence and verify live completion meaning |
| Service-order lines | 27,541 | Full stored line count reconciles below |
| Goods lines | 13,572; 13,567 linked to catalog, 5 unlinked | 1,555 linked source products; three unmatched source products |
| Service/labor lines | 11,155; 11,147 linked, 8 unlinked | Nine linked source products; one unmatched source product; links do not prove billing unit/rate |
| Other product lines | 625 across 34 source products | Type/identity review; several appear to be ordinary parts despite `other` classification |
| Notes/sections | 2,179 notes + 10 sections | Preserve original text/order; exclude from physical usage and quantities |
| All unmapped product lines | 638 across 38 source products | 5 goods + 8 services + 625 other; review once per source product |
| Existing provider mappings | 6,032 Odoo products → 5,952 catalog entries | Reuse exact source IDs after collision checks, not fuzzy names |
| Existing many-to-one mappings | 77 catalog groups containing 157 Odoo product IDs | Review before endorsing merges; 1,136 linked goods-history lines belong to these groups (subset, not extra lines) |
| Repeated exact product codes | 20 groups | Overlap with the 77 groups; not 20 additional disjoint defects |
| Manufacturer/barcode evidence | All 6,632 catalog manufacturer fields blank; 0 manufacturer identities, 0 catalog barcodes; all 6,032 provider-map barcodes blank | No verified manufacturer-based or barcode-based automatic merge possible from these snapshots |
| Missing provider product codes | 369 of 6,032 mapped products | Preserve Odoo product ID and original description; do not invent a manufacturer code |
| Vehicle mapping registry | 1,593 vehicles: 1,099 mapped, 25 suggested, 469 unmatched; all have nonempty VIN fields | VIN presence is not uniqueness/validity proof; validate and scope mappings before applying |
| Warehouses | 13 stored; Chino warehouse 28 / CHI / stock location 471 maps to Chino shop | Warehouse map exists; internal-bin mapping is a separate missing layer |
| Internal locations | All 247 stored internal locations unmatched | Need warehouse hierarchy/bin ownership; do not map all warehouses to Chino |
| Stored Odoo stock balances | 0 rows | Cannot verify remote on-hand/reservations, lots or serialized stock today |
| App stock | 1,115 local Chino inventory records | Existing business stock is a preservation baseline, not an Odoo snapshot to overwrite |
| Purchases/invoices | 0 Odoo purchase orders/lines, 0 native purchase orders/deliveries/supplier bills/purchase-bill documents for this company | These zeros mean absent app snapshots, **not** no purchases or invoices in Odoo |

Snapshot reconciliation: **24,714 linked goods/service lines + 638 unresolved product lines + 2,189 text lines = 27,541**. Linked identity is not the same as verified consumption, cost or completion.

The existing service snapshot contains no order warehouse/shop, partner, invoice relationship, price/tax/currency, or stock movement relationship. None of its 27,541 raw line payloads contains `qty_delivered` or `price_unit`. It is insufficient to reconstruct purchase cost, actual installation, or billing totals. These fields require a fresh source read.

### Concrete matches and review examples

| Source product | Stored data | Preview result |
|---|---|---|
| 54310 | `FK13850NN` / FUEL FILTER; 400 history lines | Existing exact provider link. Manufacturer and actual-use evidence still unverified |
| 91212 | USED TRAILER TIRE; 633 lines | Existing link to generic catalog entry; does not identify individual tire serials, brand or mileage |
| 88821 | GUARDOL ENGINE OIL; catalog code `10W-30 DO NOT USE`; 599 lines; source `Each` → app `ea` | Link exists, but wording/unit/pack meaning warrants review before enabling new usage |
| 31294 / 31327 / 31468 | Wiper motors 577.55999 / 577.59964 / 577.96966; five lines total | No provider mappings; each has a unique normalized-code catalog candidate, not an approved match |
| 55174 | `[FS20176] FUEL WATER SEPARATOR`; 119 lines | Unique code candidate FS20176; confirm source identity/type before linking |
| 62028 | `[LF14000NN] FLEETGUARD CUMMINS LUBE FILTERS`; 111 lines | Unique code candidate; manufacturer in name is a suggestion, not verified identity |
| 62060 | `[FLGLF17810NN] FLEETGUARD LUBE FLITER`; 200 lines | No exact normalized-code candidate; obtain inactive-product/master evidence; no fuzzy auto-merge |
| 94162 / 95524 / 95800 | Three Odoo products currently linked under MISC | Review whether distinct products or intentional duplicate aliases |

Of the 38 unresolved source products, **17 have a unique normalized-code candidate and 21 have none**. Candidate extraction used a stored part number or leading bracketed code only; no match was saved. Some candidates are services such as SMOG TEST, so product type must be confirmed too. Full CSVs retain source IDs and reasons.

## 3. Extract manifest when live access returns

Use a read-only source account and the existing Odoo client. Introspect actual available models/fields and record permissions; do not assume a particular Odoo version. Store paged source IDs, source database/company identity, fields, row hashes, extraction timestamps and counts in a private immutable audit package. Include inactive products and archived vehicles used by historical records. Never invoke create/write/unlink/confirm/validate/post/pay methods on Odoo.

| Source domain | Required evidence | Primary app owner |
|---|---|---|
| Company, warehouse, locations, UOMs, currencies | IDs, hierarchy, ownership, type, conversions/rounding | Test company, locations/positions and existing unit definitions |
| Products and variants | Product/variant IDs, code, barcode, manufacturer if available, stock/service type, UOM, pack/kit definitions, active state | Parts catalog, provider mappings, local labor products |
| Customers/suppliers | Source IDs, roles, company ownership; only needed contacts | Customer directory and inventory suppliers |
| Vehicles | Source IDs, VIN/serial, type and historical links | Assets/unit records and scoped mappings |
| Purchases | Orders/lines, vendors, statuses, quantities, UOMs, currency, prices, discounts, taxes, dates | Inventory purchase orders/lines |
| Receipts/returns/transfers | Picking/move/move-line IDs, done quantities, locations, dates, lots/serials, returns, PO links | Purchase deliveries, receipts, stock movement/position owners |
| Supplier invoices/refunds | Actual accounting documents/lines, currency, taxes, original totals, payment/credit status, PO/receipt allocations | Supplier bills, purchase invoice allocations and document attachments |
| Customer invoices/credits | Actual documents/lines, original numbers/dates/tax/currency/status and service-order links | Customer document ledger/revisions with source provenance |
| Original files | Attachment ID, owning document, MIME, bytes, original filename, checksum; distinguish supplier-uploaded original from provider-generated PDF | Existing encrypted document storage and appropriate document owner |
| Service orders | IDs, line sequence/types, customer, vehicle, warehouse, completion evidence, prices and links to stock/billing | Operational workorders, labor lines, part lines and unit history |
| Actual parts use | Exact source move → service order/vehicle/part/UOM linkage and return/correction evidence | Canonical aggregate/serialized usage and cost allocations |
| Current stock and value | On-hand/reserved by company/product/location/UOM/lot/serial, stock valuation/cost layers if accessible | Reconciled inventory positions, reservations and cost layers |

Obtain both supplier purchase invoices and customer service invoices; never infer either from an order total. Missing files remain visibly missing, not replaced with a newly generated PDF labelled original. Do not read an attachment's arbitrary external URL automatically; verify its owner and allowed source first.

For a moving source, a paged export is not automatically a consistent snapshot. Prefer a point-in-time read replica/export. Otherwise record start/end watermarks, re-read changed records and quantify discrepancies; stock reconciliation cannot pass until the snapshot is consistent. No server freeze or backup operation is authorized today.

## 4. Match rules and review gates

Identity key: **source database + source company + model + external ID → test-company entity ID**. App IDs are newly allocated and every source relationship is remapped into the test company. Never retain cross-company foreign keys to live parts, units, users or locations.

Priority: validated existing provider relationship; otherwise verified manufacturer+manufacturer-part identity or unique barcode with compatible type/UOM. Normalized codes, name similarity, VIN suggestions and supplier wording are review candidates. Do not merge by name, normalized number alone, unit number alone or a manufacturer guessed from prose. Do not turn compatible aftermarket equivalents into one stock item.

Review once per source identity/group, with affected document/usage counts. Decisions: link existing, create new, keep distinct, exclude non-business/test item with reason, or unresolved. Preserve original names on documents and aliases for searching. Resolve 77 many-to-one groups before copying those links; keep all 157 original IDs even for approved duplicate aliases. Unknown manufacturers can remain unknown if source identity is retained, but cannot justify merging manufacturer variants.

Confirm UOM category, factor and rounding; `Each`/`ea` is only a label candidate until source definitions are checked. The current goods snapshot represents even engine oil as Each, so verify packs/gallons before transforming quantities. Preserve quantity in original units plus explicit verified conversion. A kit is not automatically an exploded set of stock parts. Labor and text never create physical stock.

Validate VIN uniqueness and source vehicle ID when a vehicle is present. Classify the 1,655 orders without app vehicle links using source customer and vehicle fields: valid customer job with no saved vehicle; source vehicle present but mapping missing; or genuinely incomplete evidence. The current snapshot lacks partner fields, so counts for these categories are not yet known. A missing saved truck alone must not block a valid customer job or invoice; never attach it to the nearest unit number or create a dummy fleet truck. Validate warehouse 28/CHI mapping and build internal location descendants; retain supplier/customer/transit/scrap/custody distinctions. Never infer all old orders belong to Chino from the current vehicle location.

### Saved customer units and portal clarification

The user clarified that the app should save customer trucks and their service history for repeat service and share a customer-safe truck report through the existing portal. A fresh isolated QA check confirmed saved-unit internal history and per-repair portal functions. It also confirmed that a newly typed customer unit persists on the job but currently leaves `asset_id` null and shows “Unit not matched”; it is not automatically a saved reusable unit. The checked, minimal extension plan is [Customer unit report portal plan](CUSTOMER_UNIT_REPORT_PORTAL_PLAN.md). Do not interpret optional unit identity on old Odoo jobs as a reason to stop saving known customer trucks. Canonical imported units/customer relationships should feed the same history; portal access requires reviewed customer scope, not merely a VIN or unit-number match.

### Outside-customer service is a normal job

User clarification on November 30: the shop also services other customers for payment and does not always save their trucks. Odoo's manual habits should not become mandatory steps in the new app.

A job belongs to its shop and customer; a link to a saved vehicle is optional where the work permits it. Reuse a saved fleet/customer vehicle when available. Otherwise retain any original plate, VIN, unit reference or description as job details without demanding a permanent fleet record or full make/model/year form. Do not require Samsara for customer vehicles or treat the bill-to customer as proof of vehicle ownership. Preserve customer history and billing even without a truck link. Vehicle-specific history is available only when a defensible vehicle identity exists; link later without duplicating the job or invoice.

Parts and labor still belong to the workorder. Actual stock issued for a customer job must appear in usage and cost reports even when no vehicle is saved. Do not claim a serialized part was installed on a particular truck without evidence. Generic job consumption and a confirmed vehicle installation are distinct events; customer payment alone proves neither. When customer or completion evidence is actually missing, flag that specific issue rather than a generic missing-truck error.

Implementation prerequisite, not completed behavior: inspect current job-creation validation, customer billing and aggregate/serialized stock issue invariants together. Existing usage/event constraints include non-null asset requirements in migrations 069/093. Support valid customer jobs through domain-owned changes and regressions; do not bypass constraints or manufacture assets during import. Add native and imported customer-job tests with no saved vehicle, with billing, stock use/returns and reports, plus later optional vehicle linking. Preserve stricter identity requirements for actions that genuinely need a specific vehicle, such as a confirmed serialized installation or tire-mileage tracking.

## 5. Minimal build scope and canonical owners

Reuse current screens and repositories; no separate Legacy area and no second reporting database. Imported records appear in ordinary Purchasing, Workorders, Stock, Reports and unit Service history. Store provenance and import-run identity internally, available in details. Keep the unified Add part picker for physical parts and labor. Do not auto-create service presets from historical order names.

Needed infrastructure is one private snapshot/manifest, a reusable mapping preview, a guarded import-run coordinator with dependency stages/checkpoints, and domain-owned migration ingestion methods. Existing normal create/approve APIs can send notifications, reserve stock or create new numbers; they are not safe generic replay APIs. Migration ingestion must still use the same constraints/domain rules, explicit historical effects and transaction boundaries, not ad hoc direct inserts that bypass invariants.

Existing canonical tables/owners to reuse:

- Parts catalog, `odoo_product_mappings`, manufacturer identities and local labor products; migration 213 supports catalog stock identity, but does not validate old many-to-one matches.
- Inventory purchasing repositories for purchase orders/lines/deliveries, supplier bills, receipt allocations and encrypted bill documents.
- `inventory_receipts`, receipt lines, movements, aggregate/serialized positions and cost layers/usage allocations.
- Operational workorders, workorder labor/part owners, customer documents/revisions, and the existing unit-history read model. Link each imported workorder to the same source history order so it is displayed/counts **once**, not both as a native workorder and a second Odoo history entry.

Specific gaps requiring implementation before an import can be called complete:

1. Fix legacy company-ID rejection in Reports with a failing regression; do not renumber existing business IDs. A new test-company UUID alone would hide the existing defect.
2. Extend extraction beyond the stale service snapshot: purchases, attachments, warehouse/customer/invoice fields, delivered quantities and actual stock links are absent.
3. Historical customer invoice ingestion must preserve numbers and original tax/currency snapshots without advancing/duplicating live numbering, creating approval evidence or sending emails. Reuse invoice owners; do not fabricate an estimate or vehicle workorder solely to satisfy an invoice constraint.
4. Purchase bill storage currently requires an order and supports PDF/PNG/JPEG/WebP up to 10 MB. Support an actual bill/document owner for valid no-PO invoices; review unsupported/large formats without losing originals. Do not fake a PO. Avoid using the invoice training-corpus retention owner as the sole permanent original-document archive.
5. Imported completed usages require actual evidence and cost lineage. Preserve sales prices separately; no average/current selling-price fallback for historical stock cost.
6. Add tested provider/source deduplication across imported native records and retained history, including document and unit-history read models.

## 6. Inventory strategy for the test company

Recommended primary rehearsal: **a coherent native ledger in the empty isolated target**, anchored by a verified opening balance at the beginning of the imported movement window. Replay only evidenced receipts, issues, returns, transfers and corrections in source chronology, then reconcile against the source stock snapshot at cutoff T. Do not copy the business company's existing Chino balances as well.

Opening quantity at T0 can only be established from a trusted source snapshot or a complete, reconciled stock-movement window and source on-hand at T. Document that derivation. Unknown opening batch cost stays unknown. Do not invent acquisition lots, serials, installed positions, tire miles or allocation prices to make the ledger balance.

Import purchase/commercial records and their matching receipt stock effect as one linked set: a bill or purchase order does not independently add stock. Completed usage is represented once, with its historical consumption effect, not a new reservation and second issue. Returns/reversals and credit notes remain distinct and linked; customer credits do not automatically mean physical stock returned.

Reservations/open jobs at T are reproduced only when source ownership and quantity are established. Existing installed parts differ from available shelf stock. Missing serials block serialized reconstruction; never create fake serial identities. Totals reconcile per product, shop/location, UOM and serial/lot, not a single mixed-unit sum.

If full historical movements/cost lineage are unavailable, stop that ledger stage. An explicitly bounded alternative is a current verified opening-stock rehearsal plus older workorder/purchase records that carry **no second stock effect**; implementing that alternative needs an explicit historical-effects contract in canonical owners and report tests. It is not a silent fallback, not permission to mark unverified lines consumed, and not sufficient proof of full historical stock accounting. Do not build both strategies unless the live audit justifies the alternative.

## 7. Import sequence after authorization

1. Restore source access and finish the read-only coverage/matching audit. Produce source counts and downloadable decisions before any writes.
2. Fix prerequisite defects and add behavioral RED/GREEN regressions. No existing-company data edits.
3. Provision the isolated database and new test company, normal profiles/settings and test users. Snapshot it for rollback. Use sandboxed email/provider endpoints; no customer portal links, real payment actions, Ramp writes or Odoo exports. Do not copy provider secrets into the target or bypass authentication/RBAC.
4. Freeze source snapshot/cutoff and record source/destination IDs. Default command is dry-run; apply requires an explicit matching target-company ID, allowlisted test database and approved manifest hash. Reject default/business company IDs and production URLs.
5. Import reviewed shops/UOMs/catalog/labor/customers/suppliers/units. Preserve source variants and aliases.
6. Import native service/workorder skeletons with reviewed status, customer and shop; a saved vehicle is optional for valid outside-customer jobs. Import commercial purchase/bill/invoice records preserving original values; attach verified original bytes. Do not recalculate old invoices using today's tax settings or imply paid without settlement evidence.
7. Anchor/replay inventory, link completed actual usage and financial cost allocations to the correct workorders. Rebuild native projections and history without applying any movement twice.
8. Reconcile the sample, then expand the same snapshot/runner to all supported records. Every excluded/blocked row appears in the coverage report; no silent first-N import or green status after skipped failures.
9. Test normal new workflows in the target after historical import and compare reporting totals before/after.

Start with 25–50 real service orders selected for variety, not just easy matches: partial delivery, multi-invoice, return/credit, multiple brands, pack/measured quantity, serial tire, missing invoice file, outside-customer job without a saved truck, genuinely missing vehicle mapping, incomplete job and timezone boundary. Include whole related purchase/receipt/invoice chains, not detached lines. A source coverage limitation must be visible, not replaced by invented QA history.

## 8. What the user will see

An administrator sees a compact preview in existing Settings → Integrations → Odoo, using a bottom panel:

```
Odoo import preview                 QA Odoo Import Rehearsal
Matched             Needs review            Unavailable
[view matches]      [review 38 products]     [source coverage]

Source product       Proposed match          Decision
FS20176              FS20176                 Review identity
577.55999            577.55999               Review identity
MISC (3 products)    Existing shared item    Keep / split / link
```

Counts shown here are illustrative preview layout; today's exact cached numbers are in section 2. No enabled Import action until live coverage, target guard and blocking decisions pass. No separate Add labor button, no tax selector added to jobs, no extra operator fields for import bookkeeping. Existing pages show normal records and the original invoice download. Provenance is in record details. Unknown usage/cost/file coverage remains explicit in reports.

## 9. Reconciliation and regression gates

| Gate | Pass condition |
|---|---|
| No import today | No business writes, new company or imported records; preserved inventory fingerprints |
| Source coverage | Counts by model/company/status/date match snapshot; all pages read; permission/cap failures disclosed |
| Identity | Source rows map once; duplicates/brands/UOM conflicts reviewed; every target FK company-scoped |
| Documents | Original bytes/checksum/owner/download correct; document counts, numbers and totals match by currency; missing files listed |
| Commercial vs physical | Ordered, received, billed, used and returned quantities stay separate; invoice-only purchase never creates stock |
| Inventory | Opening + movements = cutoff on-hand per product/location/UOM/serial; reserved/available/custody reconcile separately |
| Usage and cost | Exact actual-use evidence; unknown cost remains unknown; currencies separate; credits/reversals not double-counted |
| Lifecycle | Completed imports remain completed; no forced approvals, reservations, emails, payment actions or Odoo writes |
| History | Correct unit/shop/time; imported order appears once in Workorders and unit history, with correct linked documents |
| Repeat/recovery | Same manifest repeated produces zero duplicate records/effects/files; interrupted stages resume; changed source creates reviewed revision |
| Real operation | Estimate → workorder → invoice with/without customer approval; one picker for parts/labor/presets; new purchase → receipt → usage → return; transfers/counts/removals |
| Reports | Most-used, usage-over-time, highest cost, purchasing, filters and exports reconcile against source; Chino legacy-ID regression included |
| Roles/devices | Unauthorized/cross-company/location/file negatives; desktop and mobile behavior and originals downloads |
| Rollback | Restore disposable target snapshot or recreate isolated target; never delete immutable live invoices or business stock to undo a rehearsal |

All monetary reconciliation uses decimal arithmetic and source currency; no unsupported FX blending. Preserve original dates/timezones and source posting date separately from extraction time. New native activity after import must not be counted again on an incremental rerun. After the migration snapshot is accepted, changed source financial/stock records require explicit reconciliation, not blind overwrites of native edits.

## 10. Deliverables and stopping points

Today's completed deliverables: stored-data counts, exact mapping preview, 38-product review queue, 77 collision groups, 1,655 no-app-vehicle classification rows, warehouse preview, immutable-data preservation check and this full conditional plan.

Deferred by user: working Odoo URL/build and current source authentication; purchase/invoice/attachment totals and accessibility; exact active-company boundary; inactive/deleted product masters; original file download/checksums; live on-hand/reservations/serial/valuation and stock-movement coverage. These remain **NOT AUDITED LIVE**, not zero and not passed.

Next session begins with that live audit, not an import. No test company is created/populated until authorized implementation/import work starts. No business inventory is overwritten. No commits or deployment are part of this plan.

Evidence package (private local directory): `/Users/karanpreetsingh/.codex/orchestrator/tasks/workorder-generator-c09a41b3/active/odoo-import-audit-20261130/`. Files: `live-overview.json`, `stored-audit-summary.json`, `match-summary.json`, `existing-matches.csv`, `needs-review.csv`, `collision-groups.csv`, `unlinkedOrders.csv`, `warehouse-matches.csv`, `audit-validation.txt`, and before/after preservation fingerprints. Raw snapshots are not copied into Git, shared publicly or used as prompt/automation instructions.

Preservation result: all inventory, purchasing, financial and service-history table fingerprints were unchanged. Of the 75 baseline tables, only `assets` changed (1,802 → 1,804 rows); current Samsara rows show provider sync updates while manual assets show no updates during the audit window. The audit used read-only transactions and made no asset writes. Concurrent provider synchronization is the indicated cause; baseline hashes alone cannot establish every changed asset field. Existing assets were not restored or overwritten.
