import { AuthError, permissionDenied, resourceNotFound } from '../../auth/errors.js';
import { requireActor } from '../../auth/authorize.js';
import { requireCompanyRole } from '../../auth/company-role.js';
import { productModuleBootstrap } from '../access/product-module-access.service.js';
import { modeAllows } from '../../../../shared/product-modules.js';
import { listDueVehicleServicePlans } from '../service-plans/service-plans.service.js';
import { readArrivalSettings, saveArrivalSettings, processArrivalObservation, arrivalCandidates, listArrivalAlerts, acknowledgeArrivalAlert, hasEnabledArrivalSettings } from '../../db/repositories/service-arrivals.repo.js';

function admin(context,companyId) { const actor=requireActor(context); if(context.sessionMode==='kiosk') throw permissionDenied(); requireCompanyRole(context,companyId,['admin']); return actor; }
export async function getServiceArrivalSettings(context,{companyId,locationId}) { admin(context,companyId); const value=await readArrivalSettings(companyId,locationId); if(!value) throw resourceNotFound('Location'); return value; }
export async function updateServiceArrivalSettings(context,input) {
  const actor=admin(context,input.companyId); const current=await readArrivalSettings(input.companyId,input.locationId); if(!current) throw resourceNotFound('Location');
  if(input.enabled && (input.latitude == null || input.longitude == null || !Number.isFinite(input.latitude) || !Number.isFinite(input.longitude))) throw new AuthError(400,'ARRIVAL_LOCATION_COORDINATES_REQUIRED','Enter valid shop coordinates before enabling arrival alerts.');
  const value=await saveArrivalSettings({...input,actorId:actor.id}); if(!value) throw resourceNotFound('Location'); return value;
}
async function allowedLocations(context,companyId,capability="read",deps={}) {
  requireActor(context); if(context.sessionMode==='kiosk') throw permissionDenied(); requireCompanyRole(context,companyId,['admin','office']);
  const bootstrap=await (deps.bootstrap || productModuleBootstrap)(context);
  return (bootstrap.companies.find(company=>company.companyId===companyId)?.locations || []).filter(location=>modeAllows(location.modules.workorders,capability)).map(location=>location.locationId);
}
export async function getServiceArrivalAlerts(context,{companyId},deps={}) {
  const locationIds=await allowedLocations(context,companyId,"read",deps);
  const writable=await allowedLocations(context,companyId,"write",deps);
  // Re-evaluate canonical due status before applying the public result limit.
  const result=[], dueByVisit=new Map();
  let cursor=null;
  for (;;) {
    const alerts=await (deps.list || listArrivalAlerts)(companyId,locationIds,cursor);
    for(const alert of alerts) {
      const key=JSON.stringify([alert.assetId,alert.visitStartedAt]);
      if(!dueByVisit.has(key)) dueByVisit.set(key,await (deps.due || listDueVehicleServicePlans)({companyId,assetId:alert.assetId,locationIds,visitStartedAt:alert.visitStartedAt}));
      if(dueByVisit.get(key).some(plan=>plan.id===alert.planId)) result.push({...alert,canDismiss:writable.includes(alert.locationId) && writable.includes(alert.originLocationId)});
      if(result.length===100) return result;
    }
    if(alerts.length<100) break;
    const last=alerts.at(-1); cursor={confirmedAt:last.confirmedAt,id:last.id};
  }
  return result;
}
export async function acknowledgeServiceArrival(context,{companyId,alertId},deps={}) {
  const actor=requireActor(context),locationIds=await allowedLocations(context,companyId,"write",deps);
  if(!locationIds.length || !await (deps.ack || acknowledgeArrivalAlert)(companyId,locationIds,alertId,actor.id)) throw resourceNotFound('Arrival');
}
export async function processSamsaraArrivalObservations({companyId,assets,now=new Date()},deps={}) {
  const current=+now;
  const eligible=assets.filter(asset=>{const gps=asset.lastLocation,time=Date.parse(gps?.time);return asset.providerVehicleId && typeof gps?.latitude==='number' && Number.isFinite(gps.latitude) && Math.abs(gps.latitude)<=90 && typeof gps?.longitude==='number' && Number.isFinite(gps.longitude) && Math.abs(gps.longitude)<=180 && Number.isFinite(time) && time<=current+30000 && current-time<=7200000;});
  if(!eligible.length || !await (deps.hasEnabled || hasEnabledArrivalSettings)(companyId)) return;
  const candidates=await (deps.candidates || arrivalCandidates)(companyId,eligible.map(a=>a.providerVehicleId));
  const ids=new Map(candidates.map(a=>[a.providerVehicleId,a.id]));
  for(const asset of eligible) {
    const assetId=ids.get(asset.providerVehicleId); if(!assetId) continue;
    const gps=asset.lastLocation;
    const observation={lat:gps.latitude,lng:gps.longitude,observedAt:gps.time};
    try { await (deps.process || processArrivalObservation)({companyId,assetId,observation,now},listDueVehicleServicePlans); }
    catch(error) { (deps.logError || console.error)("Service arrival observation failed:",error.message); }
  }
}

export function gpsObservationFromStat(raw) {
  const reading=Array.isArray(raw) ? raw.at(-1) : raw;
  const value=reading?.value && typeof reading.value==='object' ? reading.value : reading;
  return {latitude:value?.latitude,longitude:value?.longitude,time:reading?.time || value?.time};
}
