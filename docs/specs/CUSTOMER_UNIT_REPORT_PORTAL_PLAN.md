# Customer units and shared truck report — checked plan

Date: November 30, 2026, America/Los_Angeles. Mode: PLAN. No product implementation, import, commit, push or deployment authorized/performed. Existing inventory and concurrent changes preserved.

## What was checked

Fresh source inspection plus a live, isolated local QA app using the existing built frontend and real disposable PostgreSQL. No customer messages/emails were sent through the live browser. Normal automated integration tests exercised synthetic QA messages with test-only recipients. These results are local QA proof, not a claim of a fresh hosted customer-portal walkthrough.

| Existing capability | Evidence / limitation |
|---|---|
| Customer directory and contacts | Current create flow resolves a typed customer to a saved directory account. A newly created QA job persisted `customerAccountId` |
| Manually saved trucks/trailers | Existing `/api/vehicles/manual` service and asset repository create canonical manual assets; unit number/type are required, VIN/plate optional; scope/duplicate tests passed |
| Existing unit selection and service history | On a QA workorder linked to saved asset QA-MAINT-1, Details → Service history showed one prior completed inspection record and its date. Existing internal history read model is reusable |
| New free-text customer truck | Created a QA job through the real UI with a new unit, customer, Truck type, plate, model, VIN and mileage. All entered details shown after reload, and customer account saved; the workorder's `asset_id` was null, there were zero matching saved asset records, and Service history displayed **Unit not matched** |
| Customer repair portal | Live Repair, document and Chat destinations worked. Repair showed job status and a $100 estimate with “No approval required.” Estimate view showed issued document, Print and Download PDF controls. No PDF download was attempted in this check |
| Current portal history | Repository/UI show document revisions for the granted workorder. This is not the unit's service timeline across jobs. Portal has no truck-report screen or endpoint today |
| Existing grant protection | Per-workorder capability, expiry/revocation, current revision response rules and separated customer chat; real disposable integration suite passed |

Commands: `npm run test:customer-repair:db` passed 17/17; focused manual vehicle/vehicle routes/unit history/customer directory tests passed 40/40. No tests were changed. Logs: `/tmp/customer-unit-plan-portal-db.log`, `/tmp/customer-unit-plan-focused.log`. QA runtime and database were removed afterward. An initial private probe failed its disposable-URL scheme guard; the probe normalized the local `postgresql+asyncpg` URL before retrying. No application guard was weakened.

Current screenshots: `/tmp/customer-unit-existing-portal.jpg`, `/tmp/customer-unit-unmatched-intake.jpg`. Source observations and private temporary fixture runner are in the external `customer-unit-portal-plan-20261130` task directory. No business records were edited to get these results.

## Corrected product understanding

The user's intended flow is to keep customer trucks and service history so the shop recognizes returning customers and customers can answer routine questions themselves. Outside-customer trucks are valid saved service units; they do not require Samsara or membership in the shop's own fleet.

We should retain the existing customer/job/unit/portal features. The missing pieces are reliable canonical unit linking from customer intake and a carefully scoped customer-facing unit report. A free-text truck label saved on a job is not yet a reusable unit identity.

The earlier optional-vehicle import plan remains relevant to old Odoo jobs that genuinely lack truck identity. It does not mean we should stop saving customer trucks when details are available. The 1,655 old unlinked orders still need classification from source customer/vehicle data; none are presumed errors or safe customer portal history based on a unit number alone.

## Minimal intended experience

### Shop intake

Keep the existing Unit and Customer fields and Unit details panel. Search returning units using known identity, with customer context. Selecting an existing unit fills available details as today. Typing a genuinely new customer truck retains the same short form; when the job is created, resolve or save its canonical manual unit and bind the workorder atomically. Avoid a separate Save truck button or a full vehicle-registration form.

Use the existing customer directory and manual unit service. Unit number can repeat across different customers, so it cannot be a global merge key. VIN/plate matches require validation and customer context; no fuzzy or unit-number-only merge. Ambiguous matches get one focused choice in the existing selector; do not save duplicate assets silently. No requirement to enter every make/model/year field.

Draft autosave must not create a new asset repeatedly. Resolve the new unit once during the committed workorder creation/estimate activation operation; create failure must not leave an orphan asset. Keep issued estimate/document snapshots immutable when the eventual canonical unit ID is linked. Existing customer/vehicle references must be correctly company-scoped.

### Customer portal

Reuse the existing customer repair link and Repair / Document / Chat screens. On Repair, place a small **View truck report** link beneath the truck identity when sharing is explicitly enabled and identity is confirmed. Use an equivalent label for trailers. It opens one focused report screen with Back to repair; no new dashboard or second portal login for the first release.

Example planned layout (not an implemented screenshot):

```
Truck 204                         Updated Nov 30
VIN ending 123456 · customer-approved identity

Current repair       In progress
Last recorded service  Nov 28 · 123,456 miles

Service history
Nov 28   Fuel filters replaced     View invoice
Oct 12   Brake repair              View invoice

Recommendations
Recorded follow-up from the shop, if one exists

Download report
```

Use actual recorded odometer/date values and their timestamps. “Last recorded service” describes coverage, not a claim that no other shop serviced the truck. Show incomplete/stale imported history honestly. Do not invent maintenance schedules, tire mileage, diagnoses or a roadworthiness verdict. Recommendations appear only when the shop has recorded and released them for the customer.

Each service opens customer-approved work performed, parts/labor descriptions and already-authorized documents. Preserve the original invoice files once the Odoo import provides them. Link to the existing document screen/download flow; do not regenerate a substitute and call it an original. A report PDF uses the same public projection as the screen.

## Small implementation slices

1. **Reliable customer-unit link.** Compose current manual asset creation/lookup with canonical workorder creation under a transaction/idempotency boundary. Preserve the existing customer account ID. Add a durable, confirmed customer–unit relationship only where the existing job/customer facts cannot safely express access; reuse existing directory identities instead of creating a new CRM. Check customer role (bill-to versus owner/authorized operator), duplicate vehicle identity, company/location and past ownership. Do not infer report access from a matching name.
2. **Public unit projection and grant scope.** Reuse unit-history queries and existing portal authentication, but add a separate allowlisted public projection. Extend sharing with explicit unit/customer/history scope; existing job-only grants remain job-only by default. Add the narrow read endpoint and export authorization. Do not expose the staff history endpoint directly or authorize all units because someone holds one repair link.
3. **Focused portal report.** Add the link/report destination, grouped history and existing document navigation. Reuse typography, bottom navigation, loading/error/empty patterns, PDF infrastructure and grant handling. No second report engine or additional primary-flow controls.

Before committing to automatic asset creation, check transaction support in the existing manual repository: it currently uses the shared pool. The job and asset resolution need one coordinated transaction or a precisely tested recovery design. Do not simply call two independent create APIs and hope both succeed.

## What customers may see

Allow only company/location/customer/unit relationships covered by the grant and approved for the recipient. A shop-side customer association is not blanket proof of vehicle ownership. A customer's invoice from one job does not authorize another customer's repair on the same truck, all previous owners' invoices, all shops, or all trucks.

Default public fields: limited unit identity; current repair status using existing customer-friendly labels; approved service dates and completion descriptions; recorded service mileage; customer-visible part/labor descriptions; documents the recipient is already permitted to view; released follow-up recommendations.

Exclude internal notes/chat, technician-only photos, supplier bills, acquisition costs, margins, reservation/stock internals, provider credentials, another customer's records, exact live GPS and internal audit details. No new access to these is needed to meet the requested goal.

For phase one, share history only for confirmed customer/unit/job associations and authorized locations. Once that sharing scope is enabled, eligible completed jobs and issued documents update the report automatically; do not add a manual approval checkbox for every service-history entry. This sharing decision is separate from optional customer estimate approval. Older Odoo records without customer or unit evidence are withheld from the customer report until reviewed, although they may remain visible internally with honest coverage. Sold/transferred vehicles do not automatically disclose prior customers' invoices. The office can confirm appropriate sharing; billing contact, payer and vehicle owner are not interchangeable by assumption.

Use current expiry/revocation controls. The existing repair link expires after at most 90 days, so do not promise permanent account access. The report stays current while the grant is valid and can be renewed through the existing sharing workflow. A permanent multi-truck customer account is a separate later decision, not a required extra login or a reason to weaken expiry today.

## Freshness and actions

Current repair status, history and documents should refresh using existing portal patterns, with dates/coverage and a clear retry state. PDF exports are point-in-time reports with generated-at/coverage metadata. Pending work stays separate from completed service history.

Estimate approval remains optional and applies only to the relevant current document revision. Adding truck-report access never grants approval authority for unrelated jobs or historical invoices. Historical entries are read-only. Chat stays in its existing job conversation; the truck report does not merge internal or unrelated conversations.

## Verification before release

- UI: create a new outside-customer truck/job, reload, find the saved unit on a second job, and show the completed first service in internal history. Confirm selecting an existing unit creates no duplicate.
- Identity: repeated create/draft activation, concurrent submissions, invalid VIN/plate, same unit number across customers, duplicate/changed customer identity, older jobs without a saved unit, partial failures and later explicit linking. Do not rewrite original financial snapshots.
- Portal: job-only old links unchanged; explicit truck-report access works only for approved customer/unit/company/location scope. Show current status, correct completion dates/mileage, released recommendations and authorized invoice/PDF downloads.
- Negative access: different customer on same truck, different truck/customer/company/location, previous owner, expired/revoked link, unauthorized document/file and guessed asset IDs. Revocation must remove report and PDF access too.
- Privacy: sentinel internal notes/costs/chat/private photos never appear in API JSON, DOM, exported PDF or download URLs.
- History: native workorder + inspection + reviewed Odoo import, missing/stale dates, imported/native deduplication, pagination, later customer/vehicle correction and scope changes. Do not label an Odoo service-order line as confirmed installation without evidence.
- Current workflows: estimate → workorder → invoice with and without customer approval; unified part/labor entry; existing Repair/Document/Chat navigation. Desktop/mobile and expired-link states.
- Regression for each implemented fix must fail against the unfixed behavior and pass with the change, in the normal suite. Add a behavioral case for the observed free-text intake `asset_id=null` gap if auto-save/link is implemented.

## Boundaries and next action

This is a checked plan, not a new implementation. No customer report was shared with a real customer, no message/email sent, no inventory changed, no Odoo data imported, and no deployment or Git delivery performed. Existing dirty journal/import-plan changes remain preserved. Odoo access remains deferred as requested.

Implement the unit-link slice first, then the scoped public projection and the report screen/export, verifying each through the existing customer workflow. Do not rebuild the customer portal or replace the saved-unit/history system.
