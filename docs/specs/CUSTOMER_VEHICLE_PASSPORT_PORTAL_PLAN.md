# Customer vehicles and vehicle history portal — build plan

Date: November 30, 2026 (America/Los_Angeles). Mode: PLAN. No product implementation, import, delivery or business-data changes authorized by this plan.

## Outcome

Give each customer or fleet a lasting **My vehicles** area. Customers can add vehicles, open a full vehicle page, and follow recorded repairs, inspections, mileage, parts and documents over time. The experience resembles a vehicle service passport: useful recorded history with sources and clear coverage, not a claim to know every event in a truck's life or to provide an official CARFAX report.

Use the current application as the source for shop work. Customer-added outside history supplements it. Knowing a VIN, paying one invoice, or receiving one repair link must never unlock another customer's or another shop's records.

## Fresh evidence before this plan

A new isolated localhost app with current built frontend and real disposable PostgreSQL was checked on this turn. Labeled QA fixtures contained a customer truck, that customer's trailer, and another customer's truck. Existing business inventory was not touched.

- Admin → Units → Trucks listed both QA-MAINT-1 and QA-OTHER-CUSTOMER. This is an authorized staff directory, not a customer-specific list.
- Opening QA-MAINT-1 showed the existing detail panel: identity, VIN/plate, make/model/year, Samsara tags, repair state, maintenance findings/actions and tracked installed parts. Those staff actions cannot simply be exposed to customers.
- Existing customer Repair → View truck report showed the one explicitly granted truck, completed service, recorded mileage, invoice controls and report download. Reload preserved the report destination.
- There was no My vehicles destination, account-wide customer vehicle list or Add vehicle control in that portal.
- Source confirms Units directory currently admits Admin/Office. Existing authentication uses Better Auth with password/passkey/reset support; public staff signup is disabled. There is no authenticated customer-account membership context today.
- Existing customer directory IDs are shop-company-scoped billing identities. `assets.customer_account_id` assists intake matching; it is not proof of ownership or a multi-user permissions model.

This turn did not retest invitation, customer vehicle creation, account transfers or new authenticated portal APIs: those do not exist yet. No new automated checks were necessary for product code because this is planning only. Prior implementation test counts remain dated evidence in the journal.

## Output — how customers use it

### Home: My vehicles

```
Acme Transport                            Account

My vehicles                         + Add vehicle
Search unit, VIN or plate

204   2022 Freightliner Cascadia
      Last recorded service · Nov 28
      No active shop repair                         ›

318   2020 Kenworth T680
      At the shop · In progress                     ›

Vehicles                 Repairs                 Account
```

Desktop uses a compact list with aligned columns. Mobile uses the same rows stacked naturally; no wide table to swipe. Show search by default; Trucks/Trailers/Archived filters appear only when useful. Pagination stays bounded. No empty charts, fleet scores or large dashboard widgets.

One primary Add vehicle action. Tapping a vehicle opens a full page with a working Back action, not a right-side drawer. Deep links preserve account, selected vehicle and navigation state across reload.

### Vehicle page

```
‹ My vehicles
204
2022 Freightliner Cascadia · VIN ending 123456

123,456 mi                     Last recorded service
Recorded Nov 28 · shop          Nov 28 · filter service

History                  Details                 Documents

Nov 28 · 123,456 mi
Fuel filters replaced
Shop record · Completed
Parts and labor details                         View invoice

Oct 12 · 119,300 mi
Brake service
Added by you · Outside receipt                   View receipt

Download report                         Share report
```

- **History** is the default: current repair shown separately, completed timeline newest first, expandable service details, real recorded follow-ups only. Date/type filters appear only when there is enough history to need them.
- **Details** holds VIN, type, unit label, plate, make/model/year, optional engine details when actually available, and dated mileage readings. Advanced fields stay collapsed.
- **Documents** contains authorized invoices, released inspection reports and the customer's uploaded receipts. Each opens as a focused document, with existing print/download behavior.
- Read-only display of maintenance/inspection findings only when released for the customer. Never expose Plan repair, Defer again, Verify resolved, Remove part or stock controls.
- Use 'No active shop repair,' not 'Safe to drive.' Missing service/mileage is 'Not recorded,' not zero or healthy.
- Keep Repairs → existing repair/document/chat screens. Chat stays with its repair; this project does not create a second messaging system, booking or payment product.

## Adding a vehicle without a long form

1. Select Add vehicle.
2. Enter VIN, or choose **I don't have the VIN** and provide a vehicle label/unit number and type. VIN is optional; Truck/Trailer/Other remains the current classification.
3. Prefill from already authorized vehicle/Samsara data when a trustworthy match exists. Show the details for confirmation. Do not invent an existing VIN decoder or require a new external provider in the first build.
4. Make year/make/model/plate/engine/mileage optional under Vehicle details. A VIN-only profile may use VIN ending 123456 as a display name; do not invent a fleet unit number.
5. Save the customer's private vehicle profile immediately and persist after refresh. Explain which connected shop receives its basic service details. Uploaded outside records stay private until shared.

A private vehicle profile is not automatically a business stock asset, workorder, reservation or ownership verification. No inventory or maintenance status changes occur just because a customer adds a vehicle.

Matching rules:

- Reuse a vehicle already in this account; warn rather than create a duplicate. Protect concurrent/retried submissions with idempotency and appropriate identity constraints.
- VIN is a strong matching candidate, not an access credential. Unit number/plate alone are not global merge keys; plate jurisdiction is recorded when supplied.
- If existing shop history might match, offer **Request shop records**. The shop confirms the customer relationship and which records can be shared. The customer can still use their own vehicle page while this is pending.
- Do not reveal whether a VIN belongs to another account, the other owner's name, or their record counts.
- An ambiguous/contradictory identity is a focused review in the existing unit/customer workflow. No automatic cross-company merges or owner-name inference.
- Retain provisional profiles for legacy/no-VIN vehicles. Adding a VIN later requires safe matching and reviewed reconciliation, not creation of a second history.

## Users and account access

Reuse the current authentication engine and account recovery. Add a separate **customer portal context**; a customer session must not require or receive an Office/Admin company membership. Keep public staff signup disabled.

Existing guest repair links continue to work without a customer login. Sign-in is needed for My vehicles and managing a lasting account, not forced for viewing or optionally approving one repair.

Recommended initial onboarding is an invitation from the shop's existing customer/contact or repair-sharing context:

- Office selects the saved customer/contact, invites them and confirms which customer account/vehicle access is intended.
- A short-lived, single-use, hashed invitation is accepted by the intended verified account. Existing users sign in; a new recipient establishes an account through an invite-scoped flow using existing authentication.
- Reuse existing email delivery for invitation/recipient verification and test it before release. A copied invite link does not bypass intended-recipient verification.
- Invitations do not expose vehicle data before acceptance. Email/name matching alone does not merge customer accounts or confer access. Support expiry, resend, revocation and already-used invites.
- A customer account can represent one owner/operator or a fleet. One person may belong to several accounts; show a switcher only in that case. Never combine fleets because they share an email address or display name.

| User | Vehicle access and actions |
|---|---|
| Shop Admin/Office | Existing company/location scope; link units/customers, confirm record sharing, invite/revoke portal access; retain existing workorder/inventory authority |
| Mechanic | Existing assigned work and permitted unit information; no customer-account administration or new financial access |
| Customer manager | Manage their account's vehicles/people and outside records; request/confirm allowed sharing and exports; view only authorized customer documents |
| Customer viewer | Read assigned vehicles and shared history; cannot add/edit/transfer or invite users; financial documents require explicit permission |

Start with Manager and Viewer, not a complex custom role builder. Existing estimate approval remains optional. Viewing a vehicle does not grant authority to approve another person's quote; server-side recipient/current-revision checks remain authoritative.

Existing expiring repair links remain job-scoped and work as today. They are not silently upgraded to permanent account access, and one repair link cannot create a trusted vehicle-owner relationship.

## Canonical data and minimal architecture

Keep these truths separate:

1. **Vehicle profile:** the customer's lasting vehicle entry and optional provisional identity.
2. **Account/vehicle relationship:** who may manage/read it, relationship status, assigned users, start/end dates and revocation. Owner/operator/service customer labels describe confirmed access, not a claim of legal title.
3. **Shop unit:** the existing tenant-scoped `assets` record used by jobs, mileage, inspections and inventory.
4. **Shop/customer connection:** explicit verified links to the shop's canonical customer directory identity and authorized locations/record visibility.

Add only the missing logical owners: portal accounts/memberships/invitations; customer vehicle profiles and access/relationship history; verified profile-to-shop-unit links; outside service records with private attachments and revision/audit metadata. Reuse current auth, files, canonical assets, workorders, inspection archives, mileage observations and document infrastructure. Final physical tables can combine closely related metadata where safe; do not build a parallel workorder/invoice/inventory ledger.

A customer profile may link to more than one authorized shop asset in the future. Existing company assets stay company-scoped. No new public/global VIN search and no forced global unique VIN across all shop tenants. Cross-shop consolidated history requires explicit connections/consent, not a VIN join over every company's records.

Build the timeline as an allowlisted read projection over native sources plus outside records. Extract reusable scoped readers/presentation from the current truck report; old capability routes and new authenticated account routes authorize independently before calling them. Do not mint public repair tokens for every authenticated page request or duplicate invoice/calculation code.

New account routes need an explicit authenticated portal-session admission gate: current staff context treats a signed-in person without an active staff profile as anonymous. Do not work around that by marking the new account API public or granting an Office role. Resolve active portal membership independently, reject shared kiosk sessions, and recheck membership/vehicle permissions for every request. Existing capability endpoints remain separately scoped.

Small endpoint groups: authenticated account/vehicle listing and details; add/update/archive vehicle; outside records/attachments; report/document export/sharing; staff invitation and relationship-review actions. Derive membership/scope from the session; a client-supplied account, asset or customer ID never authorizes itself. Audit access changes, identity reconciliation, edits and transfers.

## What enters the vehicle history

| Source | What can appear | Trust/coverage rule |
|---|---|---|
| Native completed workorders | Completion date, released work performed, customer-visible parts/labor and authorized invoices | Closed and entered-in-Odoo native jobs; correct account/customer/unit/shop scope; invoice recipient identity and void/revision checks remain |
| Current work | Customer-friendly status and relevant current estimate | Separate from completed service; estimates are proposed work, not completed repairs or consumption |
| Inspections | Released results, findings, immutable report | Explicit customer release/association; asset ID alone does not authorize all staff findings or photos |
| Mileage | Dated recorded readings and source | Distinguish provider, shop, imported and customer-reported; no silent overwrite of authoritative mileage |
| Installed parts/tires | Confirmed installation/removal dates, serial/position when shareable, recorded readings | Reuse actual lifecycle events; purchase/reservation is not installation; tire distance only with valid start/end evidence |
| Outside service | Customer-entered date, shop, description, optional mileage/cost/category and original receipt | Clearly Added by you or Imported/Reviewed; uploading a receipt does not verify the work |
| Odoo history | Reviewed service records and original invoices when source associations are available | Actual Odoo access/audit remains deferred; missing vehicle/customer/completion/source proof is not guessed |

Every event has a source, actual event date (or Date unknown), recorded timestamp and correction/revision lineage. Keep scheduled date separate from completion. Deduplicate exact source IDs and hashes first; possible matching receipts are reviewed rather than silently merged. A shop-entered native job later exported to Odoo appears once.

Outside records do not create shop invoices, purchase orders, inventory receipts, part consumption or stock corrections. Their customer-reported costs are separate from issued shop invoice totals; respect currency, credits and voids.

Attachments use protected storage and scoped downloads, existing PDF/image validation and safe names. Start with PDF/JPG/PNG, a documented 10 MB/file limit and bounded record/page counts; larger formats/conversion require an explicit tested extension. Preserve originals and source hashes. Do not serve them as public static files or promote OCR guesses into verified history. No new AI dependency is necessary.

## Reports, sharing and portability

- Extend the existing truck-report presentation/export: identity, scope, date range, mileage sources, completed services, parts/tires where evidenced, released inspection findings and documents.
- Screen and PDF use the same safe projection, permissions and display timezone. Fetch bounded pages; full export runs within explicit limits and fails clearly rather than truncating without notice.
- Coverage reads 'Records available to this account' with source/updated information. No invented accident-free, clean-title, roadworthiness or complete-lifetime-history claims.
- Share report uses existing expiring/revocable capability infrastructure with a new narrowly scoped vehicle-report grant. Choose the vehicle/date range; prices, original invoices and personal details are excluded unless explicitly authorized. The recipient cannot edit, approve quotes or view another vehicle.
- Never transfer all old-owner invoices when a vehicle changes hands. Transfer/connection changes retain history in its source but apply access periods and explicit consent. Offer a redacted service-facts report; original bills stay private unless their authorized holder shares them.
- Archive/remove from My vehicles ends visibility/management association; it does not delete the shop's financial/service evidence or another account's records. Corrections append an audit trail.

## Build sequence — complete release, not disconnected screens

1. **Account and relationship foundation.** Invite acceptance, manager/viewer membership, isolated portal authorization, vehicle access periods, shop/customer/unit linking and legacy repair-link compatibility. Test negative access before adding customer pages.
2. **My vehicles and add flow.** Minimal responsive list/full page, durable private profile creation, retry/concurrency, no-VIN support, duplicate/review paths and scoped staff visibility. No inventory side effects. Connect workorder intake through the existing unit picker: a profile reference becomes a canonical unit only through the correct confirmed creation/activation transaction; preserve issued estimate snapshots and existing approval rules.
3. **Service passport.** Reuse native history/documents/mileage, add outside records and protected receipt uploads, released inspections and evidenced installed-parts history. Implement correction/archive/transfer behavior and original-file downloads together with their permissions.
4. **Report and release gate.** Same-projection PDF, scoped sharing/revocation, desktop/mobile accessibility, regression suites, legacy-data migration rehearsal, performance and independent security/workflow review.

All four slices are required before calling the requested customer vehicle/history portal complete. Each slice is a usable vertical flow; do not ship Add vehicle without persistence/matching, an upload with an unsecured download, or a history card without correct access checks. Odoo source import and third-party accident/title datasets are separate data integrations requiring real source availability and authorization; the app must honestly show their absence meanwhile.

## Stress test and acceptance gates

| Loose corner | Required behavior / regression |
|---|---|
| A customer enters another person's VIN | Private profile only; no existence/history/owner information exposed; verified linkage required |
| Two customers use unit 101 | Separate identities/access; no unit-number-only global merge |
| Same person uses two fleets/shops | Explicit account connections and switcher; no email/name/VIN-based access merging |
| Driver/viewer guesses a vehicle/document ID | Server denies list/detail/file/PDF/approval/share operations outside assigned permissions |
| A vehicle is sold, leased or its bill-to changes | Date-bounded relationships and explicit transfer sharing; prior invoices remain with their authorized customer |
| Add/save/upload is retried or concurrent | One intended profile/record; no duplicate links, orphan files or partial business records; transactional rollback |
| VIN corrected after history exists | Reviewed identity correction/linking, retained source IDs and immutable invoices; no silent reparent/merge |
| A customer enters lower mileage or changes units | Preserve observation/source; normalize mi/km correctly; flag conflicts without rewriting provider/shop history |
| Unknown/old VIN or offline Samsara | Save provisional details; no fabricated decoded fields, provider calls on every page or live-location errors |
| Receipt also exists in Odoo/native service | Exact source/hash dedup plus reviewed candidates; no doubled work, costs, installation or inventory |
| Outside receipt has wrong date/cost | Remains customer-reported until reviewed; corrections traceable; no automatic parts usage |
| Revoke membership/share during an active session | Every subsequent JSON/document/file/PDF/action reauthorizes; private/no-store caches; no stale approval authority |
| Many services/receipts or rapid pagination | Stable source IDs/cursors, bounded queries, stale-request guards, honest export limits and attachment cleanup |
| Staff/customer refresh while documents are issued/voided | Preserve canonical workorder→document lock order and existing concurrency regressions |
| Existing grant or account is migrated | Repair links remain job-only by default; no inferred mass ownership or broadened grants |
| Event date crosses midnight/timezones | Preserve source date-only values; do not turn an entered service date into UTC midnight; screen and PDF agree on timestamp timezone |
| Shared kiosk or mixed staff/customer user | Kiosk cannot inherit personal portal membership; portal and staff permissions remain distinct |
| Mobile/keyboard/history navigation | 320/390/768/1440 layouts, 44px actions, working Back/reload/deep links, no horizontal overflow or long default form |

End-to-end release proof uses disposable QA accounts A/B, manager/viewer, an internal mechanic and Office; new/returning/no-VIN/conflicting vehicles; two shops; real approved and approval-not-required estimate→workorder→invoice; outside record and original receipt; export/share/revoke; transfer/archive and account switching. Prove every fixed defect RED→GREEN, register all new checks in normal tests/CI, and retain existing inventory regressions. Rehearse additive migrations/rollback on representative legacy data. Preserve business inventory; no import, deploy, commit or push without separate authority.

## Explicit boundaries

This is a checked build plan, not implementation. The local baseline supports reuse of staff Units and the scoped customer truck report; customer sign-in, My vehicles, customer-added vehicles, outside-record uploads, transfers and multi-shop account history remain proposed. No new product code or business data was changed. The private QA runtime/database and temporary tabs were removed. Existing implementation and inventory changes remain preserved.

## Staff Customers, vehicle navigation and revenue — checked extension, November 30

Status: PLAN ONLY. Repair report coverage before building these features. Fresh isolated Office QA on November 30 confirmed Customers lists customer/address/contact count; opening Truck report customer shows Address and Contacts only. Search and customer details exist; unit navigation and customer revenue do not. An earlier probe expired and showed Failed to fetch; a fresh disposable runtime was used to verify the actual controls. This is local evidence, not staging proof.

### Output: what the user sees

Keep the existing Customers destination. Its list shows customer name, vehicles and invoiced sales for the selected period/shop. Search stays at the top; one compact filter opens shop/date options. Expand a customer row to see a short, paginated list of its linked trucks/trailers; only one customer expands at a time. Each vehicle opens its full existing vehicle page with the correct customer context and Back behavior. Do not load every customer's vehicle history into the list.

Opening a customer gives one full page: a quiet header, three summary values (invoiced sales, completed jobs, vehicles), and Overview / Vehicles / Documents / Contacts. Overview shows recent work and sales over time. Vehicles uses the same unit identity and history projection as the staff Units page; Documents links authorized estimates/invoices. On phones this is one column with the same tabs and one filter control, not a wide table or nested side panels. Keep contact editing and customer creation in existing owners rather than duplicating them.

The customer portal remains My vehicles → vehicle → History / Details / Documents. Customers can add a vehicle and outside records through the short flows above. They see customer-safe service facts and their authorized bills; procurement prices, staff notes, margin and other customers' documents remain private. A truck's service passport is a source-labeled record available to that account, not a claim to a complete public vehicle history.

### Canonical data and financial meanings

- Group by canonical company/customer ID, not name, email, VIN or bill-to text. Customer billing, current vehicle relationship, legal ownership and portal membership are distinct. A vehicle may have multiple historical customers; do not attribute all previous work to its current owner. Existing immutable invoice recipient and service scope remain authoritative.
- Default money metric: **Invoiced sales**, net of discounts and supported credit notes, excluding tax; only issued, nonvoid current invoice revisions. Estimates and reserved parts are not sales. Do not sum every document revision, source snapshot or Odoo mirror. Show currency separately; no invented exchange rate.
- Attribute sales to the invoice/service shop recorded for that transaction, not today's vehicle location or customer's address. Filter sales by issue date; completed jobs by completion date. Show those bases in the existing report details. Historical records without reliable customer/shop attribution stay Unassigned with coverage, never guessed into Chino.
- Cash collected and balance due require a real customer payment/allocation ledger; the current source review did not establish one. Do not show zero or derive payment from invoice status. Profit requires complete actual parts and labor costs; a labor selling rate is not wage cost. Unknown-cost jobs cannot produce a complete margin.
- Internal fleet, warranty and no-charge work can count as work performed while remaining separate from external invoiced sales. Corrections, credits, voids, partial billing and multiple invoices must reconcile at canonical document/line IDs. Define credit-date treatment consistently in screen and exports.

### Reports and graphs, with minimal new machinery

Extend the existing deterministic Reports definitions, authorization, filters, exports and Ask report engine with one Work & revenue view. Reuse the current date/shop filters and chart components. Do not create another chatbot, revenue ledger, unit database or download renderer. The first release shows invoiced sales over time, shop comparison and top customers; selecting a bar drills into the same filtered invoice rows. Three summary values are sufficient: invoiced sales, completed jobs and average issued invoice. Display currency and coverage beside the values. A view with no invoices says no recorded invoices, not no work.

Customer → vehicle → service → workorder/invoice is the common drill-down. Revenue in Customers and Reports must come from the same scoped query and agree with exported rows. Portal financial views use a separate safe projection of that canonical truth; staff access never grants a customer wider history. Use bounded server pagination/aggregation and indexes justified by query plans, not an unbounded download of all history to the browser.

### Additional useful features, in priority order

1. Completed work awaiting an invoice: a small actionable list using confirmed completion and canonical billing state.
2. Repeat repairs and warranty lookup: show related recorded services/parts/documents; do not claim causation or warranty eligibility without evidence.
3. Recorded upcoming maintenance and expiring documents: reuse actual schedules and customer-release rules. No predicted failures without supported data.
4. Expensive repairs and cost per vehicle: start with invoiced spend; add true costs/margin only after cost coverage is reliable. Mileage-normalized costs need trustworthy distance intervals.
5. Customer statements/payment views only after actual payments and allocations exist; optional reminders require explicit communication authorization.

### Build order and release proof

First fix report validation and document missing-source coverage (F-20261130-001/003). Then implement the passport account/relationship foundation described above, shared customer/unit read projections and staff navigation. Finish the customer/work/shop revenue query, view and exports as one vertical slice; add no unsupported cash/profit figures. Finally complete portal sharing, upload/transfer/archive permissions and desktop/mobile release gates. This entire extension remains unbuilt until separately authorized.

Regression matrix must include two customers with identically named units; two shops servicing the same truck; customer versus bill-to changes; restricted Office locations; unassigned historical shop; corrected/void/superseded invoices; credits across date boundaries; multiple currencies; zero-tax and no-charge work; missing cost and payments; duplicate native/Odoo source records; vehicle transfer; active-session revocation; chart → rows → CSV/PDF reconciliation; search/reload/Back and 320/390/1440 layouts. Use disposable QA records and preserve all business inventory. Source imports remain separately authorized and need actual Odoo access.
