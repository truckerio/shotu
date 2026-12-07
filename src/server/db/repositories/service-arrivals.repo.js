import { getPool, query } from '../pool.js';
import { readServicePlanAsset, listServicePlans } from './service-plans.repo.js';
import { readAssetMileage } from './asset-mileage.repo.js';
import { decideArrival } from '../../modules/service-arrivals/arrival-decision.js';

export async function readArrivalSettings(companyId, locationId, execute = query) {
  const {rows} = await execute(`select location.id "locationId", location.company_id "companyId", location.lat, location.lng,
    coalesce(setting.enabled,false) enabled, setting.latitude, setting.longitude,
    coalesce(setting.radius_meters,150) "radiusMeters", coalesce(setting.dwell_seconds,300) "dwellSeconds",
    coalesce(setting.freshness_seconds,3600) "freshnessSeconds"
    from locations location left join service_arrival_settings setting on setting.company_id=location.company_id and setting.location_id=location.id
    where location.company_id=$1 and location.id=$2 and location.active`, [companyId,locationId]);
  return rows[0] || null;
}
export async function saveArrivalSettings({companyId,locationId,actorId,enabled,latitude,longitude,radiusMeters,dwellSeconds,freshnessSeconds}) {
  const client=await getPool().connect();
  try { await client.query('begin');
    await client.query("select pg_advisory_xact_lock(hashtextextended($1,0))",[`service-arrivals:${companyId}`]);
    const prior=await client.query(`select enabled,latitude,longitude,radius_meters,dwell_seconds,freshness_seconds from service_arrival_settings where company_id=$1 and location_id=$2`,[companyId,locationId]);
    const before=prior.rows[0];
    const changed=!before || before.enabled!==enabled || before.latitude!==latitude || before.longitude!==longitude || before.radius_meters!==radiusMeters || before.dwell_seconds!==dwellSeconds || before.freshness_seconds!==freshnessSeconds;
    const {rows}=await client.query(`insert into service_arrival_settings(company_id,location_id,enabled,latitude,longitude,radius_meters,dwell_seconds,freshness_seconds,updated_by)
      select company_id,id,$3,$8,$9,$4,$5,$6,$7 from locations where company_id=$1 and id=$2 and active
      on conflict(company_id,location_id) do update set enabled=excluded.enabled,latitude=excluded.latitude,longitude=excluded.longitude,radius_meters=excluded.radius_meters,dwell_seconds=excluded.dwell_seconds,freshness_seconds=excluded.freshness_seconds,updated_by=excluded.updated_by,updated_at=case when
        (service_arrival_settings.enabled,service_arrival_settings.latitude,service_arrival_settings.longitude,service_arrival_settings.radius_meters,service_arrival_settings.dwell_seconds,service_arrival_settings.freshness_seconds)
        is distinct from (excluded.enabled,excluded.latitude,excluded.longitude,excluded.radius_meters,excluded.dwell_seconds,excluded.freshness_seconds)
        then now() else service_arrival_settings.updated_at end returning *`,[companyId,locationId,enabled,radiusMeters,dwellSeconds,freshnessSeconds,actorId,latitude,longitude]);
    if(!rows[0]) { await client.query('rollback'); return null; }
    if(changed) await client.query("delete from service_arrival_states where company_id=$1 and state->>'locationId'=$2",[companyId,locationId]);
    await client.query('insert into service_arrival_setting_events(company_id,location_id,actor_id,settings) values($1,$2,$3,$4)',[companyId,locationId,actorId,JSON.stringify(rows[0])]);
    await client.query('commit'); return readArrivalSettings(companyId,locationId);
  } catch(error) { await client.query('rollback'); throw error; } finally { client.release(); }
}

export async function processArrivalObservation({companyId,assetId,observation,now=new Date()}, listDue) {
  const client=await getPool().connect();
  try { await client.query('begin');
    await client.query("select pg_advisory_xact_lock(hashtextextended($1,0))",[`service-arrivals:${companyId}`]);
    // Asset row lock serializes first observations as well as retries.
    const asset=await client.query('select id from assets where company_id=$1 and id=$2 and provider=\'samsara\' for update',[companyId,assetId]);
    if(!asset.rowCount) { await client.query('rollback'); return null; }
    const settings=await client.query(`select setting.location_id "locationId", setting.latitude lat, setting.longitude lng, setting.enabled, setting.radius_meters "radiusMeters", setting.dwell_seconds "dwellSeconds", setting.freshness_seconds "freshnessSeconds", setting.updated_at "effectiveAt" from service_arrival_settings setting join locations location on location.company_id=setting.company_id and location.id=setting.location_id and location.active where setting.company_id=$1 and setting.enabled`,[companyId]);
    const old=await client.query('select state from service_arrival_states where company_id=$1 and asset_id=$2',[companyId,assetId]);
    const result=decideArrival(old.rows[0]?.state || null,observation,settings.rows,now);
    if(result.state === (old.rows[0]?.state || null)) { await client.query('rollback'); return null; }
    if(result.event) {
      const event=result.event;
      const execute=client.query.bind(client);
      const plans=await listDue({companyId,assetId,locationIds:[event.locationId],visitStartedAt:event.visitStartedAt,now},{
        readAsset:scope=>readServicePlanAsset(scope,execute),
        list:scope=>listServicePlans(scope,execute),
        readMileage:(scope,options)=>readAssetMileage(scope,{...options,client}),
      });
      for(const plan of plans) await client.query(`insert into service_arrival_alerts(company_id,asset_id,location_id,plan_id,visit_started_at,confirmed_at,kind) values($1,$2,$3,$4,$5,$6,$7) on conflict do nothing`,[companyId,assetId,event.locationId,plan.id,event.visitStartedAt,event.confirmedAt,event.kind]);
    }
    await client.query(`insert into service_arrival_states(company_id,asset_id,state) values($1,$2,$3) on conflict(company_id,asset_id) do update set state=excluded.state,updated_at=now()`,[companyId,assetId,JSON.stringify(result.state)]);
    await client.query('commit'); return result.event;
  } catch(error) { await client.query('rollback'); throw error; } finally { client.release(); }
}

export async function arrivalCandidates(companyId, providerIds) {
  if(!providerIds.length) return [];
  const {rows}=await query(`select id,provider_vehicle_id "providerVehicleId" from assets where company_id=$1 and provider='samsara' and provider_vehicle_id=any($2::text[])`,[companyId,providerIds]);
  return rows;
}
export async function listArrivalAlerts(companyId, locationIds, cursor = null) {
  if(!locationIds.length) return [];
  const {rows}=await query(`select alert.id,alert.location_id "locationId",alert.asset_id "assetId",alert.plan_id "planId",plan.origin_workorder_id "sourceWorkorderId",plan.origin_location_id "originLocationId",alert.visit_started_at "visitStartedAt",alert.confirmed_at "confirmedAt",alert.kind,alert.acknowledged_at "acknowledgedAt",coalesce(nullif(asset.unit_no,''),asset.name) "unitName",plan.work_description description
    from service_arrival_alerts alert join service_arrival_settings setting on setting.company_id=alert.company_id and setting.location_id=alert.location_id and setting.enabled and alert.created_at>=setting.updated_at join locations location on location.company_id=alert.company_id and location.id=alert.location_id and location.active join assets asset on asset.company_id=alert.company_id and asset.id=alert.asset_id
    join vehicle_service_plans plan on plan.company_id=alert.company_id and plan.id=alert.plan_id and plan.asset_id=asset.id
    where alert.company_id=$1 and alert.location_id=any($2::uuid[]) and alert.acknowledged_at is null and plan.state in ('open','linked')
      and plan.origin_location_id=any($2::uuid[]) and (asset.location_id is null or asset.location_id=any($2::uuid[])) and asset.customer_account_id is not distinct from plan.customer_id
      and ($3::timestamptz is null or (alert.confirmed_at,alert.id)<($3::timestamptz,$4::uuid))
    order by alert.confirmed_at desc, alert.id desc limit 100`,[companyId,locationIds,cursor?.confirmedAt || null,cursor?.id || null]);
  return rows;
}
export async function acknowledgeArrivalAlert(companyId, locationIds, alertId, actorId) {
  if(!locationIds.length) return false;
  const {rowCount}=await query(`update service_arrival_alerts alert set acknowledged_at=coalesce(acknowledged_at,now()), acknowledged_by=coalesce(acknowledged_by,$4)
    from vehicle_service_plans plan, assets asset, service_arrival_settings setting, locations location where setting.company_id=alert.company_id and setting.location_id=alert.location_id and setting.enabled and alert.created_at>=setting.updated_at and location.company_id=alert.company_id and location.id=alert.location_id and location.active and alert.company_id=$1 and alert.location_id=any($2::uuid[]) and alert.id=$3
      and plan.company_id=alert.company_id and plan.id=alert.plan_id and plan.origin_location_id=any($2::uuid[])
      and asset.company_id=alert.company_id and asset.id=alert.asset_id and (asset.location_id is null or asset.location_id=any($2::uuid[])) and asset.customer_account_id is not distinct from plan.customer_id`,[companyId,locationIds,alertId,actorId]);
  return rowCount>0;
}

export async function hasEnabledArrivalSettings(companyId) {
  const {rows}=await query(`select exists(select 1 from service_arrival_settings setting join locations location on location.company_id=setting.company_id and location.id=setting.location_id and location.active where setting.company_id=$1 and setting.enabled) enabled`,[companyId]);
  return rows[0].enabled;
}
