# Completed workorders, payments and planned service

Status: Original plan, then approved local implementation. December 6, 2026, America/Los_Angeles.
Local verification and boundaries: see WORKORDER_SERVICE_PANE_UX.md, FINDINGS.txt and PRODUCT_WORKFLOW_JOURNAL.md.
The following audit describes the read-only baseline before build authorization.
User requested live checks before planning. No product implementation, payments,
inventory changes, commit, push or deployment in this task. Live checks used staging source8d83be2; the isolated maintenance rehearsal used
the local source snapshot during the audit. Concurrent inventory layout/test
changes detected afterward are preserved, not included in this audit verdict.

## Decision and build order

Continue with a small foundation release, rather than starting a large accounting
or automation project. Complete the current workorder/invoice presentation and
repair the existing reminder-panel connection first. Then deliver basic customer
payment records and workorder-created future plans as separate complete slices.
Enable automatic arrivals only after ordinary reminders and real GPS evidence
are proven. This is sequencing, not permission to start implementation.

1. Completed job and invoice clarity, static rows, existing reminder wiring.
2. Manual customer payment history against issued invoices.
3. Future service creation from a workorder and review on the next job.
4. Opt-in arrival alerts using existing vehicle GPS and shop coordinates.

Each slice must include persistence, permissions, error handling, audit evidence,
regressions and full downstream checks before release. Avoid bundling speculative
UI changes or new external integrations with the foundation fix.

## Evidence, not assumptions

### Live staging checks

Closed QA WO-000001 (6e426ecd-0e37-416d-90cb-6f5cc63a8df0) and WO-000002
(2906991c-4c98-4947-8c24-36dff2ccb120), Office role:

- Both have an issued invoice for731.13, but the job footer says Estimated parts
  & labor, and all quoted line rates say Estimate price.
- Labor/tire quantities and repair fields are actually disabled. They still look
  like editable inputs, including an empty tire repair placeholder. This is a
  display defect; no unauthorized edit was demonstrated. All closed detail API
  allowedActions are false.
- Documents initially chooses Estimate even with an issued invoice. Selecting
  Invoice works. The main footer already uses the invoice financial projection
  when it exists; reuse that owner rather than inventing another total.
- Planned service expands the recipe of the preset applied to THIS job. It has
  no future date/mileage/arrival policy and is not a reminder system.
- Invoice read/print/export exists; payer, payment method, received amount and
  customer balance history do not. Supplier-bill payments are a different ledger.
- Desktop, actual768CSS tablet and389CSS phone checked. Tools becomes the existing
  full-screen compact workspace. No source fields or inventory were edited.

### Existing reminder capability

- `InspectionMaintenancePanel` is intended for inspections, units AND workorders.
  WorkorderDetailPage passes `activeWorkorder.id`, but hosted detail contains only
  `activeWorkorder.workorder.id`. The correct maintenance API returns200; the
  undefined UI record ID produces an empty endpoint and the panel renders null.
- Existing inspection deferrals store date, next visit, mileage, early warning,
  reason, source finding and stable obligation identity. Due evaluation, re-defer,
  repair linking, cancellation/reopening and resolution verification already exist.
- Fresh isolated test:13 database checks pass, plus the real mechanic/Office
  browser flow at1440/768/390: save/reload, deferral fields, next visit, mileage
  conflicts, planning a repair, stale-request handling and permission negatives.
  It tests inspection UI, not the broken full workorder-page connection.
- Command: `DATABASE_URL=postgresql://karanpreetsingh@127.0.0.1:5433/postgres node scripts/qa/run-inspection-maintenance-integration.js --browser-script scripts/qa/inspection-maintenance.browser.js`.
  Log `/tmp/workorder-maintenance-plan-audit.log`; browser artifacts
  `inspection-maintenance-browser-b36EnG`. Disposable app4199; user4173 untouched.

### Arrival capability limits

Samsara mapping already saves GPS/odometer; shop records already support lat/lng.
No arrival/visit/reminder delivery pipeline was found. Existing automatic sync
code defaults to30minutes; actual observed cadence must be measured before any
promise of immediate arrival alerts. QA vehicles are manual and cannot prove live
GPS/geofencing. Current next-visit logic uses a later real inspection/workorder
start, not a shop assignment or GPS crossing. No provider settings were changed.

Findings F020-F025 in FINDINGS.txt retain the observations, owners and next steps.

## 1. Completed workorders should look complete

### One page, two independent states

Keep repair status separate from invoice/payment status:

| Job/document state | What the operator sees |
| --- | --- |
| Draft estimate | Estimated total; normal editing |
| Active job | Current job total; existing permitted editing |
| Mechanic done, Office review pending | Awaiting review; current policy still applies |
| Closed, invoice not issued | Work complete · Invoice not issued; current job total is not labeled final invoice |
| Closed, valid invoice issued | Work complete · invoice reference; Invoice total from the issued snapshot |
| Invoice voided/superseded | Explicit document state; no stale total presented as the current invoice |
| Cancelled job | Cancelled; no implied billing, payment, stock return or invoice void |

Completion never implies paid. A paid invoice never implicitly completes repairs.
Informational/internal jobs must remain explicit: no invented customer charge or
zero-dollar cash receipt solely because a workorder was closed.

### Static finished rows

Reuse the SAME unified parts/labor table. For rows the current role/state cannot
edit, render text values rather than disabled controls. Example:

`Preventive maintenance labor | 2 hr | Service completed | $110 / hr`
`DEMO-TIRE · Serial DEMO-TIRE-002 | 1 ea | — | $320 / ea`

Show the actual saved descriptions and quantities; do not manufacture a repair
narrative. Blank values show an em dash or omit the empty detail, never a prompt.
Remove inactive selector arrows, trash/scan/add controls and empty action menus.
Keep allowed serial history and internal batch/cost details accessible. Legitimate
removal of an installed tire remains a separate canonical inventory transaction,
not an edit to the finished job or its original invoice.

Do not route the one-page layout back into the older separate Labor/Parts layout.
Use its existing table and reusable readonly labor rendering; add static cells
for serialized quantity/repair fields. Active jobs retain one Add part action for
physical parts AND additional labor rows. Do not introduce Add labor.

### Financial wording and document selection

- Pass financial lifecycle context to the shared footer/rate presentation.
- Existing issued invoice projection remains the source of billed total/tax.
- Select issued Invoice first when present; keep the original Estimate available
  as history. Do not erase estimates, modify pricing.basis or regenerate snapshots.
- Use neutral Unit price or invoice-backed Billed rate. If only quote evidence
  exists, identify it as quoted; never call an unmatched estimated rate final.
- Default closed records to the finished summary; keep existing Tools/Documents
  destination, Print, Download PDF and optional customer approval behavior.

## 2. Invoice and payment history, with minimal user input

### Placement

Use existing Tools > Documents, with Invoice selected. Add one compact billing
summary above the preview: invoice total, payment status, received, balance and
Record payment. Expand a payment to inspect payer/method/date/reference/recorder.
The main job footer links to this existing destination. On phone use the existing
full-screen Tools view and standard bottom/dialog form, not a new accounting page.

### Record payment form

Default the payer to the invoice customer, currency to invoice currency, amount
to the confirmed remaining balance and date to today. Inputs:

1. Amount.
2. Method: Cash, Card, Bank transfer, Check, Other.
3. Date, prefilled.
4. Optional reference; another payer only when different from the customer.

Record the staff actor/time automatically. Record payment is bookkeeping, not a
card charge, transfer or bank-settlement confirmation. No external payment
provider is required to deliver this slice. No full card/bank credentials stored.

### Canonical data and money rules

Use a small append-only customer receipt/allocation ledger linked to the existing
company/customer/invoice identity. Reuse canonical currency/decimal calculation,
transaction, audit, version and idempotency patterns. Do NOT use supplier Bills
or inventory receipt totals as customer money received. Invoice revisions retain
one invoice identity; a revised document must not duplicate receipts.

- Support multiple partial payments, payer/method changes across payments,
  recorded refunds and correction/reversal with actor/reason. Never silently edit
  or delete posted evidence; preserve the original receipt and allocation trail.
- Validate same company/customer/currency and lock invoice balance during posting.
  Duplicate-click/retry must post once. Money uses exact decimal/minor units.
- A real overpayment must remain its exact amount: show Credit owed, not negative
  Balance due or a silently reduced receipt. Any later refund/reallocation must
  refer to the original receipt and remain transactional and auditable.
- Block or explicitly resolve void/reissue of an invoice with allocated money;
  funds cannot disappear when a document is voided. A correction is not falsely
  labeled a real cash refund. Cross-customer/currency reallocation is rejected.
- New tracked invoices can show Unpaid/Part paid/Paid/Credit owed from confirmed
  ledger state. Existing/imported invoices start Payment not recorded/history
  unavailable until opening state is explicitly reconciled. No mass Unpaid or
  Overdue migration and no guessed zero balances.
- Store receipts/allocations with revision-at-recording evidence while calculating
  the current balance against the effective issued invoice. Superseded/voided
  snapshots remain history, never additive duplicate charges.
- Do not require customer approval to record a legitimate invoice payment, nor
  make approval optional by weakening existing invoice authorization checks.
- Office/Admin need explicit company-scoped receipt authority. Reversal/refund
  authority follows the existing money-control pattern, with the actual role
  checked server-side. Mechanics do not edit payment records.

Original invoice PDFs remain immutable. Provide recorded-payment receipt/statement
output beside the original invoice; show the live balance separately. Do not
rewrite tax/total/Amount due inside old issued PDF evidence after receiving money.
Reuse the existing print/export infrastructure and public-scope rules. Customer
portal shows only authorized invoice/payment summaries, not staff/private bank
references or other customers' money. Repair-derived grants remain parent-scoped.

## 3. Real future planned service

### Separate current recipe from future work

Rename the current recipe disclosure to Service preset used (or Service performed
on completed work). Keep the existing preset selector under Parts for the current
job. Future work appears in one Upcoming work section, using the existing
maintenance panel rather than another top-level page.

Add Plan service in that section. Open a short standard bottom/dialog form:

- Work to do: plain text, or optionally choose an existing service preset.
- Default trigger: Next shop visit.
- Optional By date / At mileage / After additional miles.
- Reason optional for a new routine plan; required when deferring a known issue.

Truck/customer come from the current saved asset and authorized job context, not
retyped. Relative miles require a confirmed dated baseline; reuse existing asset
mileage observations/manual reconciliation, which already accepts workorderId.
Do not fabricate a reading or attach today's reading as an old visit's mileage.
Trailers support next visit/date unless a valid supported meter source exists.

### Storage and reuse

Inspection deferrals require a real source inspection/finding. Do not fabricate
an inspection to create a workorder plan, or overload servicePresetApplication.
Add one minimal vehicle-service-plan owner for non-inspection origins:
company, canonical asset ID, customer scope where applicable, originating job,
text, optional preset/version reference, due policy, state, linked repair, version
and creator/audit timestamps. Preserve history through existing audit/event
patterns; do not maintain duplicate balances or duplicate reminder engines.

Project existing inspection obligations and workorder-origin plans into the same
maintenance UI. Authorize each origin separately: workorder plans need workorder
rights; inspection-origin notes still require their inspection/location rights.
An installation without the Inspections module must still support workorder
plans. Cross-shop visibility follows company/location authority, never GPS alone. Reuse date/mileage/next-visit evaluator, labels, deferral fields,
optimistic commands and cancellation/resolution behavior. Keep origin, priority
and exact source links. Existing inspection evidence remains authoritative.

### How it works next time

1. Staff saves future work on the current or completed job. It changes no issued
   invoice, current job quantities, price, stock availability or reservation. A
   closed job can create this separate future record without becoming editable.
2. Selecting that exact vehicle for a new draft/workorder retrieves open plans
   immediately. Show Due now / This visit / Upcoming and source, not a blocking
   form. Existing parts/labor controls remain the same.
3. Staff chooses Link to this job, Keep for later or Resolve with reason.
   Linking associates the existing plan once with this job for review and completion.
   It does not add chargeable rows. Staff add the intended work through current
   Add part/preset controls, preserving existing preset replacement behavior. Do not invent quantities, brands or compatible
   parts. The actual estimate uses current selected rates and saved tax settings.
4. Existing engine considers a later real start a next visit. Merely saving a
   future draft, quote or new plan is not a physical arrival or completed service.
5. Estimate still reserves nothing. Actual workorder creation/activation applies
   current reservation rules; completion records actual usage as before.
6. Linking shows Repair planned, not Completed. Confirm the intended service was
   performed before resolving; closing an unrelated job must not clear plans.
   Cancellation/reopening must preserve/reopen outstanding work without duplicates.

A canonical asset ID is the link; unit number is display only. Company/customer
boundaries survive renames and ownership changes. Ownership transfers require
review rather than automatically exposing old customer plans in a new portal.

### Important preset limitation

Current preset application stores one application and replaces its owned rows
when selecting another preset. Do not wire Include all to repeated application
calls, which could erase the first service. Keep that explicit review behavior;
link multiple reminders safely but apply recipes one at a time with current
replacement/duplicate/capacity review. No silent deletion, repeated labor or
unsupported promise of multiple automatically merged recipes. Any later bulk
recipe composition needs its own explicit scope and regressions.

## 4. Arrival reminders after the basic path is proven

### Minimal setup and behavior

Reuse current Samsara asset/provider identity, GPS observations and existing
shop lat/lng. In location Settings add opt-in Service arrival alerts, confirmed
shop center/boundary and radius; expose advanced dwell/quiet-time rules only if
needed. Do not add new integrations or ask every workorder for GPS configuration.
Missing coordinates, provider permissions or stale data block activation clearly.

Persist a real visit/presence identity and alert delivery/dedup state. A confirmed
fresh arrival at an authorized shop looks up that asset's open due plans, then
adds a compact item to the existing Office attention/workorder/unit surface:

`DEMO-102 is at this shop · 2 services to review · Review work`

It is a reminder. It does not automatically open a workorder, add billable lines,
approve work, issue an invoice or reserve inventory. Staff includes work using
the same path as an ordinary unit selection. Alert scope follows the relevant
company/shop/customer roles; it is not a cross-company fleet broadcast.

### Arrival proof and failure handling

- Never treat assigned asset.location_id as physical arrival or use GPS lastSeen
  from unrelated vehicle metadata as the observation time.
- Reject stale/out-of-order/duplicate/invalid coordinates. A cached observation
  polled twice is not two confirmations. Require appropriate new inside-boundary
  observations/dwell; initial bootstrap inside is Presence detected, not a
  fabricated new entry. Avoid alerts from driving past a shop or parking next door.
- Deduplicate per real visit/plan/shop. Refreshes, retries, restarts, GPS boundary
  jitter and a worker retry must not create repeated alerts/jobs/stock changes.
- Distinguish arrival from exit/re-entry; choose one authorized shop deterministically
  if configured areas overlap. An acknowledged reminder stays acknowledged for
  that visit; an unresolved plan remains available on future visits.
- Provider outage/unknown position is unknown, not Outside, Arrived or Completed.
  Manual/untracked vehicles retain the unit-selection/real-work-start reminder.
- Measure actual GPS cadence and choose a supported latency/freshness contract
  before rollout. Current default periodic sync is not sufficient evidence for
  immediate alerts. Enable for one verified tracked test unit/shop first; log
  observation, decision and delivery timestamps, then expand only after replay,
  outage, boundary and permission tests pass. Real GPS testing remains unverified
  in this planning task; synthetic positions cannot establish hosted delivery.

## Output: what the finished page looks like

Desktop keeps the current workorder, unified rows and Tools/Documents pane:

    WO-000002       Complete                         DEMO-102
    Service performed: Wet service and tire replacement

    Parts and labor
    Labor — 2 hr — [saved work description] — $110 / hr
    Tire  — 1 ea — Serial DEMO-TIRE-002      — $320 / ea
    ...other saved rows, as text...

    Invoice total                              $731.13
    Invoice DEMO-INV-000002                    View invoice
    Payment status                           Not recorded

    Upcoming work                              Plan service
    Inspect brake hoses                        Next shop visit
    Full wet service                           At 120,000 mi

These upcoming examples illustrate the design; they are not inserted records.
For old invoices, Not recorded must not be replaced by a fabricated Paid0. If
staff confirms a300 payment against731.13, the summary becomes received300,
balance431.13 with payer/method/date. The job remains Complete in both cases.

On phone show the same readable values in compact rows/cards, no disabled form
boxes. Invoice/payment opens the existing compact Tools view. Planning/payment
entry uses one short standard form. The issued estimate/invoice remains a scaled
full document with existing PDF download/print; no new secondary side pages.

## Owners and minimal change boundaries

- Completed labels: workorder-pricing-footer-model.js/WorkorderPricingFooter.jsx;
  WorkorderEstimatePriceCell.jsx; financial context in WorkorderDetailPage.jsx.
  Invoice-backed total already exists in useWorkorderCustomerDocuments.js.
- Static rows: existing UsedPartsEditor.jsx, WorkorderPartsEntryTable and readonly
  labor rendering; preserve one-page layout and active entry paths.
- Invoice default/billing: useWorkorderCustomerDocuments.js and existing
  WorkorderCustomerDocumentsPanel.jsx; canonical customer-documents repository
  and invoice identities; new focused customer-payment owner, not supplier Bills.
- Reminders: correct WorkorderDetailPage nested ID; reuse InspectionMaintenancePanel,
  shared/inspection-maintenance.js, inspection-maintenance.repo.js,
  asset-mileage.repo.js and existing workorder follow-up hooks. Add the small
  non-inspection plan owner/projection rather than rewriting inspection history.
- Arrival: existing Samsara sync/mapping and location coordinates; small confirmed
  visit/alert owner after ordinary plan workflow passes. No second stock ledger,
  new unit directory, copied tax rules, AI financial inference or full ERP rebuild.

## Required regression and release gates

Before each implementation fix, demonstrate its behavioral test RED on existing
behavior, then GREEN. Include it in normal unit/integration/browser CI.

- Seed closed and odoo_entered jobs with/without invoices, pending review, active,
  cancelled, void/revised documents. Check labels against actual evidence; quote
  snapshots and inventory do not change. Do not equate repair completion to paid.
- Render actual full workorder pages: no closed editable controls/entry prompts,
  correct static labor/serialized/aggregate rows, long descriptions and multiple
  labor entries; active Add part still handles both kinds. Test read-only keyboard
  behavior, backend denial, role prices and 320/390/768/1440 without page overflow.
- Full workorder reminder panel must render a real carried-over issue, not merely
  pass its standalone inspection component tests. Test no-asset, empty, 403/404,
  loading/error/retry, manual unit, refresh and concurrent stale state.
- Receipts: partial300 then431.13, duplicate requests, concurrent payments,
  currency mismatch, payer/reference, overpayment, correction, refund and limits,
  revision/void/reallocation, historical unknown opening state, unauthorized role,
  cross-company/customer and public-link scope. Original invoice and stock hashes
  stay unchanged. Receipt/statement output and portal balance reconcile exactly.
- Plans: text-only and preset plans, no stock on scheduling/estimate, safe repeated
  inclusion, replacement/duplicate/capacity review, later dates/miles/visits,
  stale/conflicting/manual readings, completed/unrelated/cancelled repairs,
  vehicle rename/ownership transfer and repeated deferral/audit preservation.
- Arrival: distinct new GPS observations, parked bootstrap, pass-by, jitter,
  exit/re-entry, stale/outage/out-of-order, overlap, offline retry and permission
  scope. Prove observed real-unit latency before enabling customer-facing claims.
- Retest estimate -> workorder -> invoice with and without approval; both PDF
  paths, desktop/mobile, financial/usage reports and inventory preservation.
  Reuse QA records/disposable DBs; no real customer charges or stock reset.
- No commit/push/deploy until separately requested. At release, prove actual
  deployed commit/readiness/served artifact, then hosted workflows and preservation.

## Completion and unresolved dependencies

This plan and evidence record are complete; implementation is not authorized or
started. Real GPS arrival delivery remains untested because no verified tracked
QA unit/arrival channel is established. Basic reminders work without GPS, so that
dependency must not hold up completed-workorder and manual planned-service fixes.
