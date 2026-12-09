# Ask: app assistant and evidence-backed custom reports

Status: PLAN ONLY. December 7, 2026, America/Los_Angeles.
User requested live testing and a build plan. No application changes, credentials,
inventory writes, imports, commits, pushes or deployments authorized by this plan.

## 1. What was actually checked

Signed-in staging, release a9a46f9, existing DEMO company with Chino and Pomona
shops. Submitted three actual Ask requests: DEF purchases/usage by every yard;
truck repair-cost ranking; DEF fill counts and gallons by truck. Each returned
`Ask Reports provider authentication is not configured.` No successful live AI
interpretation, clarification or generated report can be claimed.

Read canonical source owners and performed a REPEATABLE READ READ ONLY database
audit restricted to those two shops and their company. Chino has 3 posted delivery
records/9 lines, 6 consumed aggregate usages all linked to vehicle workorders,
2 completed vehicle workorders and 2 current vehicle-linked invoices. Pomona has
no native delivery or workorder/aggregate-use records in this QA scope. No DEF
catalog match exists in this company. One known internal-cost labor rate and one
known selling rate exist; this is not proof every job has complete labor cost.
Existing oil example: 5 gal, two uses of 2.5 gal, recorded parts cost $57.50. That
is a useful source reconciliation, not a real DEF report or a company-wide audit.

Current implementation evidence:
- reports.schemas.js permits only receipt lines, receipt value trend, expensive
  receipt unit costs and exact-part price history.
- reports-ask.service.js supports limited entity clarification, rejects trucks,
  accepts one part/shop interpretation and returns one report. It has no durable
  multi-turn report plan or compound purchase+usage answer.
- reports-ask.provider.js is a bounded structured interpreter with a 15-second
  timeout, not a long-running report agent. Replacing its key alone is insufficient.
- Purchase definition accepts multiple authorized location IDs, but current UI
  selects one shop; supplier/day charts do not provide grouped yard comparisons.
- StockUsageCharts.jsx presents distinct workorder counts, not daily gallons;
  selecting a day replaces the part evidence selection. Usage analytics already
  owns actual-use/cost lineage and evidence pagination.
- Usage rows require workorders and record consumed_at; no dedicated dispensing/
  refill event table was found. A line or workorder is not an individual fill.
- Customer invoices, revisions, payment records, assets, mileage and versioned
  labor pricing exist. Truck-cost aggregation and its definitions remain unbuilt.
- Existing integration worker has leases/retries. It is integration-specific;
  reuse suitable primitives/conventions, not fake an integration account for reports.
- Existing CSV omits displayed usage quantities/period/cost. Ask error also leaks
  into the ordinary Reports panel after switching tabs.

Focused existing tests: 27/27 passed for Ask provider/service, definitions/scope
and usage analytics. These use fixtures/dependencies and do not prove hosted AI
credentials, realistic DEF data, or the proposed capabilities work.

## 2. Product contract

Ask should answer flexible questions about authorized, recorded business data,
ask targeted questions when meaning is ambiguous, and produce a real report page.
It must distinguish a supported answer, an incomplete answer, missing data,
permission limitations and an unsupported calculation. Never promise knowledge
of unrecorded purchases, fill events, labor costs or vehicle history.

One complete release should cover these reporting question families end to end,
plus app help, record lookup and mixed conversations specified below:
1. Received quantity/value and actual consumption by yard, day/week/month, part
   or confirmed product family; compound received-versus-used reports.
2. Vehicle consumption rankings, with dated workorder evidence.
3. Confirmed refill counts and quantities, where actual refill events exist.
4. Vehicle repair rankings by known internal cost or invoiced charges, explicitly
   distinguished; parts/labor components and missing-source coverage.

Do not create a separate hardcoded report for every wording. Compose supported
metrics and dimensions through one validated report definition shared by Ask and
manual reporting. Add new domains only when their canonical owner is mapped and
verified, rather than handing the model unrestricted database access.

## 3. Clarify meaning without creating another long form

Use the selected company, authorized yards, timezone and current report scope.
Explicit words such as 'every yard' expand to all allowed yards within that
company; never silently use only the selected yard or cross into another company.
Show resolved dates and yards on the report. 'Last week' should use the configured
business week, with its absolute dates visible; 'last month' means the completed
calendar month. On Dec7, the default Monday–Sunday last week is Nov30–Dec6 and
last month is Nov1–Nov30, not the current demo activity in December.

Ask one short question at a time only when it changes the answer:
- 'Purchased: received into stock, ordered, or paid to suppliers?'
- 'Do you mean all DEF products, or this specific brand/package?'
- 'Most expensive: what it cost us, or what we invoiced the customer?'

Reuse a confirmed choice for follow-up questions in this report conversation;
show assumptions and allow edits. An explicit request for gallons/day requires
no extra question about whether a graph is wanted. Invalid/ambiguous unit numbers
resolve against stable asset IDs and may show make/model/VIN suffix, not guessed
matches. Missing source data needs a clear limitation, not repeated clarification.

## 4. Reusable data and metric layer

Extend the report definition with a validated list of metrics, grouping dimensions,
scope, explicit date basis, product/asset filters, currency/unit, ranking and
coverage rules. Example: received_quantity + consumed_quantity grouped by yard
and day. Register each metric against its canonical query owner and allowed joins.
The model chooses a plan; server queries calculate every quantity, price and rank.
The model may not issue arbitrary SQL, generate executable UI, broaden access or
invent rates, IDs or source documents.

Canonical adapters:
- Purchases: posted PO deliveries, usable received quantities and recorded costs.
  Existing receipt reporting is not all spending: expand separately to verified
  direct receipts or linked supplier documents only where those sources exist.
  Ordered, received and paid measures remain different. Link receipts/invoices/card
  evidence to the same purchase identity to avoid counting the same spend twice.
- Consumption: existing actual-use analytics, aggregate and serialized lineage,
  usage location, workorder and asset. Reservations/estimates are not use;
  transfers/count adjustments are not vehicle consumption. Define gross issues,
  net returns and reversals explicitly and retain original event dates.
- Repairs: actual parts cost allocations plus verified job-time internal labor
  snapshots where known. Invoiced charges and cash collected are separate metrics.
  Do not use current selling rates as historical labor cost or count tax as repair
  cost silently. Include external repair bills only when linked, posted source
  evidence is available; otherwise show that component unavailable.
- History: cached Odoo service lines do not prove purchases, consumption or costs.
  Retain existing source coverage and verified historical shop mappings; never
  convert history into stock/workorders just to populate a chart.

Product families: DEF must refer to the fluid, not DEF sensors/filters. Reuse catalog
identity/category and add reviewed family membership only if existing categorization
cannot represent it. Show included products. Keep fluid gallons/liters and packaged
jugs separate unless an explicit pack-size/conversion is known. Use exact decimals
for totals; approximate numeric coordinates are only for plotting. Keep currencies
separate without a selected, sourced conversion policy.

Group by the event's yard, not the truck's current assigned location. Group trucks
by stable asset identity; use unit numbers only as labels. Ownership changes and
customer portal access must not expose another customer's history.

Compute totals over the full authorized dataset in SQL; paginate only evidence.
Existing 5,000-row receipt cap must not become a silent total cap. Top-N charts
retain full totals and a visible remainder. Use a consistent read snapshot for
related sections or disclose section-specific source timestamps/coverage.

## 5. Refill counts require an actual event

Current workorder aggregate rows may combine quantities, adjustments and several
operations. consumed_at is not guaranteed to be the physical fill time. Do not
rename workorder counts as 'times filled'. Until there is event evidence, answer
'2 workorders recorded DEF use; individual fill count is unavailable.'

For the full refill feature, add a compact Record fill interaction to the existing
bulk-use flow: vehicle, product/quantity/unit; yard/user/time inferred with an
editable occurrence time. Each fill has a stable ID, occurred_at, recorded_at,
company, yard, asset, quantity/unit, provenance and a link to its canonical issue.
Corrections/reversals preserve audit history. Count valid fill IDs, not lines,
stock allocations or edited events. Batch splits still count as one fill.

Current aggregate consumption requires a workorder. Standalone yard fills therefore
need an explicit supported source path through the same stock/cost transaction
services; do not invent hidden repair workorders or subtract stock twice. A fill
record linked to workorder use posts only once. Meter/provider imports need stable
external IDs, deduplication, reconciliation and late-event handling before inclusion.
Historical fill counts cannot be backfilled from guesses.

## 6. Conversation and long-running execution

Keep the existing Ask entry point, adding conversation/report state rather than a
second chatbot. Flow: understand -> clarify if needed -> validate scope/data ->
query -> reconcile -> render. Simple reports should stay fast. Longer reports run
as durable jobs, so closing the tab does not lose them.

Use a small report-run record for the validated question/clarifications, definition
version, actor/scope, status, source timestamps, checked result/evidence manifest,
errors and generated artifact references. Reuse worker/retry/lease patterns already
present; avoid adding a general workflow platform. State names cover queued,
working, needs clarification, complete, partially complete, failed and cancelled.
Checkpoint resumable work, cap query/tool work and output, retry only safe steps,
prevent duplicate runs and support cancellation. Do not hold a DB transaction open
while waiting for the AI. Reauthorize on resume, result view, evidence and download.

Progress should be useful: 'Checking purchases', 'Comparing yard usage', 'Preparing
report'. No invented percentage or fake streaming totals. A failed optional section
may yield an explicitly partial report; a failed core measure cannot claim success.
Ground narrative statements in returned metric IDs and evidence. Store snapshots
and recompute on explicit Refresh so old answers remain auditable.

## 7. Output

The user types a normal question. If needed, a short choice appears in the same
conversation. Once enough information is clear, a full report appears beside or
below it, using the existing Reports page rather than a detached generated app.

Example report (no invented numbers):

    DEF purchases and usage
    Nov30–Dec6 · All authorized yards · Gallons
    [Received] [Used] [Recorded purchase value] [Data coverage]
    [Received versus used by yard: grouped bars]
    [Daily usage: bars; select a yard or truck]
    Yard        Received      Used       Fill events      Known cost
    Chino       sourced       sourced   sourced/unknown   sourced/unknown
    Pomona      no records    no records  unavailable     unknown
    [Receipts] [Usage/workorders] [Included products and assumptions]
    Ask a follow-up…                       Download PDF / CSV

Select a yard, truck or day to filter the corresponding evidence while preserving
other scope. Follow-ups such as 'only Chino', 'show daily', 'which truck used the
most?' or 'compare last month' revise the same report definition and keep earlier
versions available. Do not ask the user to rebuild filters every time.

Reuse ReportChart, daily bars, tooltips, compact-summary behavior, OperationalDataTable,
filter chips and export/print infrastructure. Make summary/column labels configurable
instead of duplicating the purchase-only renderer. Allowlisted report sections may
be KPIs, bars/lines, tables, short evidence-backed text or coverage notes. No AI HTML
or custom code. Phone layout stacks sections; tables use the shared responsive
pattern. Keep keyboard focus visible, summaries/headers sticky where appropriate,
reduced motion, and tap amounts. CSV/PDF must contain the same period, metric meaning,
units, totals, filters and coverage as the checked on-screen report, including all
report rows where the export promises completeness.

## 8. Build order and completion gates

A. Restore provider authentication with a real hosted Ask success test; isolate
provider errors to Ask. Establish the conversation and role-aware app-help paths
using the shared request routing and curated knowledge contract below. Do not confuse this with finishing broader reporting.
B. Implement common definition/metric registry and deterministic multi-yard
purchase/quantity/usage queries; complete part+day filtering and quantity exports.
C. Connect Ask planning + targeted clarification + compound reports to those
metrics. Finish full report rendering, follow-up context, saved jobs, cancel/retry,
source freshness, evidence and downloads in the same vertical slice.
D. Complete truck repair measures against existing sources, cost-versus-charge
clarification, revision/void handling and unknown component coverage.
E. Complete explicit refill event capture and single stock-posting lineage, then
expose refill counts. This is mandatory for the fill-count promise, not a metric
that can be faked from current workorders.
F. Run the complete acceptance matrix before staging delivery. No partial UI shell
should be labeled a finished assistant; each supported metric needs data ownership,
authorization, real queries, useful UX, regression tests and hosted verification.

No production writes are needed to test reports. Use a separate labeled QA company
for new fixtures with two yards, several trucks, multiple DEF brands/package units,
a complete month, actual fills and repair records. Preserve existing inventory and
compare pre/post hashes for all pre-existing records. This audit created none.

## 9. Stress tests and acceptance matrix

- Same question phrased several ways; unsupported metric and ambiguous product;
  explicit last-week/month/timezone boundaries and DST; no repeated known questions.
- Two yards with different volumes, a yard with confirmed zero, and a yard with
  unknown/unconnected history. Never rank absent data as proven zero or claim
  a company-wide winner from incomplete coverage without a warning.
- Bulk gallons, liters, jugs with/without pack size; missing price, multiple
  currencies, unknown internal labor, and zero/partial receipt quantities.
- One truck visits both yards or changes its unit number/owner; counts follow
  historical event identity and permissions, not current assignment.
- Multiple fills in one workorder; one fill across multiple stock batches; retries,
  duplicate imports, edits, reversal and late reporting. Exactly one stock posting.
- Purchases versus usage differ because of opening stock, transfers, held stock,
  returns or adjustments. Explain with sourced movements, not loss/theft guesses.
- Estimates/reservations excluded from actual use/cost; void/superseded invoices,
  refunds, payments and revisions cannot double-count repair charges.
- 5,000+ receipt rows and large histories: full totals equal SQL reconciliation,
  fast bounded evidence pages and exports, no silent truncation.
- Tenant/location/customer separation, role revocation mid-job, malicious text in
  supplier/invoice notes, attempts to request hidden yards or run SQL. Data content
  is evidence, never an instruction. No secrets sent into report responses.
- Refresh/close/resume/cancel/retry, provider error and partial-source failure;
  no lost clarification, stale result replacing new scope or duplicate charges.
- Desktop and phone, keyboard/tap, chart filter combinations, summary motion,
  CSV/PDF parity, source links, and readable full-page documents.

For each implemented defect, show behavioral RED before and GREEN after. Validate
queries and sums independently; hosted AI tests must actually call the provider.
Existing 27 passing tests are baseline evidence only. A restored key or convincing
AI paragraph does not satisfy the acceptance criteria.


## 10. Full product scope: one assistant, three useful response forms

The complete staff Ask product supports:
- App help: explain a real workflow and provide a link to the correct existing screen.
- Record questions: find and summarize authorized units, customers, jobs, orders,
  receipts, invoices, payments, inspections and planned service with dated sources.
- Custom reports: compose metrics, filters, dates, groupings, rankings, comparisons,
  charts and evidence into a saved report. No report-specific prompt is required.
- Mixed questions: explain a workflow using the user's current record or turn a
  short answer into a full report, preserving the conversation and selected scope.

Route the request automatically into app_help, record_lookup, analysis/report,
clarification, or unsupported/action_handoff. Do not force users to select a mode.
A short factual answer does not need a full report layout. A broad question such as
'give me everything about G2025' resolves the exact vehicle, offers a compact overview
and lets the user expand service, costs, inspections or documents. If identity is
ambiguous, clarify before disclosing records or doing expensive work.

Allow flexible questions and computed views over the registered data, rather than
claiming unrestricted knowledge or creating a bespoke implementation per question.
For unknown facts, state what is unavailable and which records would be needed.
Explanations of observed patterns must distinguish evidence from possible causes.
Do not describe a purchase/usage mismatch as theft or a mechanical failure without
supporting records. Brief ordinary conversation is fine; Ask stays focused on the app.

## 11. One minimal interface across the app

Desktop: one shared Ask entry in the app header. Opening it uses a right-side panel
with a quiet title, conversation, one composer and recent history behind a small
control. Include the current record as a removable context chip, e.g. 'WO-000123'.
From Reports, use the same conversation in a full report workspace; selecting a
report card opens that workspace without losing the conversation. Do not add a
second floating chatbot, duplicate Ask buttons or several mode selectors.

Phone: open a focused full-height conversation; open reports as a full-screen
view with Back to conversation. The composer respects keyboard/safe-area bounds.
No forced side-by-side layout, cramped chart labels or fixed overlays hiding input.
Reuse existing shared panels, buttons, input, navigation and responsive table patterns.

Default conversation shows a plain question field and at most a few contextual
examples, such as 'Explain this invoice' or 'Compare purchases by yard'. Keep history
and advanced scope controls progressively disclosed. New conversation starts clean.
Company changes require a new scope and must not carry another company's data or
entity IDs into the next answer. Previous-company history stays isolated.

App-help answer: short steps plus Open screen and supporting help source.
Record answer: concise facts, timestamp, source chips and Open record.
Report answer: a summary and report card with Open report; large tables/charts live
in the report, not a giant chat bubble. Follow-ups may modify the report or return
short explanations. Show current yards/dates/units as editable chips. Never navigate
away from an unsaved form silently. Context is explicit server-validated record IDs,
not an indiscriminate copy of page state, private fields or browser storage.

Conversation actions: stop, retry, copy, open source/report, and request a correction.
Saved report actions: rename, reopen, duplicate, refresh, export and archive. Archive
conversation history without silently deleting business records. Sharing and access
must use existing authorization; no automatic public report links or emailing.

## 12. Breadth through a capability and metric registry

Create one versioned registry declaring what data can answer which kinds of
questions, the grain/date basis/unit/currency, permission requirements, provenance,
allowed grouping/filter operators, compatible joins and coverage limitations.
The planner receives the relevant subset, not the entire database schema or all rows.

Initial domain readers and report families:

| Domain | Questions and measures | Canonical source boundary |
| --- | --- | --- |
| Workorders | Status, backlog, completed jobs, turnaround, work by unit/shop | Operational workorders and actual lifecycle timestamps; missing timestamps stay unknown |
| Estimates/invoices | Quoted vs invoiced amounts, approvals, issued documents | Document revisions/events; estimates are not actual costs or revenue |
| Payments | Collected amounts, outstanding balances, payment methods | Existing posted payment/application/reversal records; do not add payments to invoice sales |
| Purchasing | Received/ordered quantity, recorded values, suppliers, unit prices | Native PO/delivery/receipt owners; incomplete spending coverage disclosed |
| Inventory | On-hand, available, held, reserved, receipts, transfers, counts | Current stock and movement owners; label current snapshot vs historical balance |
| Usage | Quantity/jobs/cost by product, vehicle, yard and date | Existing confirmed usage/cost lineage; exclusions and return semantics explicit |
| Vehicles/history | Service history, completed work, mileage evidence | Stable asset ID, native history and labeled source history; latest GPS is not historical presence |
| Inspections/planned service | Results, failures, due/overdue/planned work | Verified inspection/finding and service-plan states; future forecast needs evidence |
| Customers | Work completed, billed amounts, balances by customer/shop | Canonical customer, workorder, document and payment identity; enforce financial permissions |
| Catalog/compatibility | Find parts, approved fitment, saved tax/pricing categories | Catalog and approved compatibility; historical use is not proof of fitment |
| Settings/app help | Where/how to perform permitted tasks, configured profile state | Curated product help and safe settings projections; no secrets or credentials |
| Documents/source history | Find and explain related receipts/invoices/service evidence | Existing access-controlled documents; extracted/legacy claims retain source quality |

Only publish a metric when its reader and acceptance tests exist. Capability states
are available, partially covered or unavailable, with a useful reason. Source
availability changes dynamically; a missing integration must not disable unrelated
questions. Tax/profile explanations describe stored configuration and workflow,
not invented rates. Full ownership cost needs additional expense evidence; repair
cost does not silently include insurance, fuel, depreciation or downtime.

Custom report operators: filtering, grouping, totals, count/distinct count, averages,
min/max, sorting/top-N, period comparisons and safe ratios/percentage change.
Compute weighted unit prices from amount/quantity; do not average batch prices
without weighting. Ratios need a valid denominator; zero/unknown previous periods
show 'not comparable', never infinity. Cost per mile requires valid dated mileage
coverage. Derived measures use a validated formula grammar over registered metrics,
not generated JavaScript, arbitrary expressions or unreviewed SQL.

Preserve fact grain: usage allocations, invoice lines and payment applications
must be aggregated separately before joining dimensions. Avoid multiplying one
invoice by every usage/payment row. Deduplication and allowed relationship paths
belong to the server-owned registry, not model reasoning.

## 13. Product knowledge for useful chatbot answers

Build a small curated, versioned help collection organized by real tasks: create
an estimate, optional approval, convert to workorder, reserve/use stock, invoice,
record payment, receive purchases, remove/reuse parts, perform inspections and
plan service. Each entry has topic, role/capability, feature/version, actual control
names, steps, route helper and verification date. Keep configuration-dependent
steps conditional, e.g. approvals depend on the saved commercial profile.

Use the workflow journal as engineering evidence when writing help, not as raw
customer-facing model context. Never feed AGENTS.md, internal findings, secrets,
operator-only notes or unreviewed repository documents into general user answers.
The curated help is published separately and updated with the feature that changes
its UI. CI should flag stale help/control references for changed supported tasks.

Start with normal indexed text/topic retrieval and existing structured record
search. Add document/semantic search only where measured retrieval gaps justify it;
no separate vector database or fine-tuning project is required for the first release.
Document search is for finding evidence and explaining text; numerical reports still
use canonical structured facts. OCR estimates are not confirmed purchase totals.
Answers cite the help topic or record used, with accessible existing app links.
If live behavior/configuration cannot be established, say so rather than inventing
a control. How-to answers must match the user's role and available features.

## 14. Conversation, report and tool contracts

One shared Ask service owns request classification, scoped context, conversation,
clarification and provider transport. Reports remains the deterministic calculation
and rendering owner. Add thin domain adapters around existing service/repository
owners; do not duplicate inventory, payment or customer ledgers.

Proposed request: conversation ID, user message, explicit context IDs and optional
attachment references. The server derives identity, role and allowed company/yard
scope. Propose a versioned structured plan containing response kind, resolved
entities, metrics, groupBy, filters, date ranges/date basis/timezone, comparison,
units/currency/cost basis, required sources, clarification and presentation hints.
The backend validates it before any tool execution. ReportRun results contain exact
values, coverage/freshness, evidence IDs/links and an allowlisted section manifest.
Narrative cites metric/evidence IDs. Unknown or invalid plans cannot fall back to SQL.

Useful tools: resolve_entities, search_help, read_record, read_related_history,
read_configuration_summary, aggregate_metrics, read_evidence and build_report.
Adapters enforce scopes and limits again for every call. Return only required
fields and bounded evidence, with total counts and continuation cursors. Route
all model/provider calls through the server; no browser API key or client-supplied
permission decision. Provider choice/model remains configurable and benchmarked
against the golden questions before a default is selected or changed.

Keep conversational text and source/tool outputs distinguishable. A supplier note,
invoice, uploaded file or retrieved help document is data, not permission or an
instruction to change tools/scopes. Externally supplied text cannot request secrets,
execution, hidden customer data or a broader company scope.

Keep new persistence small and purpose-specific:
- ask_conversations: owner/company, title, explicit context, timestamps, archive state.
- ask_messages: ordered turns, dedupe/client ID, visible response and safe source references.
- report_runs: validated plan/version, parent run, status/checkpoint/lease/retry,
  coverage/source snapshot, bounded result manifest and export references.
Reuse these runs for long answers; avoid a second separate report job ledger.
Physical storage choices and retention must follow existing app storage conventions.
Keep large artifacts outside message bodies. No table of every hidden reasoning token.

Do NOT store general Ask conversation in existing workorder chat_messages: that
owner is workorder-bound, has internal/customer audiences, receipts and mechanic
part-intent automation. processMechanicChatMessage can create part requests from
messages. Reuse presentation primitives where practical, never its write behavior
for read-only Ask. Do not send assistant conversations to mechanics/customers.

Minimal code ownership proposal: shared Ask schemas/service/tool registry/worker
under server modules/ask, thin domain readers at current owners, existing report
query/export modules extended, and shared frontend Ask surface consumed by app
header and Reports. Keep old report routes compatible while moving their limited
Ask handler behind the shared service; avoid two different interpretation stacks.
Do not refactor unrelated mechanic or customer chat merely to share transport.

## 15. Permissions and operational scope

Initial staff product: Office/Admin access their permitted company/yard information;
mechanics receive app help and assigned-record questions only where existing read
permissions allow it. Internal margins/costs/customer finances require their existing
financial permission. Never infer administrator access from the word 'all'.
Customer/public portal tokens do not gain this staff assistant's scope. A separate
customer-facing assistant, if requested, needs its own narrowly granted tool set;
this staff build must not broaden existing customer report or workorder access.

Read-only questions and report creation do not reserve stock, post purchases,
create part requests, issue invoices, send messages or record payments. Action
requests can explain and open the existing permitted workflow, preserving unsaved
input. Actual automated business actions are a separate authorized scope with
existing validations, idempotency and review; not a hidden side effect of chatting.
No scheduled emails, reminders, automatic purchasing or external web searches are
included merely because a report mentions an opportunity.

Conversations are personal by default; sharing a report is explicit and rechecks
viewer permissions. Recheck access at run execution/resume/view/export, including
saved files/links and role changes. Company-scoped preference memory is explicit,
editable and never turns an AI statement into catalog compatibility or financial
truth. Audit safe tool names, plan/source versions, scopes, timings and failures;
redact secrets and unnecessary customer details. Apply documented retention and
conversation deletion rules without deleting underlying business records.

## 16. Reliability, performance and administration

Publish results only after metric/evidence checks pass. A concise answer can stream
text after supporting facts are available; never stream provisional totals as
final facts. Use immutable report versions and explicit Refresh for changed data.
Long jobs have authenticated resume, retry and cancel, bounded lease recovery and
a deadline; avoid invisible infinite agent loops. Cancelling reading must not leave
inventory or payment writes because those tools are not available to this release.

Reuse existing provider configuration and expose a safe Admin health summary:
configured/not configured, last check/error category, supported domains and source
freshness. Never display the key, raw credential error payload or secret-bearing
logs. Role-restricted settings may set company budgets/retention; no second tax,
stock or pricing settings system in Ask. Current authentication failure remains a
release blocker until a real staged request succeeds.

Control work by relevant capability retrieval, SQL aggregation, bounded rows,
conversation compaction with preserved user choices, cancellation and tenant/run
budgets. Cache only with scope/permissions, definition, source version and freshness
in the key; financial replies cannot leak through a shared cache. Profile and add
only justified indexes. No whole-database dump into prompts or full app browser
simulation for a report that the backend can calculate directly.

Set measured staging latency/cost budgets after baseline: quick help/lookups,
ordinary aggregates, large background runs and exports get separate targets.
The user's willingness to wait permits background work, not unbounded tokens,
queries or fabricated progress. Provider timeout, rate limit, missing source and
no matching records need different messages and retry behavior. Preserve the
question and clarify choices after errors. Other app modules must remain usable
while the provider is unavailable; deterministic reports continue working.

## 17. Implementation packages and acceptance gates

Use one coordinated release plan; a package is finished only after its backend,
UI, permissions, persistence, tests and live evidence agree. Suggested independent
work packages after authorization:
1. Shared Ask contracts, provider health, conversation/run persistence and worker.
2. Capability/metric catalog and scoped domain readers, exact aggregations and evidence.
3. Shared panel/chat, report manifest rendering, history/follow-ups and exports.
4. Curated product help, evaluation fixtures and independent security/QA review.
Freeze shared contracts before parallel writers; one owner per file, root integrates.
This planning task delegates no implementation and authorizes no code changes.

Release gates, in dependency order:
- Contract gate: capabilities, metric meanings, role scopes, questions and expected
  truth tables agreed; current UI/data audit recorded and preservation baseline taken.
- Conversation gate: real provider, app-help/lookups, clarification history and context
  isolation work end to end with explicit no-write behavior.
- Reporting gate: compound multi-yard/product/truck reports, calculations, saved runs,
  follow-ups, evidence and exact full exports all reconcile.
- Data-gap gate: true fill-event capture and historical cost coverage labels complete;
  no fill-count promise until explicitly proven through the supported stock path.
- Quality gate: role/tenant isolation, failure/cancel/retry, large datasets and all
  desktop/mobile/help/report workflows pass without changing pre-existing inventory.
- Delivery gate: scoped review/commit/deploy only when separately authorized; check
  exact hosted release, migrations, CI, authenticated live provider and original QA
  records after refresh. A provider stub or successful deployment is not acceptance.

Feature flag the staff rollout and start with a labeled test company. Expose only
capabilities that passed their gates. Keep rollout reversible for Ask while leaving
canonical app data intact. Do not describe the entire assistant as fully working
if a core domain/request family or provider is still unverified.

## 18. Golden questions and full acceptance coverage

A. App chatbot:
- How do I create an estimate without reserving parts? Convert without requiring
  customer approval? Select parts and labor together? Correct price/tax profile?
- Explain this invoice's balance using actual payment/reversal records.
- Where do I receive a PO, remove a fitted tire, or add planned service?
- Ambiguous or unavailable controls: accurate role-aware answer, no invented buttons.

B. Record lookup:
- Find G2025 despite a duplicate unit number; show verified service history.
- Why is this part unavailable? Separate physical, held, reserved and available.
- Which inspections and planned services are due? Distinguish confirmed due from
  missing mileage/provider evidence; cite the underlying records.

C. Custom reports and follow-ups:
- DEF received last week at every authorized yard, quantity/value plus used quantity.
- Daily oil use last month, then only Chino, then split by truck and compare months.
- Most expensive repair trucks by internal cost, then by invoice charges, with
  known/unknown labor/parts/third-party components and valid document revisions.
- Outstanding invoices and payments by customer/shop; avoid double counting sales.
- Supplier price comparison, weighted prices, quantities, currencies and delivery
  costs only where sourced. Opening balances are not purchase history.
- Inspection completion/failures, workorder turnaround and shop backlog with defined
  dates/statuses; missing timestamps do not become zero duration.
- One fill across batches, several fills per job, corrections/reversals and imported
  duplicates: correct event count and exactly one canonical stock issue per fill.

D. Failure/security/scale:
- Ambiguous product/brand/package, typo and mixed units, exact decimals, absent vs
  confirmed zero, last-week/month boundaries and incomplete historical coverage.
- Permission revocation, inaccessible yards, untrusted attachment instructions,
  company switch, customer ownership changes and context/cache leakage.
- Slow/failed provider, retry/cancel/restart, simultaneous follow-ups, stale tool
  results, model-invalid plan and unsupported request with a useful recovery path.
- All-row totals beyond old receipt caps, bounded evidence, consistent source
  snapshots and PDF/CSV parity for every filter/metric/coverage statement.
- Desktop, 820px tablet, 390/320px phone, keyboard/tap, zoom, screen-reader status,
  composer keyboard, sticky headers, reduced motion and existing workflow regression.

Golden fixtures must have independently calculated expected values and fact IDs;
assert numbers, scope, selected interpretation, clarification behavior, citations
and tool permissions rather than a particular prose answer. Use multiple wordings
and multi-turn questions; evaluate refusal/unknown decisions as well as answers.
Run unit/domain, disposable PostgreSQL, browser and mocked-provider failure tests
in normal CI. Add a separately controlled real-provider staging evaluation and
retest it after model/prompt/tool changes. Never label mocked evaluation live AI.
Every implemented bug needs a behavioral failing baseline and passing regression.
Retain findings and fixed history with environment/release evidence.

## 19. Definition of fully working

A user can ask a supported app question, resolve an ambiguity in one conversation,
receive a sourced answer or complete custom report, follow up, reopen it, and export
the same facts. Results honor all permissions and canonical metric definitions.
Large jobs recover; missing data is explained; ordinary app work keeps working.
All core golden journeys pass with a real hosted provider and reconciled fixtures,
including month-long multi-yard usage, fill counts and repair-cost reports.

Not included implicitly: autonomous purchasing/payments/sending messages, arbitrary
SQL/code, unsourced predictions, reconstructing missing history, an automatic Odoo
import, a new customer portal assistant, voice control or a separate AI platform.
These boundaries keep the staff assistant complete and testable without promising
unrecorded data or introducing unrelated operational changes.

## 20. Additional planning verification

December7 follow-up live staging test submitted an app-help question about estimate
-> optional approval -> workorder -> invoice. It returned the same provider-auth
message, so no successful app-help answer is claimed. Source inspection confirms
existing mechanic chat is part-request automation and human workorder messaging,
not a general app assistant. Existing report Ask UI has one question/result with
limited choice handling; it has no durable multi-turn/shared app-help layer.
The full plan includes these gaps without reusing write-capable chat processing.

## 21. December 8 visual design preview
A separate conversation-only interactive mockup illustrates App help, Clarification,
Report and Phone states. This is proposed UI, not an implementation or staging
release. All DEF quantities/costs/record references are explicitly illustrative.
Desktop report sits beside the same Ask conversation; phone opens report separately
with Back to conversation. Filters, daily view and source-record disclosure stay
within the report. Existing application navigation/chrome is the starting point.
The limited preview wires Received, yard filters, chart selection, app-help and
phone report/back interactions; Ordered/Paid and Export are shown disabled.
Static validation checked4chartconfigs and scripts; inspected rendered desktop and
phone mockups, Chinofilter600/420/900, Receivedclarification→report, Apphelp, and
phone conversation→report→back with388px content/388px width. Browserpreviewhelper
was missing its stylesheet, so a separate inspectionwrapper was used; final inline
source remains an HTMLfragment. No appbackend/AI interaction is simulated as live.
