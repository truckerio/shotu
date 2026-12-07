import assert from "node:assert/strict";
import { test } from "node:test";
import { confirmedServicePlanMileage, emptyPlanDraft, servicePlanPolicy, servicePlanVehiclePath } from "./service-plans-model.js";

test("service plan starts next visit and discloses one optional trigger at a time", () => {
  const draft = emptyPlanDraft();
  assert.deepEqual(servicePlanPolicy(draft), { nextVisit:true });
  assert.equal(servicePlanPolicy({ ...draft, trigger:"date" }), null);
  assert.deepEqual(servicePlanPolicy({ ...draft, trigger:"date", date:"2026-12-25" }), { nextVisit:false, dueDate:"2026-12-25" });
  assert.equal(servicePlanPolicy({ ...draft, trigger:"mileage", miles:"-1" }), null);
  assert.deepEqual(servicePlanPolicy({ ...draft, trigger:"mileage", miles:"10000.1" }), { nextVisit:false, dueMiles:10000.1 });
});

test("relative mileage uses the confirmed reading snapshot and version", () => {
  const draft = { ...emptyPlanDraft(), trigger:"additional", miles:"500" };
  const mileage = { state:"fresh", miles:1200, observedAt:"2026-12-06T10:00:00Z", version:3 };
  assert.equal(confirmedServicePlanMileage({ ...mileage, state:"conflict" }), null);
  assert.equal(confirmedServicePlanMileage({ ...mileage, observedAt:null }), null);
  assert.equal(servicePlanPolicy(draft), null);
  const baseline = confirmedServicePlanMileage(mileage);
  assert.deepEqual(servicePlanPolicy({ ...draft, baseline }), {
    nextVisit:false, additionalMiles:500, baselineMiles:1200, mileageVersion:3,
  });
  assert.equal(servicePlanPolicy({ ...draft, baseline, miles:"99999999.9" }), null);
});

test("selected vehicle reminder URL changes with the saved unit and customer", () => {
  assert.equal(servicePlanVehiclePath({ assetId:"a" }), "");
  const input = { assetId:"a", locationId:"l", customerId:"c" };
  assert.equal(servicePlanVehiclePath(input), "/api/service-plans/vehicles/a?locationId=l&customerId=c");
  assert.notEqual(servicePlanVehiclePath(input), servicePlanVehiclePath({ ...input, customerId:"other" }));
  assert.notEqual(servicePlanVehiclePath(input), servicePlanVehiclePath({ ...input, assetId:"other" }));
});
