import assert from "node:assert/strict";
import test from "node:test";
import {
  createDraftBaselineFromForm,
  createInitialDraftBaseline,
  createInitialWorkorderForm,
  resetWorkorderFormForCreate,
  vehicleMileage,
  vehicleModelText,
  workorderDraftOwnerId,
  workorderFormValues,
} from "./role-router-model.js";

test("create state has one shared template baseline and mechanic ownership", () => {
  const actor = { id: "mechanic-1", name: "Mechanic One", role: "mechanic", locationIds: ["yard-1"] };
  const form = createInitialWorkorderForm(actor);
  const baseline = createInitialDraftBaseline(actor);

  assert.equal(form.locationId, "yard-1");
  assert.equal(form.mechanicName, "Mechanic One");
  assert.equal(form.laborHours, "");
  assert.equal(form.authorizationClassification, "approval_not_required");
  assert.equal(form.customerAddress, "");
  assert.equal(form.customerContactName, "");
  assert.equal(form.customerContactEmail, "");
  assert.equal(form.headerTitle, baseline.formData.headerTitle);
  assert.equal(form.parts.length, 3);
  assert.deepEqual(createDraftBaselineFromForm(form), baseline);
});

test("create reset preserves location and template while clearing workorder content", () => {
  const current = {
    ...createInitialWorkorderForm({ role: "office", locationIds: ["yard-1"] }),
    locationId: "yard-2",
    locationName: "Texas Yard",
    headerTitle: "TEXAS YARD WORKORDER",
    unitNo: "TRUCK-9",
    mechanicConcern: "Inspect brakes",
    mechanicName: "Old Mechanic",
    laborHours: "2.5",
    servicePresetApplication: {
      applicationId: "applied-service-1",
      versionId: "preventive-v1",
      label: "Preventive service",
      instructions: "Inspect and replace filters.",
    },
    laborTaxKind: "ordinary_repair", partsTaxKind: "replacement_parts", repairTaxConfirmed: true,
    parts: [{ partNo: "FILTER", qty: "1", uomCode: "pc", repairOrder: "Replace" }],
  };

  const reset = resetWorkorderFormForCreate(current, { role: "office", name: "QA Office" }, "2026-08-02");

  assert.equal(reset.locationId, "yard-2");
  assert.equal(reset.locationName, "Texas Yard");
  assert.equal(reset.headerTitle, "TEXAS YARD WORKORDER");
  assert.equal(reset.unitNo, "");
  assert.equal(reset.mechanicConcern, "");
  assert.equal(reset.mechanicName, "");
  assert.equal(reset.laborHours, "");
  assert.equal(reset.servicePresetApplication, null);
  assert.equal(reset.laborTaxKind, "");
  assert.equal(reset.partsTaxKind, "");
  assert.equal(reset.repairTaxConfirmed, false);
  assert.equal(reset.parts.length, 3);
  assert.ok(reset.parts.every((part) => (
    part.partNo === "" && part.qty === "" && part.uomCode === "pc" && part.repairOrder === ""
  )));
  assert.equal(reset.workDate, "2026-08-02");
  assert.equal(reset.authorizationClassification, "approval_not_required");
  assert.equal(reset.customerAccountId, "");
  assert.equal(reset.customerContactId, "");
  assert.equal(reset.customerAddress, "");
  assert.equal(reset.customerContactName, "");
  assert.equal(reset.customerContactEmail, "");
});

test("mechanic create reset assigns the current mechanic", () => {
  const reset = resetWorkorderFormForCreate(
    createInitialWorkorderForm({ role: "mechanic", name: "QA Mechanic", locationIds: ["yard-1"] }),
    { role: "mechanic", name: "QA Mechanic" },
    "2026-08-02",
  );

  assert.equal(reset.mechanicName, "QA Mechanic");
});

test("draft owner projection supports current and legacy API shapes", () => {
  assert.equal(workorderDraftOwnerId({ owner: { id: "a" } }), "a");
  assert.equal(workorderDraftOwnerId({ ownerId: "b" }), "b");
  assert.equal(workorderDraftOwnerId({ createdBy: { id: "c" } }), "c");
  assert.equal(workorderDraftOwnerId({ creator: { id: "d" } }), "d");
});

test("vehicle display values normalize odometer units and duplicate model words", () => {
  assert.equal(vehicleMileage({ last_odometer_miles: 1234.6 }), "1235");
  assert.equal(vehicleMileage({ last_odometer_meters: 16093.44 }), "10");
  assert.equal(vehicleModelText({ year: 2024, make: "Volvo", model: "volvo" }), "2024 Volvo");
});

test("Concern hydration prefers canonical saved text over an older form snapshot", () => {
  const values = (concern) => workorderFormValues({ detail: { workorder: { serial: "WO-1", concern, formData: { mechanicConcern: "Older office request" } } }, current: {}, officeLocations: [] });
  assert.equal(values("Office request; mechanic inspection").mechanicConcern, "Office request; mechanic inspection");
  assert.equal(values("").mechanicConcern, "");
});

test('workorder hydration restores saved tax classifications and clears previous job confirmation', () => {
  const values = (formData, current = {}) => workorderFormValues({ detail: { workorder: { serial: 'WO-1', formData } }, current, officeLocations: [] });
  const saved = { laborTaxKind: 'ordinary_repair', partsTaxKind: 'replacement_parts', repairTaxConfirmed: true };
  assert.equal(values(saved).laborTaxKind, 'ordinary_repair');
  assert.equal(values(saved).partsTaxKind, 'replacement_parts');
  assert.equal(values(saved).repairTaxConfirmed, true);
  const next = values({}, saved);
  assert.equal(next.laborTaxKind, '');
  assert.equal(next.partsTaxKind, '');
  assert.equal(next.repairTaxConfirmed, false);
});
