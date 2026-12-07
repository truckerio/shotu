# Workorder Service pane — local build contract

December6,2026. User clarified: plan, then implement locally. No commit/push/deploy.
Companion full domain plan: COMPLETED_WORKORDERS_PAYMENTS_PLANNED_SERVICE_PLAN.md.
Design applies Apple-inspired clarity and restraint to the existing web app; no
new glass effects, dashboard tiles, separate accounting page or duplicate forms.

## Tested baseline and intent
Previous signed-in staging audit8d83: completed rows are disabled controls,
estimated labels persist, Documents chooses Estimate over issued Invoice,
maintenance pane receives undefined activeWorkorder.id. Existing due-policy engine
passed13DB plus1440/768/390browser. Current localhost4173 not listening at intake;
root will run an isolated QA-only loopback DB/app for fresh before/after evidence.
Concurrent original inventory stylesheet/test edits are excluded and preserved.

## Desktop
Keep the existing resizable two-column workspace. Left is current job/parts/labor;
right is contextual Tools. Default proportions use existing resize preference;
both columns must remain readable. No universal viewport CSS change.

    WO-000002 · Complete                 Tools
    Unit/customer/current work           Chat | Documents | Service | More
    Plain saved parts/labor rows          Plan service
    Invoice total $731.13                For DEMO-102 · Next visit
                                         [Work to do                 ]
                                         [Next visit | Date | Mileage]
                                         [Save plan]   Cancel
                                         Upcoming work
                                         Inspect hoses · Next visit

Service is the short navigation label; Plan service is the form heading/action.
Chat/Documents/Service stay discoverable. Secondary archive/activity tools can
use an existing-pattern More menu to avoid six cramped tabs. An actionable Review
must remain discoverable/indicated, not disappear behind unmarked overflow. Preserve
role policies and keyboard navigation. Don't create an extra side-pane page.

## Planning interaction
Default list of upcoming work, one Plan service action. Inline form in that pane,
not a dialog over the job. Default has two decisions: Work to do and Next visit.
Optional preset/date/mileage/extra conditions disclosed when needed. Reuse due
policy/mileage controls. Vehicle/customer inferred and shown once, not editable
copies. Reason required only for deferral or correction, not routine new plan.

Explicit Save plan; list updates after persistence with a small Saved status,
no duplicate toast/modal. Inline errors retain values; no optimistic success on
failed write. Switching Chat/Documents/Service preserves the current vehicle's
unsaved draft; changing job/vehicle requires safe discard/preservation scoped to
that exact company+asset. Escape closes only transient UI; do not lose unsaved work.
Future planning on a closed job creates a separate vehicle plan, never reopens or
changes finished parts/invoice. Applying a plan to an eligible active job links
its work scope once; adding chargeable parts/labor still uses canonical existing
Add part/preset entry with quote/availability review. No silent recipe replacement.
Unperformed plans cannot resolve just because an unrelated repair closes.

## Completed work and billing
Same unified rows; text rather than disabled selectors/quantity/textboxes. Empty
repair description is —, no prompt; hide inactive edit/scan/remove controls.
Invoice total from existing issued snapshot; otherwise explicitly Invoice not
issued. Neutral Unit price/quoted provenance, never invent final rates. Keep active
Add part for parts/labor unchanged. Customer approval remains optional by policy.
Documents chooses issued Invoice first. Compact payment summary is in Documents,
not a new Finance tab: historical Payment not recorded, exact receipt/balance
when confirmed. One Record payment form with amount/method/date and optionalpayer/
reference; staff actor/currency inferred. Partial/refund/correction/audit/currency/
revision/idempotency rules follow companion plan. Original invoicePDF immutable;
separate recorded receipt/statement output. No actual card/bank transfer.

## Compact screens and accessibility
Keep existing Tools modal/full-screen behavior when two columns no longer fit;
no squeezing both columns onto a phone. Service has Back to workorder; draft stays
scoped/preserved. Single-column form, full text labels, existing44px touch targets,
visible focus and logical keyboard order. Save reachable above keyboard with safe
scroll padding. No offscreen actions or nested small scrolling boxes. Existing
scaled document/PDF layout remains intact. Respect reduced motion and200%zoom.

## Arrival alerts
Location opt-in, reuse coordinates+GPS, persistent fresh-observation/visit/dedup
logic and due plans. Existing Service pane displays arrival/due context, not a
new large dashboard. No automatic WO/approval/inventory/charge. Manual units use
normal unit-selection reminders. Local simulated-feed tests prove logic only;
real Samsara delivery remains unverified until an authorized tracked test unit.

## Visual and behavioral acceptance
Reuse typography/spacing/colors/forms; quiet section separators, one primary
button per task, no repeated bordered cards. Test empty/list/form/saving/error/
saved/readonly/denied/stale/long-content states at320/390/768/1440, real keyboard,
resize, tab switch/refresh persistence and double-click safety. Full local both
approvalflows/preset/tax/invoice/payment/PDF and inventory-preservation checks;
independent frozen review/verifier before root integration to original checkout.

Local implementation clarification: “Link to this job” associates the future work with the selected job. It does not silently insert or replace parts/labor. The confirmation says to enter those through existing rows/preset controls. This protects existing work and current compatibility/pricing decisions.

## Output

Open a workorder and choose Service on the right. The current job stays on the
left. Choose Plan service, describe the next work and save. Next shop visit is
already selected; date, mileage and a preset are optional. The plan appears again
when staff select that saved vehicle for another job. Linking it tells staff which
job will handle it; they add actual parts and labor through the existing rows.

Finished jobs show plain saved rows and their invoice total. Documents opens the
Invoice and shows payments above the document. Record the amount, method and
date; payer/reference are optional. Partial payments update the confirmed balance
and have receipt PDFs. Old invoices say their earlier history is unconfirmed.
Voided/superseded invoices remain clearly marked historical copies.

Arrival alerts are off by default. Admin opens Locations → shop → Rules. Turning
alerts on reveals the boundary coordinates and radius, with timing under Advanced.
A fresh mapped GPS observation must satisfy the dwell rule. Office can review the
plan without creating a job or reserving stock automatically. Real provider
delivery has not been proven by the local synthetic observation tests.
