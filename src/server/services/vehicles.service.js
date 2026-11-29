import { migrate } from "../db/migrate.js";
import { getVehicleById, searchVehicles, updateVehicleLocation } from "../db/repositories/assets.repo.js";
import { createLocalVehicle } from "../modules/vehicles/manual-vehicle.service.js";
import { withSamsaraClient } from "../integrations/samsara/samsara.oauth.service.js";
import { recordSamsaraConnectionFailure } from "../integrations/samsara/samsara.connection-health.js";

export async function findVehicles(query, limit, companyIds) {
  await migrate();
  return searchVehicles(query, limit, companyIds);
}

export async function findVehicleById(id, companyIds) {
  await migrate();
  return getVehicleById(id, companyIds);
}

export async function createManualVehicle(context, input) {
  await migrate();
  return createLocalVehicle(context, input);
}

export function hasValidGpsCoordinates(gps) {
  const hasCoordinate = (value) =>
    value !== null
    && value !== undefined
    && value !== ""
    && Number.isFinite(Number(value));
  return hasCoordinate(gps?.latitude) && hasCoordinate(gps?.longitude);
}

export async function refreshVehicleLocation(id, companyIds, dependencies = {}) {
  const migrateDatabase = dependencies.migrate || migrate;
  const getVehicle = dependencies.getVehicleById || getVehicleById;
  const updateLocation = dependencies.updateVehicleLocation || updateVehicleLocation;
  const withClient = dependencies.withSamsaraClient || withSamsaraClient;
  const recordConnectionFailure = dependencies.recordSamsaraConnectionFailure || recordSamsaraConnectionFailure;
  await migrateDatabase();
  const vehicle = await getVehicle(id, companyIds);
  if (!vehicle) {
    const error = new Error("Vehicle not found.");
    error.statusCode = 404;
    throw error;
  }
  if (vehicle.provider !== "samsara" || !vehicle.provider_vehicle_id) {
    return vehicle;
  }

  const providerId = String(vehicle.provider_vehicle_id);
  const isTrailer = vehicle.unit_type === "Trailer" || providerId.startsWith("trailer:");
  const samsaraId = providerId.replace(/^trailer:/, "");
  let body;
  try {
    ({ result: body } = await withClient(
      (client) => isTrailer
        ? client.listTrailerStats({ trailerIds: [samsaraId], types: ["gps"] })
        : client.listVehicleStats({ vehicleIds: [samsaraId], types: ["gps"] }),
      { companyId: vehicle.company_id },
    ));
  } catch (error) {
    throw await recordConnectionFailure(vehicle.company_id, error);
  }
  const gps = body.data?.[0]?.gps;
  if (!hasValidGpsCoordinates(gps)) {
    throw new Error("Samsara did not return a GPS location for this asset.");
  }
  const updatedVehicle = await updateLocation(
    vehicle.id,
    vehicle.company_id,
    gps,
    gps.time || vehicle.last_seen_at
  );
  if (!updatedVehicle) {
    const error = new Error("Vehicle not found.");
    error.statusCode = 404;
    throw error;
  }
  return updatedVehicle;
}
