import { processSamsaraArrivalObservations, gpsObservationFromStat } from "../../modules/service-arrivals/service-arrivals.service.js";
import { migrate } from "../../db/migrate.js";
import { upsertVehicles } from "../../db/repositories/assets.repo.js";
import {
  createSyncRun,
  disconnectIntegration,
  finishSyncRun,
  getIntegrationStatus,
  getLatestIntegrationSyncRun,
  upsertIntegrationStatus,
} from "../../db/repositories/integrations.repo.js";
import { env } from "../../config/env.js";
import { isRejectedSamsaraApiCredential } from "./samsara.client.js";
import { mapSamsaraTrailer, mapSamsaraVehicle, normalizeSamsaraTagNames } from "./samsara.mapper.js";
import { applyVinDecodes, decodeVinValuesBatch } from "../vin/vpic.client.js";
import { withSamsaraClient } from "./samsara.oauth.service.js";
import { recordSamsaraConnectionFailure } from "./samsara.connection-health.js";
import { DEFAULT_COMPANY_ID } from "../../db/company.js";

const STAT_TYPES = ["obdOdometerMeters", "gpsOdometerMeters", "gps"];
const activeSyncPromises = new Map();

function publicLatestSync(run) {
  if (!run) return null;
  return {
    id: run.id,
    type: run.sync_type,
    status: run.status,
    startedAt: run.started_at,
    finishedAt: run.finished_at,
    fetchedCount: Number(run.fetched_count) || 0,
    changedCount: Number(run.changed_count) || 0,
    hasError: Boolean(run.has_error),
  };
}

export function publicSamsaraStatus({
  account,
  latestSync,
  hasApiToken = false,
}) {
  const hasOAuth = Boolean(account?.has_credentials || account?.access_token || account?.refresh_token);
  const oauthPending = account?.status === "oauth_pending";
  let status = "missing_token";
  if (hasOAuth) status = account?.status || "connected";
  else if (hasApiToken) status = account?.status === "error" ? "error" : "configured";
  else if (oauthPending || account?.status === "disconnected") status = account.status;

  return {
    configured: Boolean(hasOAuth || hasApiToken),
    provider: "samsara",
    authType: hasOAuth || oauthPending ? "oauth" : hasApiToken ? "api_token" : "none",
    status,
    lastFullSyncAt: account?.last_full_sync_at || null,
    latestSync: publicLatestSync(latestSync),
  };
}

export async function samsaraStatus(companyId = DEFAULT_COMPANY_ID) {
  await migrate();
  const [account, latestSync] = await Promise.all([
    getIntegrationStatus("samsara", companyId),
    getLatestIntegrationSyncRun("samsara", companyId),
  ]);
  return publicSamsaraStatus({
    account,
    latestSync,
    hasApiToken: companyId === DEFAULT_COMPANY_ID && Boolean(env.samsaraApiToken),
  });
}

export async function disconnectSamsara(companyId = DEFAULT_COMPANY_ID) {
  await migrate();
  await disconnectIntegration("samsara", companyId);
  return samsaraStatus(companyId);
}

export async function testSamsaraClientCapabilities(client) {
  await client.listVehiclesPage({ limit: 1 });
  await client.listTagsPage({ limit: 1 });
}

export async function testSamsaraConnection(companyId = DEFAULT_COMPANY_ID) {
  await migrate();
  try {
    const { auth } = await withSamsaraClient(
      (client) => testSamsaraClientCapabilities(client),
      { companyId },
    );
    return upsertIntegrationStatus("samsara", {
      status: "connected",
      tokenEnvKey: auth.source === "oauth" ? "SAMSARA_OAUTH" : "SAMSARA_API_TOKEN",
    }, companyId);
  } catch (error) {
    throw await recordSamsaraConnectionFailure(companyId, error);
  }
}

export function attachSamsaraTags({ tags = [], trailers = [], vehicles = [] } = {}) {
  const vehicleTags = new Map(vehicles.map((vehicle) => [String(vehicle.id), [...(vehicle.tags || [])]]));
  const trailerTags = new Map(trailers.map((trailer) => [String(trailer.id), [...(trailer.tags || [])]]));

  for (const tag of tags) {
    for (const member of tag?.vehicles || []) {
      const memberTags = vehicleTags.get(String(member?.id || ""));
      if (memberTags) memberTags.push({ name: tag?.name });
    }
    for (const member of tag?.assets || []) {
      const memberTags = trailerTags.get(String(member?.id || ""));
      if (memberTags) memberTags.push({ name: tag?.name });
    }
  }

  const withTags = (asset, tagMap) => ({
    ...asset,
    tags: normalizeSamsaraTagNames(tagMap.get(String(asset.id))).map((name) => ({ name })),
  });
  return {
    trailers: trailers.map((trailer) => withTags(trailer, trailerTags)),
    vehicles: vehicles.map((vehicle) => withTags(vehicle, vehicleTags)),
  };
}

export async function fetchSamsaraFleet(client) {
  const vehicles = [];
  let after = "";
  for (let page = 0; page < 50; page += 1) {
    const body = await client.listVehiclesPage({ after, limit: 512 });
    vehicles.push(...(body.data || []));
    after = body.pagination?.endCursor || "";
    if (!body.pagination?.hasNextPage || !after) break;
  }

  const tags = [];
  after = "";
  for (let page = 0; page < 50; page += 1) {
    const body = await client.listTagsPage({ after, limit: 512 });
    tags.push(...(body.data || []));
    after = body.pagination?.endCursor || "";
    if (!body.pagination?.hasNextPage || !after) break;
  }

  const trailers = [];
  after = "";
  for (let page = 0; page < 50; page += 1) {
    const body = await client.listTrailersPage({ after, limit: 512 });
    trailers.push(...(body.data || []));
    after = body.pagination?.endCursor || "";
    if (!body.pagination?.hasNextPage || !after) break;
  }

  const tagged = attachSamsaraTags({ tags, trailers, vehicles });

  const statsByVehicleId = new Map();
  for (let index = 0; index < tagged.vehicles.length; index += 50) {
    const chunk = tagged.vehicles.slice(index, index + 50);
    if (!chunk.length) continue;
    try {
      const statsBody = await client.listVehicleStats({
        vehicleIds: chunk.map((vehicle) => String(vehicle.id)),
        types: STAT_TYPES,
      });
      for (const stat of statsBody.data || []) statsByVehicleId.set(String(stat.id), stat);
    } catch (error) {
      if (isRejectedSamsaraApiCredential(error)) throw error;
      // Vehicle identity sync is still useful when telemetry stats are unavailable.
    }
  }

  const statsByTrailerId = new Map();
  for (let index = 0; index < tagged.trailers.length; index += 50) {
    const chunk = tagged.trailers.slice(index, index + 50);
    if (!chunk.length) continue;
    try {
      const statsBody = await client.listTrailerStats({
        trailerIds: chunk.map((trailer) => String(trailer.id)),
        types: ["gps"],
      });
      for (const stat of statsBody.data || []) statsByTrailerId.set(String(stat.id), stat);
    } catch (error) {
      if (isRejectedSamsaraApiCredential(error)) throw error;
      // Trailer identity sync is still useful when GPS stats are unavailable.
    }
  }

  return { statsByTrailerId, statsByVehicleId, trailers: tagged.trailers, vehicles: tagged.vehicles };
}

async function runSamsaraSync({
  syncType = "manual",
  allowApiTokenFallback = true,
  companyId = DEFAULT_COMPANY_ID,
} = {}) {
  await migrate();
  const run = await createSyncRun("samsara", syncType, companyId);
  let auth = { source: "oauth" };
  try {
    const authenticated = await withSamsaraClient(
      (client) => fetchSamsaraFleet(client),
      { allowApiTokenFallback, companyId },
    );
    auth = authenticated.auth;
    const { statsByTrailerId, statsByVehicleId, trailers, vehicles } = authenticated.result;

    const mappedAssets = [
      ...vehicles.map((vehicle) => mapSamsaraVehicle(vehicle, statsByVehicleId)),
      ...trailers.map((trailer) => mapSamsaraTrailer(trailer, statsByTrailerId)),
    ];
    const decodedByVin = await decodeVinValuesBatch(mappedAssets.map((asset) => asset.vin));
    const mapped = applyVinDecodes(mappedAssets, decodedByVin);
    const changedCount = await upsertVehicles(mapped, companyId);
    // Arrival processing is best effort and cannot turn a successful fleet sync into a failure.
    try {
      const arrivalAssets = mapped.map(asset => {
        const trailer = asset.providerVehicleId.startsWith("trailer:");
        const key = trailer ? asset.providerVehicleId.slice(8) : asset.providerVehicleId;
        const stats = trailer ? statsByTrailerId : statsByVehicleId;
        return { providerVehicleId:asset.providerVehicleId, lastLocation:gpsObservationFromStat(stats.get(key)?.gps) };
      });
      await processSamsaraArrivalObservations({companyId, assets:arrivalAssets});
    } catch (error) {
      console.error("Service arrival processing failed after Samsara sync:", error.message);
    }
    await upsertIntegrationStatus("samsara", {
      status: "connected",
      tokenEnvKey: auth.source === "oauth" ? "SAMSARA_OAUTH" : "SAMSARA_API_TOKEN",
      lastFullSyncAt: new Date().toISOString(),
    }, companyId);
    return finishSyncRun(run.id, {
      status: "completed",
      fetchedCount: mapped.length,
      changedCount,
    });
  } catch (error) {
    await upsertIntegrationStatus("samsara", {
      status: "error",
      tokenEnvKey: auth.source === "oauth" ? "SAMSARA_OAUTH" : "SAMSARA_API_TOKEN",
    }, companyId);
    return finishSyncRun(run.id, {
      status: "failed",
      error: error.message,
    });
  }
}

export async function syncSamsaraVehicles(options = {}) {
  const companyId = options.companyId || DEFAULT_COMPANY_ID;
  if (activeSyncPromises.has(companyId)) return activeSyncPromises.get(companyId);
  const promise = runSamsaraSync({ ...options, companyId }).finally(() => {
    activeSyncPromises.delete(companyId);
  });
  activeSyncPromises.set(companyId, promise);
  return promise;
}
