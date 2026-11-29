import assert from "node:assert/strict";
import test from "node:test";

import { refreshVehicleLocation } from "./vehicles.service.js";

const manual = {
  id: "manual-1", company_id: "company-1", provider: "manual", provider_vehicle_id: null,
  last_location: { latitude: 34.02, longitude: -117.69 },
};

test("manual vehicle location refresh is a no-op that preserves cached location without provider access", async () => {
  let providerCalls = 0;
  const result = await refreshVehicleLocation(manual.id, [manual.company_id], {
    migrate: async () => {},
    getVehicleById: async () => manual,
    withSamsaraClient: async () => { providerCalls += 1; throw new Error("must not call provider"); },
    updateVehicleLocation: async () => assert.fail("must not update cached manual location"),
  });
  assert.equal(providerCalls, 0);
  assert.equal(result, manual);
});

test("live location preserves the scoped missing-vehicle 404", async () => {
  await assert.rejects(
    refreshVehicleLocation("hidden", [manual.company_id], {
      migrate: async () => {},
      getVehicleById: async () => null,
    }),
    (error) => error.statusCode === 404 && error.message === "Vehicle not found.",
  );
});

test("mapped Samsara vehicle still refreshes and returns the existing response vehicle envelope", async () => {
  const vehicle = { ...manual, id: "samsara-1", provider: "samsara", provider_vehicle_id: "vehicle-42" };
  let update;
  const result = await refreshVehicleLocation(vehicle.id, [vehicle.company_id], {
    migrate: async () => {},
    getVehicleById: async () => vehicle,
    withSamsaraClient: async (callback, options) => {
      assert.deepEqual(options, { companyId: vehicle.company_id });
      const response = await callback({ listVehicleStats: async (query) => {
        assert.deepEqual(query, { vehicleIds: ["vehicle-42"], types: ["gps"] });
        return { data: [{ gps: { latitude: 34.1, longitude: -117.7, time: "2026-11-28T12:00:00.000Z" } }] };
      } });
      return { result: response };
    },
    updateVehicleLocation: async (...args) => {
      update = args;
      return { ...vehicle, last_location: args[2] };
    },
  });
  assert.deepEqual(update, [vehicle.id, vehicle.company_id, { latitude: 34.1, longitude: -117.7, time: "2026-11-28T12:00:00.000Z" }, "2026-11-28T12:00:00.000Z"]);
  assert.equal(result.last_location.latitude, 34.1);
});
