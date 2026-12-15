# Future updates

Requested improvements to revisit. These are deferred ideas, not features promised
for the current release. Add new requests here with their date and status; keep
completed items with a link to their implementation and verification.

## FUT-001 — Optional tire mileage tracking

- Requested: December 13, 2026.
- Status: Deferred; do not build in the current Ask release.
- Why: Some fleets keep detailed tire records, but the extra tracking should not
  slow down everyday shop work.
- Experience: Advanced users can enable tracking; it is off by default. Ordinary
  tire installation, removal and workorder completion need no extra mileage fields.
- Tracking: Give each tracked tire its own identity. Save vehicle mileage at
  installation and removal, then accumulate miles across installation periods.
  Rotating a tire changes its position without resetting its accumulated miles.
- Reduce entry: Prefill a trustworthy, fresh vehicle reading when available;
  otherwise allow a confirmed manual reading. Preserve the reading's date/source.
- Accuracy: Unknown previous life stays unknown. Show “Miles tracked since
  installation” for used tires without earlier records. Handle odometer corrections
  and trailers without reliable distance data explicitly.
- Reports and Ask: Tire mileage and cost per mile become available only when the
  required readings and costs exist; missing records show “Not tracked.”
- Before building: Test the current tire lifecycle live, reuse existing mileage and
  serialized-part records, and verify transfers, rotations, removals and reinstallations.

## FUT-002 — Microsoft sign-in and Excel export for shared reports

- Requested: December 15, 2026. Direct XLSX export implemented and verified locally. Microsoft integration remains deferred.
- Add Microsoft work account sign-in for report collaborators. Apply the app's existing company, shop and report permissions after sign-in.
- Offer an Excel copy in OneDrive or SharePoint. The shared report in the app keeps its own Ask edits and version history.
- Verify tenant sign-in and workbook sharing in a Microsoft 365 test account before release.
