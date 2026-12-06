# Staging demo walkthrough

Created December 6, 2026. Company: **DEMO — Shop workflow**.

Open [staging reports](https://junior-staging.up.railway.app/?view=inventory&inventorySection=reports) using the **Demo office** account. This company is separate from the existing shops. The Admin, Office, Mechanic and Surveillance accounts only have access to demo data; the separate manager account uses the existing Office role for independent review.

Private sign-ins are stored outside Git in `DEMO_SIGN_IN_PRIVATE.txt` under the Codex task directory `staging-full-demo-20261206`. Customer links are in the adjacent `DEMO_LINKS_PRIVATE.md`. Keep those files private. They are linked in the completion message; no passwords or bearer links are stored in this repository.

## What is real and what is an example

The catalog examples FS19915, LF14000NN, PTR001 and PTR005 were read from the already-synced staging catalog. Demo copies have new identifiers and DEMO-prefixed part numbers. Original catalog records, service history, units and inventory were not imported or changed.

Customers, suppliers, shops, unit identifiers, purchase prices, selling prices, the dual-filter recipe, tax rates and transactions are synthetic training examples. They are not historical Odoo transactions or confirmed vehicle fitment. The manufacturer is blank to avoid publishing fictional manufacturer identities into the global compatibility database. VIN, model and mileage fields are deliberately unknown rather than copied or invented as verified truck data.

Transactions use the current posting date. The graphs honestly show one recorded date; no inventory or financial timestamps were backdated to manufacture a trend.

## Five-minute walkthrough

1. **Purchases:** open Reports → Overview. Chino shows **USD 2,174**, nine received lines and two suppliers. Click a supplier to filter its receipts. Fleet Parts Supply contributes $1,998; Regional Truck Supply contributes $176. Downloads use the same recorded receipt data.
2. **Stock:** choose Stock in the report selector. Fuel filters, oil filters and oil each appear on six completed service jobs; tires appear on two installations. Highest parts cost shows fuel $224, oil $172.50 and oil filters $168. The separately inventoried reused tire correctly has unknown acquisition cost.
3. **Workorders:** the Done / Odoo queue contains six completed services and two completed tire-install jobs. WO-000001 includes a separate 0.5-hour diagnostic catalog row in the same parts/labor area. Workorder → Documents has the original estimate and issued invoice, with PDF download.
4. **Approval:** the first, third and fifth service examples have accepted estimates. The second, fourth and sixth do not require customer approval. Their completed invoices retain their respective authorization basis. Normal wet service is $370 plus $13.13 demo tax; the diagnostic example is $425 plus $13.13 tax.
5. **Try it yourself:** open the saved ready draft from the private links file. It has a published Full Wet Service recipe already applied to the existing labor and parts rows. The Service preset selector is under Parts; one Add part action handles additional parts and hourly catalog labor. Sending the estimate and asking for approval are optional. The separate pending customer estimate is ready for a live approval demonstration and has no workorder/reservations of its own.

## Ready-to-use examples

| Area | Initial example |
| --- | --- |
| Shops | DEMO — Chino shop and DEMO — Pomona shop |
| Customers | Valley Freight, Westline Transport, Walk-in customer; one synthetic contact each |
| Units | Four manual trucks, two trailers; no Samsara sync or live-location claim |
| Parts | Quantity filters/brakes, measured oil, serialized tires, hourly PTR001/PTR005 copies |
| Preset | Published Truck Full Wet Service, explicitly DEMO dual-filter variant |
| Tax | Both demo shops have saved synthetic 8.75% part tax; ordinary repair labor exempt |
| Estimates | Six completed examples, an issued pending-approval estimate, an active-job estimate, a saved draft |
| Open work | WO-000007 has fuel 2, oil filter 1 and oil 2.5 gal reserved; WO-000008 is an unassigned inspection repair |
| Inspections | Requested Truck inspection, in-progress Truck inspection, completed Trailer inspection with a leaking-fitting finding and linked WO-000008 |
| Purchasing | Two fully received POs, partial then final delivery, a separate $494 open order, two filter cost batches |
| Transfer/count | Three fuel filters transferred Chino → Pomona; physical count reduced Pomona to two while retaining $22 batch cost |
| Tire custody | Separate training tire installed, removed, received, independently released and installed on another truck; original cost unknown |
| Portal | Pending estimate, completed invoices and active repair status; private links expire after 30 days |

Initial fuel balances: Chino on hand 3, reserved 2, available 1; Pomona on hand 2. Oil filter Chino on hand 6/reserved 1; oil 5 gal/reserved 2.5 gal. Three PO-received tires remain in stock. Your later demo actions will naturally change these figures.

## Current limits and findings

- **F011/F012/F013 fixed on staging:** PO-received usable tires now appear in the normal picker/scanner and can be installed without rewriting receipt provenance; invoice text matches its type; the nine-line purchase PDF fits on one page. The existing demo's separate used-tire example remains unchanged and still honestly has unknown original cost.
- Ask Reports and live Odoo connectivity retain their existing F005/F007 issues. No OpenAI, Odoo, Ramp, Samsara or tax-provider connection was fabricated for the demo. Tax here is an explicit manual synthetic setup, not a real jurisdiction lookup.
- This release adds a customer-and-unit scoped truck report to the existing repair portal, including completed service and original invoice/report downloads. The future fleet-wide vehicle passport and customer revenue pages remain plans. Older repair links without verifiable recipient scope need reissue; independently shared invoice links retain access.
- This is a staging-only demonstration, not a real invoice, payment request, vendor order or tax recommendation. No emails or provider exports were sent.

## Verification and recovery

The seeder uses canonical domain commands for purchase receiving, estimates, approval, activation, reservation/consumption, invoices, inspections, transfers/counts and tire custody. It does not seed raw closed workorders or fabricated usage report rows.

Before apply, a private full database backup was saved. After apply, all **379,253 pre-existing rows** across the inspected tables matched their prior hashes; **753 additions after live viewing** passed demo tenant/global ownership checks. Session-expiry tables are excluded from the business-data preservation check. Existing inventory and source caches were preserved. Initial demo setup left deployment `90c27160`/commit `a698460` unchanged. The December6 fixes were then uploaded as an isolated uncommitted artifact in deployment `84194241-a894-4ece-8527-0472812f7df0`; no commit or push was performed. A second QA company was used for new end-to-end tests; all 380,006 pre-existing rows, including existing demo inventory, remained unchanged.

Scripts live in `scripts/demo`. `npm run test:demo` runs focused checks, also discovered by normal `npm run test:unit`. `npm run test:demo:db` creates and removes its own disposable local PostgreSQL database, migrates twice and checks the full example plus replay, authorization, taxes, stock and foreign-insert rejection. A remote apply requires independent Railway staging-database resolution, exact app identity, an explicit apply marker and a private durable checkpoint. Default execution is a dry run.

Do not delete the checkpoint to reset the demo. Reruns resume completed commands; they do not restore the original demo state or overwrite an operator's later changes. If setup is interrupted, retain the original checkpoint and preservation file and resume the same namespace. If quarantine is needed, deactivate only demo memberships/accounts and revoke demo grants/sessions; do not delete immutable financial documents or restore the whole staging database over unrelated work.


## December 6 full Git release verification

The pending product changes are now committed and pushed to staging (source
release3dcf1f7, public error handling94734fa). Railway verified exact Git commits,
not the older uncommitted upload. A fresh third QA company tested both full
approval policies with the published wet-service/PO-tire preset and saved demo
tax:690net+41.13tax=731.13 for each estimate/invoice. Original demo inventory was
preserved; all380359pre-existing records retain their original values. New
ownership/access fields default safely and do not guess old customer ownership.

All four estimate/invoice PDFs were downloaded through the live portal and are
one page, as are the truck report and original2174/nine-line purchase report.
Desktop and389CSSpx mobile previews fit as complete documents. Repair links
remain scoped to the saved recipient, unit and customer; independently issued
historical document links keep their existing scope. The documentation-only
final commit records these checks without changing application behavior.
