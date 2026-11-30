# Reports, Ask and Ramp — full build plan

Date: November 29, 2026. Status: proposed, not implemented.

This document specifies the complete build. It does not authorize implementation, connecting a Ramp account, changing inventory, committing, pushing or deployment. Preserve existing source changes and business records.

## 1. Outcome and scope

Build one company-wide reporting destination with exactly two primary sections:

- **Reports:** common views, filters, summaries and tables.
- **Ask:** a conversation that creates, refines and saves reports from ordinary questions.

Both interfaces must use the same reporting service, metric definitions, permissions and renderer. Prioritize purchases, expensive individual items, supplier/location price comparisons and tires. Support vehicle, repair and stock reporting through existing canonical records.

The supporting work includes Ramp imports, expense categories, purchase/receipt matching, delivery-cost evidence and tire installation mileage. It does not replace the inventory engine, create a general accounting system or allow the chatbot to make purchases.

## Output

This section describes the finished experience in simple language. Screen contents below are examples, not current data or implemented screens.

### The report page

The user opens Reports from the main navigation. There are two choices at the top: **Reports** and **Ask**.

```text
REPORTS
[Company ▾] [All shops ▾] [This month ▾]            Export

[ Reports ]  [ Ask ]

Overview ▾

Total spending     Tire spending     Expensive items     Needs review

Spending over time              Spending by category

Largest individual purchases
Product       Supplier       Shop       Qty       Price each       Total
...

Tires and expensive parts needing attention
...
```

The Reports section opens with a small overview. A report selector switches to Purchases, Spending, Prices and suppliers, Expensive items, Trucks, Tires or Stock. The user's default emphasizes purchases and tires; extra widgets do not fill the page by default.

Dates and filters are easy to change. Each amount opens the records behind it. Receipt, part and workorder details reuse existing destinations and bottom-opening detail panels. There are no new right-side secondary pages.

The purchase table shows what was purchased, supplier and branch, receiving shop, buyer, card nickname/last four digits, category, quantity, unit price, total and receiving status. A high unit price remains visible even when only one item was purchased.

### Making a custom report

The user switches to Ask and types a question. They do not need to select database fields or build formulas.

```text
REPORTS
[ Reports ]  [ Ask ]

Ask about purchases, trucks, tires and stock.

[Full truck report] [Compare prices] [Expensive purchases]

You: Give me a full report for G2025.

G2025 report
[Full history] [Company …] [Updated …]

Summary
Recorded costs
Repairs and service history
Parts and tires
Items needing attention
Missing information

[Open report] [Save report] [Export]

Ask a follow-up…
```

The answer includes an explanation, relevant figures, tables and charts. It states which company, truck, dates and sources it used. Missing history is visible; it is never silently turned into zero.

The user can continue: “Only last year,” “Only tires,” “Compare suppliers,” “Include delivery,” or “Show the receipts.” They can also edit the visible date, filters and columns without typing again. Clear refinements run immediately; only consequential ambiguity requires a question.

If two accessible trucks have the same unit number, the app asks which truck. Otherwise it proceeds. Full truck reports default to all recorded history with current vehicle status labeled separately.

Open report expands the result into a full-width report. Save report keeps its definition so it can update when opened again. Pin to overview creates a compact widget. Export creates a dated PDF or CSV containing the selected report and its scope. There is no separate arithmetic for widgets or chat answers.

### Comparing purchase locations

The user asks: “Which products did we buy cheaper elsewhere, and where should we buy them for our other shops?”

The app compares the same product, brand, condition and package size. It shows the supplier branch, previous prices, purchase dates, supporting receipts, destination shop and known delivery costs. Supplier branch, receiving shop and current stock location remain separate.

It checks available stock at other shops as another option. A transfer may be cheaper than another purchase. Historical low prices are labeled historical. A current buying recommendation needs current pricing, quantity, availability and delivered-cost evidence.

For illustration: ten items at $30 less each offer $300 of potential savings. If extra delivery costs $120, the potential saving becomes $180, with other costs equal. If delivery is unknown, the app says so rather than claiming the full saving.

### How delivery cost appears

The app first checks the supplier invoice/receipt for shipping, freight or delivery. It can link a separate carrier bill or a recorded internal transport charge. A future quote is displayed separately from a historical invoice.

```text
Products                 …
Delivery                 …       From supplier invoice
Other known charges      …
Delivered total          …
Delivered cost each      …

[View invoice] [View calculation]
```

An explicit free-delivery statement means zero. No delivery information means unknown. An internal pickup estimate is labeled estimated and shows its basis. Shared delivery is divided using the company's selected method, with the calculation available under Details.

### Connecting Ramp in admin Settings

Ramp appears beside Samsara and Odoo in the existing **Settings → Integrations** area. There is no second connection page under Reports.

```text
SETTINGS → INTEGRATIONS

Ramp                                  Not connected
Bring card purchases and receipts into Reports.
[Connect Ramp]
```

An administrator follows a short setup:

1. Select the company if it is not already clear and click Connect Ramp.
2. Sign in on Ramp and authorize the displayed access.
3. Return to our app, confirm the business/entity mapping, choose a history period and click Import purchases.

A single-company/single-entity account gets a prefilled mapping to review. Multiple entities get an explicit mapping screen. Unmapped entities are not imported into a guessed company.

The initial history choice can default to 90 days, with a custom start date available. Imported categories are suggested; unresolved categories, shops or parts appear in Needs review after import rather than making setup a long questionnaire.

```text
Ramp                                      Connected
Company: …
History: …
Last successful sync: …
Import: Complete / In progress / Needs attention

[Sync now] [Manage]
```

Manage contains entity mappings, history coverage, category rules, sync errors, pause/reconnect and disconnect. Normal users never paste client secrets or see developer tokens. Disconnect stops future access/sync while retaining already imported records according to retention policy; it does not silently delete purchase history.

All purchases can appear in spending reports, including food. Only eligible physical goods prepare inventory receiving. The user confirms actual arrival and destination before stock changes. The connection does not pay bills, issue cards or place supplier orders.

### Phone behavior

The same two sections remain. Widgets stack, Filters opens a short sheet, and report tables use the existing responsive row/detail pattern. The Ask input respects the keyboard and safe area. Long reports can be expanded, paged or exported. Document previews use a fixed document layout scaled to the available width.

### Graphs and widgets in the finished page

Default Overview: at most four summary cards, two charts and one largest-purchases table. A small tire-attention list is shown only when actionable supported records exist. No dashboard builder, drag-and-drop grid or collection of empty charts in the first release. Optional pins replace or extend the user's saved view deliberately; they do not accumulate automatically. All values inherit the visible company/shop/date/currency scope.

| Summary widget | User meaning | Data rule |
|---|---|---|
| Total spending | Settled spending and change from the comparable previous period | Refunds included; pending separate; label incomplete source coverage |
| Tire spending | Recorded tire spending; drill down to purchases and supported repairs/retreads | Product/line classification required; no merchant-only guess |
| Expensive items | Count of purchase lines above a chosen price-per-item threshold, with known purchase amount in details | Default threshold reviewed per company/currency; unknown price lines reported separately |
| Needs review | Unique unresolved purchases/documents requiring attention | One record can have several reasons but is counted once; stock tasks remain a separate category |

Until complete spending coverage is verified, say Recorded purchases or Recorded tire costs, as appropriate to the actual dataset. Never label invoice totals or stock receipts Total spending. Unavailable cards explain what is missing instead of showing zero or forcing Ramp connection.

| Report | Display | Decision supported |
|---|---|---|
| Spending over time | Line chart by day/week/month | See trends and unusual spikes |
| Categories | Ranked horizontal bars | Compare tires, parts, fluids, meals and other expenses |
| Largest purchases | Ranked table with optional inline bars | See quantity, unit price, line total, supplier, shop and receipt together |
| Shops | Side-by-side bars with exact-value table | Compare costs under the same basis; cost per serviced truck only with a trustworthy distinct-truck denominator |
| Suppliers | Ranked horizontal bars and evidence table | See spending concentration and purchase counts |
| Product prices | Price-over-time chart for one comparable product | See price changes without mixing brands, conditions, packs or currencies |
| Buying locations | Stacked product/delivery/other known-cost bars and a comparison table | Compare delivered costs for the same requested quantity/destination; visibly incomplete bars cannot win a cheapest ranking |
| Truck | Monthly cost bars and existing service-history list/timeline | Connect recorded costs to repairs without counting a paid purchase and its later consumption twice |
| Stock | Low-stock list and aging bars | Replenishment and slow-moving expensive stock; only offer low-stock signals with configured thresholds and aging with supported receipt-layer dates |
| Tires | Counts, mileage/cost table, comparison bars and existing lifecycle timeline | Review current fitment and supported performance |

Tire displays include Currently fitted, In stock and Removed during period as explicitly different measures. Show tracked miles by physical tire, and supported cost per 1,000 miles. Compare brand/model only within comparable use, position and service-life cohorts. Display sample sizes and data coverage; completed lives and still-running tires have separate views. Removal reasons use horizontal bars. Unknown reasons remain a category. The individual timeline shows purchase, installation, rotation, removal, repair/retread and reinstallation from real records. Planned metrics remain unavailable until their required evidence exists.

Ask chooses a default display by question: time trend → line; ranking/category → bars; price comparison → bars plus exact table; full truck report → cards, cost bars and existing history; receipts → table with links. A simple Chart/Table switch appears only where meaningful. Use the same result in both displays and exports. Avoid gauges, 3D charts, decorative animations, dual axes and pie-chart grids.

Chart interactions stay simple: select a bar/point or its keyboard-accessible table row to open contributing records under the same scope. Always provide exact values, units, currency, date basis and source freshness without requiring hover. Mobile uses readable labels, short ranked lists and the table/detail alternative. No financial meaning depends on color alone.

## 2. Verified starting point and gaps

Fresh staging checks in this planning sequence found:

- Reports is currently an inventory operations page with a single-shop filter, stock/reconciliation tables, commitments, transfers, custody and loaded-window CSV export. Earlier live export succeeded, but uses generic value columns and is not a complete filtered export.
- Settings already contains integration summary cards and dedicated management views. Samsara is connected; Odoo is configured but its displayed location mappings require review. Neither status proves complete reporting coverage.
- G2025 resolves to one visible 2020 Freightliner Cascadia. Its mileage is displayed, but installed-parts controls require company/receiving-location context. Reporting must preserve this gap rather than infer missing history or silently assign a company/location.
- No Ramp adapter or Ask reporting module exists in the inspected application code.

Reusable owners:

| Area | Current owner |
|---|---|
| Operational reports | `frontend/src/features/inventory/InventoryReports.jsx`; `src/server/modules/inventory/inventory-reports.service.js` |
| Admin integration UI | `frontend/src/features/admin/integrations/IntegrationsSettings.jsx`, `provider-registry.js`; `frontend/src/features/admin/workspace/AdminSettingsWorkspace.jsx` |
| Integration authorization/routes | `src/server/routes/integrations.routes.js`; existing company-role helpers |
| Credentials and durable jobs | `src/server/integrations/core/` |
| Receipt extraction and review | `src/server/modules/invoice-extraction/` |
| Purchases, receipts and batch costs | Existing inventory purchasing/receipt services and repositories |
| Vehicle service history | `src/server/modules/workorders/unit-service-history.service.js`; `src/server/db/repositories/service-history.repo.js`; `frontend/src/features/workorder-modules/unit/UnitServiceHistory.jsx` |
| Vehicle mileage | `src/server/db/repositories/asset-mileage.repo.js`; Samsara mapper/sync services |
| Physical part identity and removal | Existing serialized usage, `inventory-reuse.repo.js`, `UnitPartsLifecycle.jsx` and custody UI |

Real Ramp authorization, customer entitlements, OCR completeness and source-to-company mappings are not yet tested. No complete lifetime tire mileage for G2025 was established. Resolve these through a bounded pilot before promising coverage.

## 3. Shared reporting architecture

Create a narrow reporting module, proposed under `src/server/modules/reports/`, and UI under `frontend/src/features/reports/`.

```text
Existing records + synchronized provider records
                   ↓
Permission-aware report datasets and metric definitions
                   ↓
Validated report request → server calculations → report result
                                  ↓
                         Shared renderer/export
                         ↙                 ↘
                     Reports               Ask
```

The model interprets a question and proposes a structured report request. It does not receive unrestricted SQL access, choose its own tenant scope, execute arbitrary code or calculate authoritative totals in prose.

The report request supports approved datasets, measures, dimensions, filters, date basis, grouping, ordering, comparisons and chart choices. This permits custom combinations rather than a separate endpoint for every phrasing. Unsupported measures return an explicit capability/data gap.

Server-owned context includes the authenticated actor, allowed companies/locations, financial-field permissions and timezone. Resolve names to authorized stable IDs before executing. Never trust a company ID or permission claim generated by the model.

A result contains: definition version, report title, effective scope/period, generation time, source freshness, summaries, typed columns/rows, charts, totals, pagination, coverage/missing-data notices, record evidence links and the result/snapshot ID. Explain available data separately from unavailable sections.

Define a single report registry and money/UOM calculation layer used by basic views, Ask, saved reports, widgets and exports. Queries use indexed, parameterized server builders against approved relationships. Prevent join multiplication across transactions, payments, receipts and invoice lines. Full-dataset aggregates are independent of the display page.

No new warehouse or vector database is required initially. Reuse existing workers for long reports/exports and source sync. Add caching only after measurement, with tenant/role/scope/source-version keys and explicit invalidation.

## 4. Data additions and identity rules

Use additive migrations; assign migration numbers only against the current migration head at implementation time. Reuse compatible existing tables before creating a second record owner.

Proposed logical additions:

| Record family | Required information |
|---|---|
| Ramp connection/mapping | External business/entity IDs, company mapping, encrypted credentials, scopes, status, checkpoints and coverage |
| External event/object evidence | Provider event ID, object ID/type, source revision/time, payload hash, processing status and retry evidence |
| Recorded purchases/lines | Supplier/branch, buyer/card reference, original amounts/currency, category, quantity/UOM/package, tax/discount/freight, source documents and status |
| Purchase links/allocations | Transaction-to-purchase amounts; invoice/receipt/PO/stock/workorder/vehicle references, match basis and review state |
| Categories/rules | Company-owned categories, merchant/product rules, correction evidence and audit history |
| Delivery allocations | Actual/quoted/estimated/unknown state, linked invoice/charge, allocation method and allocation amounts |
| Report definitions/results | Owner, sharing permissions, validated request, version, snapshot metadata and pin settings |
| Tire installation periods | Physical tire ID, vehicle, wheel position, effective dates, mileage observations/source, opening/closing evidence and service-life reference |

External uniqueness must survive reconnection: bind provider business/entity/object identity to company scope, not only a newly created connection ID. Documents may link to multiple payments and payments to multiple documents through explicit amounts; do not assume one-to-one.

Keep money in exact currency-aware representations; do not use floating-point arithmetic for authoritative money. Preserve raw provider amounts and currency units. Do not combine currencies without a documented conversion basis and date.

Resolve products with catalog/manufacturer identity, condition and known pack conversion. Similar descriptions, matching merchant names or identical part numbers across brands are not sufficient identity evidence. Resolve trucks through company-scoped asset IDs and explicit VIN/provider mappings, retaining unit-number aliases without cross-company merging.

## 5. Report catalog and measure definitions

Initial basic views: Overview, Purchases, Spending, Prices and suppliers, Expensive items, Trucks, Tires and Stock. They are choices inside Reports, not additional primary sections.

Initial Ask acceptance questions:

- Full report for G2025; last-year and tires-only refinements.
- Tire spending for a selected month, linked to receipts.
- Products above a user-selected unit-price threshold.
- Same-product price comparison across supplier branches and destination shops.
- Existing stock versus another purchase for a selected receiving shop.
- Missing receipts, unknown categories, incomplete costs and missing truck links.

Authoritative definitions:

- Settled spending: signed settled transaction amounts, including refunds/reversals correctly; pending and declined activity shown separately.
- Recorded purchases: goods/services purchase records; a matched payment is not another purchase.
- Open commitments: approved outstanding order quantities and supported prices, excluding already-purchased draft paperwork.
- Parts consumed/installed: canonical physical usage net of supported reversals, not estimates/reservations or every ledger representation summed together.
- Current stock: current balance as of a shown timestamp. A reporting-period filter does not silently turn it into a historical balance. Historical stock requires a separately validated reconstruction and adequate ledger coverage.
- Original paid price and corrected inventory cost remain separate measures; neither overwrites an issued snapshot or original invoice.
- Expensive unit prices and expensive total orders are separate rankings. Thresholds are company/currency-aware and configurable.
- Unknown costs/readings remain unknown, with coverage counts and supported partial totals. Do not publish a complete stock valuation without the required cost/valuation policy.

Use company-local date boundaries, explicit purchase/settlement/receipt date basis, valid fractional quantities and weighted quantity-aware comparisons where relevant.

## 6. Ramp implementation and admin setup

### One-time setup by our engineering team

1. Verify the eligible Ramp app registration/distribution path and sandbox access for our target customers. Confirm supported grants and account/plan scopes before advertising a working Connect flow.
2. Configure the server-side app credentials and exact HTTPS callback. Proposed environment names: `RAMP_OAUTH_CLIENT_ID`, `RAMP_OAUTH_CLIENT_SECRET`, `RAMP_OAUTH_REDIRECT_URI`, `RAMP_API_BASE_URL`, and rollout enablement flags. These are proposed configuration names, not existing variables or values.
3. Reuse the existing integration encryption key/version infrastructure; do not expose app secrets or per-business tokens to the frontend. Staging and production use separate credentials/callbacks.
4. Register the adapter/jobs, authenticated admin routes and webhook route, then verify in sandbox.

The target customer flow uses authorization-code OAuth. An internal client-credentials pilot may establish data access when appropriate, but must not become a secret-pasting form for every customer. Ramp documents separate grants for internal and third-party applications and resource-specific scopes: [Authorization](https://docs.ramp.com/developer-api/v1/authorization).

### Runtime connection

- Explicit authorized company context at OAuth start; expiring, one-use state bound to actor/company/session and permitted return destination. Recheck authority at completion; reject account substitutions or duplicate entity mappings.
- Initial data permissions cover transactions, receipts and the minimum business/entity/user/card metadata actually needed. Read scopes such as `transactions:read` and `receipts:read`; request extra accounting/bill/PO data only when the enabled feature requires it. No payments write, transaction write, card issuance or card-vault access.
- Store access/refresh credentials encrypted with business/company context. Serialize refresh races, redact secrets and surface lost permissions as Needs attention. Respect actual provider token/grant behavior verified in the pilot.
- A multi-entity business must explicitly map imported entities to our companies. Hold unmapped or ambiguous objects for review rather than falling back to a default company.
- Status distinguishes Not connected, Connecting, Importing, Connected, Limited access, Needs attention, Paused and Disconnected. Show selected history coverage, progress and last successful sync.

### Sync and documents

- Paginated, restartable history import; stable object IDs, checkpoints and overlap reconciliation for late changes. Do not read providers on every Reports page load.
- Verify Ramp webhook HMAC against raw bytes, validate business binding, durably store/deduplicate the event before acknowledgment, then queue processing. Handle verification challenges separately. Fetch the latest authorized object so out-of-order delivery cannot regress state. Webhook setup may register integration subscriptions but must not mutate spending/business transactions. [Webhooks](https://docs.ramp.com/developer-api/v1/webhooks).
- Scheduled reconciliation backs up notifications; handle rate limits, retries, delayed receipt attachments, reversals and reconnects without duplicates. Do not replay provider mock events into live customer import handlers during testing.
- Request available structured receipt OCR. Reuse our extractor only when needed, preserving source confidence and evidence. Ramp OCR can be absent, and receipt download URLs expire; retrieve through a secure backend and reuse the existing private document storage/retention controls. [Receipts](https://docs.ramp.com/developer-api/v1/api/receipts).
- Imports may continue with a clearly labeled limited capability when a secondary scope is unavailable; never portray missing access as zero spending.
- Pause/disconnect blocks new work and credential use, including already queued jobs. Retain imported evidence and existing purchase links according to policy; reconnect resumes stable source identities.

## 7. Categories and receipt-to-purchase workflow

Start with Tires, Parts, Oil and fluids, Fuel/DEF, Outside repairs, Tools/equipment, Shop supplies, Meals, Travel/lodging, Tolls/parking and Other/Needs review. Preserve provider category metadata; user corrections create company-owned rules with audit evidence.

Category, inventory handling and sales-tax category are separate. A fuel-station merchant may sell fuel, food and oil. Split the receipt into lines and reconcile discounts/tax/freight/tips/rounding to the actual total. Unallocated amounts remain visible rather than guessed.

Match confirmed external identity first; otherwise suggest a match using supplier/document reference, currency, amount, dates and line evidence. Ambiguity goes to review. Separate bill and card imports describing one purchase must not double count it.

Every charge creates/updates spending evidence. Eligible supplier receipts match existing POs before preparing another draft. Receipt-derived drafts are clearly already purchased, not supplier orders to resend and not proof of prior approval. Respect existing purchase approval policy and retain the existing no-PO route where valid.

Only eligible physical lines prepare receiving. Food and other operating expenses never create inventory receipts or fake catalog parts. A stock part bought directly for a job retains its physical tracking policy; this does not globally change it to `no_stock`. Human-confirmed arrival uses canonical receiving/issue actions, exact bins and required serialized identities, with idempotency and partial delivery support. No import, OCR decision or report changes stock by itself.

## 8. Delivery and cross-location recommendations

Maintain four explicit delivery-cost states: actual, quoted, estimated and unknown. Zero requires explicit evidence. Link a carrier bill or internal transport expense to the relevant purchase/shipment, avoiding duplicate counting when the charge already appears on the supplier invoice.

Store original shipping, handling, discounts, deposits and taxes separately. Do not recalculate purchase tax from customer sales-tax settings. A shared allocation method must be visible and reconcile exactly; weight-based allocations require real weights, otherwise use the configured supported method and label it. Unresolved allocations block confident per-item delivered-cost comparisons.

Compare exact comparable goods, dates, volumes, currency, condition, package sizes and supplier branches. Prefer recent supported observations, show sample size and separate promotions/volume terms. A historical low is evidence of a past price, not a live offer.

For a destination and requested quantity, calculate supported purchase/transfer alternatives with delivery, existing stock, lead time and applicable constraints. Unknown availability or charges produce a comparison with gaps, not a guaranteed recommendation. Live quotes/availability are a later verified supplier capability; do not imply Ramp supplies current offers.

Label potential savings versus realized spending distinctly. Recommendations can open Purchasing with suggested lines, but cannot place an order or move stock. Default comparisons stay within one company; cross-company visibility does not authorize intercompany stock transfers.

## 9. Full truck reports and tires

Reuse service-history, inspection, mileage, workorder and physical-usage owners. Build a permission-aware asset reader for reporting rather than requiring every report to begin with a workorder. Preserve Odoo source/freshness and unverified installation evidence.

The G2025 report must identify the truck, show available current state and recorded history, and disclose missing company/receiving context. Do not auto-assign a shop merely to complete the report, discard earlier aliases or infer a truck from a cardholder alone.

Tires use company-owned physical serial/QR identity plus catalog identity. Installation periods store actual effective event time, not merely later approval/entry time; wheel position when known; sourced mileage observations; and opening/closing evidence. Reuse the existing part picker and lifecycle controls, adding only tire-specific conditional fields.

Miles for one closed period equal validated closing minus opening mileage; active periods use the latest suitable observation and show freshness. Sum periods across trucks. Storage/repair adds no miles; rotation preserves lifetime history; retread starts a new service life under the same carcass identity. Enforce non-overlapping assignments and valid known position occupancy, with atomic swaps.

Handle stale/missing readings, odometer replacements, source changes and impossible jumps explicitly. Trailer distance requires trailer telemetry or validated attachment history. Historical tires without a starting reading may begin a verified tracking baseline today, labeled Miles tracked since date; do not invent lifetime mileage.

Report purchased count, installation events, unique tires currently fitted, removals, stock returns, repairs, cores and scrap separately. Compare completed comparable lives separately from still-running tires, with mileage/cost coverage and sample size. Reuse captured source cost and approved repair/retread/credit evidence; unknown cost is not zero.

## 10. Ask, saved reports and document output

Bounded tools include authorized entity lookup, report execution and evidence retrieval. The model can combine approved measures/dimensions but cannot invent joins, metrics, facts or executable queries. Handle unsupported requests with an explicit gap and a useful supported report.

Follow-ups operate on a versioned report definition. Dates/scope remain visible. If a follow-up could switch company, vehicle or cost basis unexpectedly, resolve the ambiguity first. Model failure does not disable basic Reports; show a retryable explanation and keep the last valid report/draft.

Save definitions separately from dated results. Pin definitions using the same execution service. Export a particular generated result so PDF/CSV agrees with the screen; revalidate access at export/share/download. Use clear column names, currencies, period, as-of time, missing-data coverage and source references. Support complete filtered CSV and readable multipage PDF, preserving the existing document-scaling behavior.

Start with private saved reports and authenticated links; add sharing only with explicit owner/recipient permissions. Schedules and broader forecasting are later features, not requirements for the first usable custom reports.

## 11. Implementation phases and completion gates

| Phase | Build | Completion gate |
|---|---|---|
| 0 — Evidence and contracts | Audit representative identities and source coverage; agree metric registry, data mapping, Ramp grants and additive schema | Written source/metric/permission map, pilot readiness and preservation baseline |
| 1 — Both report interfaces | Shared server service/request/result, common renderer, Reports/Ask navigation, basic existing-data views and G2025/price questions, CSV/PDF foundations | Same scope gives identical totals in both interfaces; incomplete data is explicit; old report routes remain usable |
| 2 — Ramp and spending | Admin card/OAuth/mapping, durable sync, private receipts, category review and spending datasets | Sandbox then authorized read-only staging pilot reconciles to source, including refunds/retries; no stock mutations |
| 3 — Purchasing and delivered cost | Purchase matching, already-purchased drafts, eligible receiving preparation, delivery allocation and comparable supplier/branch prices | Mixed receipts and partial deliveries work without duplicate POs, spend or inventory; supported landed-cost calculations reconcile |
| 4 — Tire evidence | Installation periods, conditional lifecycle inputs, sourced mileage, tire/vehicle performance reports | Rotation/truck changes/retreads/unknown history and trailer gaps produce truthful mileage/cost outputs |
| 5 — Daily-use finish | Saved definitions/pins, complete exports, performance/accessibility and optional sharing | Live owner workflows, phone layouts, source drill-down, source freshness and permission revocation pass |

Deliver both primary sections early. Do not advertise complete Ramp spending or lifetime tire reports before their data phases pass. Preserve one canonical Add part action; no new Add labor action or duplicate inventory writer.

Suggested disjoint implementation ownership after implementation is authorized: reporting service/data contracts; Ramp adapter/admin setup; report UI/Ask renderer; tire lifecycle extension. Resolve file ownership before parallel work. Independent verification/review follows a frozen final source state, not active writers.

## 12. Test plan

Add behavioral tests to normal CI commands. Every bug fix must show a failing regression baseline and passing fix; source-text assertions alone do not prove an interaction.

| Boundary | Required tests |
|---|---|
| Data/DB | Stable source IDs across reconnect, revisions/refunds, match ambiguity, many-to-many allocations, exact money/UOM, no multiplied joins, consistent snapshots, tire period constraints, additive migration preservation |
| OAuth/admin | One-use state, callback tampering, revoked role/session, wrong business/entity/company, missing/limited scopes, refresh race, reconnect, pause/disconnect, no secret leakage |
| Sync/webhooks | Real signature validation, tampered bytes, duplicate/out-of-order events, durable queue failure, 429/5xx retry, pagination/backfill restart, late documents and expired URLs |
| Reporting/API | Authorized and cross-tenant negatives before totals, metric/date/currency definitions, missing versus zero, complete aggregates beyond page size, safe validation and timeouts |
| Ask | Paraphrases resolve to equivalent reports, safe refinements, ambiguous trucks, unsupported metrics, receipt prompt injection, invented record-link prevention, model failure/cancellation |
| Browser | Admin Connect/return/import/error/reconnect states; both report sections; filter edits; evidence drill-down; save/pin/export; keyboard/focus and phone geometry |
| Purchasing | Mixed tires/oil/food receipt, duplicate upload/card/bill, unknown SKU/pack, actual/unknown freight, partial serial receiving, retrospective draft never sent, refunds independent of physical returns |
| Tires | Actual versus entered/approved time, rotation, swaps, moves, storage, repair/retread, missing/backwards/stale/source-changed mileage, trailer gaps and partial cost coverage |
| Regression | Existing purchases/transfers/counts/removals and estimate→workorder→invoice with and without customer approval; saved tax categories and price snapshots remain intact |

Use disposable local databases and labeled QA records for mutations; never test against existing business inventory. Run relevant focused suites, the normal inventory/pricing/stock-UI suites when those owners change, and `npm run verify` near each stable release. Add the report/Ramp/tire suites to CI rather than leaving standalone scripts.

## 13. Rollout, operations and rollback

Use additive schemas and independent enablement for Ramp import, new reporting and Ask. Preserve old URLs through compatible routes/redirects and keep existing operational report access until parity is established. Do not change batch, invoice, stock or issued-price history during backfill.

Before migration: capture source manifest, backup/restore proof, row identities/hashes and relevant source/inventory totals. Rehearse representative legacy data. For staging, identify the exact environment and deploy source SHA, verify migration checksums/readiness, then run authorized labeled QA. Git parity alone is not deployment proof.

Monitor import checkpoints/coverage, failures/retries, webhook backlog, unmatched purchases, report latency, expensive queries, AI failures and any unexpected inventory movement. Imported Ramp records must produce zero stock movements before physical confirmation.

Rollback first disables the affected import/Ask/report feature and pauses queued work. Preserve normalized evidence, mappings and existing stock; do not erase imported history or run destructive down migrations. Re-enable the previous UI/service where compatible, then reconcile checkpoints and duplicate guards before resuming.

No actual provider connection, implementation, commit, push, deployment or scheduling is part of this planning request.

## 14. External capability references and remaining gates

- Ramp authorization/grants, minimum scopes and plan-specific endpoint access: <https://docs.ramp.com/developer-api/v1/authorization>
- Ramp transactions and source fields: <https://docs.ramp.com/developer-api/v1/api/transactions>
- Receipts, optional structured OCR and expiring download links: <https://docs.ramp.com/developer-api/v1/api/receipts>
- Webhook verification, signatures, duplicate IDs and delivery ordering: <https://docs.ramp.com/developer-api/v1/webhooks>
- Samsara mileage-source distinctions to verify when implementing tire distance: <https://developers.samsara.com/docs/mileage-and-distance>

Before connecting a real account, verify its Ramp app/grant/plan access and inspect a small authorized sample for entity IDs, receipt OCR and purchase completeness. Before claiming G2025 completeness, resolve its permitted source links and measure actual history coverage. Before live buying recommendations, obtain current quotes/availability and delivery evidence. These are bounded implementation gates, not reasons to invent data or to build a second reporting system.

## 15. Stress test: remaining loose corners and explicit resolutions

This is a design review, not proof that unbuilt features work. Fresh staging read on November 29 reconfirmed that current Reports loads operational tables and changes data when its location changes. Selecting QA Stock Release Shop 1129 displayed four stock rows, three released custody records and a completed transfer. Reload reset the location to AZ yard. Current code initializes location state from the first location rather than a persisted report definition/URL. Preserve this observation as a scoped future regression requirement; no runtime fix was made in this plan turn.

| Stress case | Required resolution / acceptance check |
|---|---|
| Changing shop/date while requests are running | Cancel/ignore obsolete responses; chart, table, cards and drill-down use one request/result scope; never show old totals under a new shop label |
| Reload, Back, shared link or saved report | Persist allowed filters/definition in canonical route state; restore after reload; reauthorize stale/deleted company/shop IDs and explain invalid scope |
| Earlier period missing history; current month unfinished | Compare equivalent elapsed periods and timezone boundaries; label partial import coverage; no percentage from a zero/missing baseline |
| Refund exceeds purchases or arrives in another month | Signed spending can be negative; charts support negative values; use explicit settlement date basis and link the original purchase when known |
| Several currencies or quantity units | Separate currency totals unless explicit sourced FX conversion is enabled; no FX engine initially; never add gallons and pieces or average incompatible pack prices |
| Chart shows top ten | Label Top ten and Other where reconcilable; complete total remains independent of display limit; do not imply hidden rows are absent |
| No records, failed sync, lost permission or missing category | Distinct empty/error/limited/unknown states; uncategorized amounts reconcile; no failed API represented as zero |
| One invoice, card payment, PO and stock receipt | Link one purchase, preserve separate payment and physical movements; chart dataset has one documented cost basis; duplicate/partial payment tests |
| Company-wide expenses without a shop | Show Unassigned shop in company totals and review list; shop-filtered reports explain exclusion; never allocate by cardholder home shop without evidence |
| Renamed/moved/deleted shop or part | Group by stable IDs and preserve historical evidence; current ownership does not silently rewrite past purchase destination |
| Large quantity, deposits, discounts or mixed tax | Threshold uses normalized valid unit price, separate total ranking; deposits are not item cost; allocation reconciles to source; credits remain distinct |
| Missing shipping makes a bar appear shorter | Mark incomplete comparison, show known subtotal; exclude from guaranteed-cheapest claim until comparable costs/availability are complete |
| Stock returned, tire stored or reused part has no purchase age | Movement does not create new acquisition age; mixed-age batches remain separate; unknown age/cost stays unknown; no speculative valuation |
| More repair spending looks like worse performance | Show comparable period/use/coverage; normalize only with proven denominator; do not rank brands/shops from tiny or mismatched samples |
| A tire has zero or missing tracked miles | Cost per mile unavailable, never divide by zero; label partial-baseline costs/miles consistently; supported matching numerator/denominator only |
| Needs review includes restricted records | Apply permissions before counts and aggregation; deduplicate reasons; clicking preserves scope without leaking hidden amounts |
| Same chart used by Ask, pin and export | One validated definition/version and calculation service; same dated result for on-screen/export; live pins show refresh time; no separate formulas |
| Huge report or many pins | Lazy-load nonvisible views; bounded queries and grouped aggregates; reuse result request/cache only within authorized scope; background export limits and cancellation |
| Phone, keyboard or PDF lacks hover/color | Exact-value table and focusable evidence links, readable labels; print-safe charts; mobile viewport checks and multipage PDF inspection |
| AI or provider unavailable | Basic verified-data reports remain usable; last successful source time and retry are clear; no automatic provider reads on every chart render |

Add chart-specific regressions for filter reload, request races, negative/refund values, elapsed-period comparisons, top-N reconciliation, unknown delivery, mixed currencies, zero-mile tires, access-revoked exports and identical chart/table/widget totals. These augment section 12 and must enter normal CI before release.

## 16. Minimal implementation and when to start

### Reuse first; keep new code narrow

| Reuse | How |
|---|---|
| InventoryReports and inventory-reports.service.js | Keep current operational Stock view working; extract reusable scoped readers/definitions only when needed; do not rewrite inventory writers or run the whole operational endpoint once per widget |
| OperationalDataTable / rows / cells, CheckpointCollection and useCheckpointPages | Existing accessible responsive tables and paging; full-report aggregates/exports must still cover the complete filter, not loaded pages |
| Dropdown, Button, route-state and SecondaryDetailPanel | Existing filters, navigation and bottom detail panels; add report route fields in the canonical owner, not duplicate localStorage/URL/draft stores |
| Purchase/receiving/cost, service-history and lifecycle readers | Existing record identities, prices, evidence links and histories; add only missing reporting aggregation and tire evidence |
| Settings integration registry, credential encryption and durable workers | One Ramp adapter and company-bound admin flow; no parallel integration framework |
| Existing document/export infrastructure | Reuse compatible auth, storage, rendering and fixed-document scaling; verify capability before promising reuse of a particular renderer |

The inspected package manifest has no dedicated chart dependency, and no shared chart/widget implementation was found in the focused component search. Do not claim one already exists. For first simple bars, use a small semantic shared component with the existing styles and table fallback. For line/stacked charts, assess one maintained accessible chart solution against the actual requirements at build time; choose one approach and lazy-load it in Reports. Do not build a general custom charting framework merely to avoid a dependency, or install several libraries. Record bundle impact and keyboard/mobile/export behavior in the decision.

Create only a small set of shared renderers: summary card, ranked bar, time series and evidence table; stacked comparisons extend the same chart adapter where supported. Basic views, Ask and pins select these through the report registry. No separate JSX implementation per question or widget type, speculative plugin system, warehouse, vector database, dashboard drag editor or auto-order engine. Separate external evidence/financial purchases from physical receipt records; reuse does not mean forcing food/card transactions into stock tables.

### Recommendation: prove a vertical slice, then build it

Do not wait for every unrelated app feature to be finished. Also do not build the entire dashboard, Ramp import and tire analytics before their source workflows are proven. Add an explicit existing-workflow acceptance gate to phase 0, then start a small read-only reporting slice. This recommendation does not authorize implementation now.

1. **Before the first reporting slice:** run current CI/relevant DB/browser checks and live labeled QA for purchase entry → partial receiving → batch costing; transfer/count/removal; and estimate → workorder → invoice with and without approval, presets and saved tax settings. Compare source records, preserved inventory and existing operational Reports under the same company/shop. Confirm permissions, current deployment SHA and filters/coverage; a blank AZ yard report is not proof of missing company-wide data. Fix relevant source-integrity blockers with RED/GREEN tests before reporting their amounts. Minor unrelated UI work does not block the slice.
2. **First usable slice:** keep current Stock reports, add the shared Reports/Ask shell and supported purchase tables, expensive-item view, basic trend/category charts only where source coverage supports them. Limit initial Ask to the approved registry, with genuine available questions and explicit gaps. Start without customization machinery. Show Recorded purchases rather than complete spending until payment/import reconciliation exists. Gate Overview widgets by coverage rather than fake sample figures or zeros.
3. **Before Ramp goes live:** validate real authorized pilot access, entity mapping, source amounts/refunds, OCR/matching, idempotency and zero stock movements during import. Then enable complete supported spending views and the existing planned settings card. The connection phase can proceed while unrelated app polish continues.
4. **Before tire performance goes live:** prove physical identity, installation periods and sourced mileage through moves/rotation/retread; release purchase counts earlier, but do not offer lifetime or brand-performance claims without the evidence gates.
5. **Before broader rollout:** reconcile all chart/table/export/widget amounts for representative scopes and dates; verify mobile/keyboard/PDF and source-drill-down; run existing workflow regressions again. Enable per company, observe performance and retain the previous operational view until parity is proven.

The phase-0/1 ordering above refines section 11: interface structure can arrive early, but each metric becomes available only after its source-specific gate. Current checks in this planning turn cover report viewing/filtering/reload, not a fresh full-app workflow certification. No inference that the entire app is now proved is permitted.
