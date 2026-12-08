import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { query, getPool, closePool } from '../../src/server/db/pool.js';
import { seedInspectionMaintenanceBase } from './inspection-maintenance-fixture.js';
import { listDueVehicleServicePlans } from '../../src/server/modules/service-plans/service-plans.service.js';
import { getServiceArrivalSettings, updateServiceArrivalSettings, getServiceArrivalAlerts } from '../../src/server/modules/service-arrivals/service-arrivals.service.js';
import { saveArrivalSettings, readArrivalSettings, processArrivalObservation, listArrivalAlerts, acknowledgeArrivalAlert } from '../../src/server/db/repositories/service-arrivals.repo.js';
if (process.env.RUN_INSPECTION_MAINTENANCE_INTEGRATION === '1') {
const url=new URL(process.env.DATABASE_URL||''); assert.ok(['127.0.0.1','localhost','[::1]'].includes(url.hostname)); assert.match(url.pathname,/^\/inspection_maintenance_test_[a-f0-9]{32}$/);
try {
 const f=await seedInspectionMaintenanceBase(getPool());

 await query("update assets set provider='samsara', provider_vehicle_id='qa-arrival' where id=$1",[f.assetId]);
 const wo=randomUUID(),plan=randomUUID();
 await query("insert into operational_workorders(id,company_id,location_id,asset_id,serial,status) values($1,$2,$3,$4,$5,'closed')",[wo,f.companyId,f.locationId,f.assetId,`QA-${wo}`]);
 await query(`insert into vehicle_service_plans(id,company_id,asset_id,origin_location_id,origin_workorder_id,work_description,due_policy,created_by_user_id,updated_by_user_id) values($1,$2,$3,$4,$5,'QA arrival service','{"dueDate":"2020-01-01"}',$6,$6)`,[plan,f.companyId,f.assetId,f.locationId,wo,f.officeId]);
 const admin={actor:{id:f.officeId,role:'admin'},companyIds:new Set([f.companyId]),companyRoles:new Map([[f.companyId,'admin']]),locationIds:new Set([f.locationId])};
 await assert.rejects(getServiceArrivalSettings(f.officeContext,{companyId:f.companyId,locationId:f.locationId}));
 await assert.rejects(getServiceArrivalSettings(f.otherTenantContext,{companyId:f.companyId,locationId:f.locationId}));
 await assert.rejects(updateServiceArrivalSettings(f.officeContext,{companyId:f.companyId,locationId:f.locationId,enabled:true}));
 const defaults=await readArrivalSettings(f.companyId,f.locationId); assert.equal(defaults.enabled,false);
 await saveArrivalSettings({companyId:f.companyId,locationId:f.locationId,actorId:f.officeId,enabled:true,latitude:34,longitude:-117,radiusMeters:100,dwellSeconds:60,freshnessSeconds:600});
 assert.equal((await readArrivalSettings(f.companyId,f.locationId)).enabled,true);
 assert.equal(Number((await readArrivalSettings(f.companyId,f.locationId)).latitude),34);
 assert.equal((await query('select count(*)::int n from service_arrival_setting_events where company_id=$1',[f.companyId])).rows[0].n,1);
 const t=new Date(); const obs=seconds=>({lat:34,lng:-117,observedAt:new Date(+t+seconds*1000).toISOString()}); const due=async()=>[{id:plan}];
 await processArrivalObservation({companyId:f.companyId,assetId:f.assetId,observation:obs(0),now:t},due);
 await processArrivalObservation({companyId:f.companyId,assetId:f.assetId,observation:obs(0),now:new Date(+t+60_000)},due);
 assert.equal((await listArrivalAlerts(f.companyId,[f.locationId])).length,0);
 const args={companyId:f.companyId,assetId:f.assetId,observation:obs(60),now:new Date(+t+60_000)};
 await Promise.all([processArrivalObservation(args,due),processArrivalObservation(args,due)]);
 const alerts=await listArrivalAlerts(f.companyId,[f.locationId]); assert.equal(alerts.length,1); assert.equal(alerts[0].kind,'presence'); assert.equal(alerts[0].sourceWorkorderId,wo);
 const cancelled=randomUUID();
 await query("insert into operational_workorders(id,company_id,location_id,asset_id,serial,status,cancelled_at,cancel_reason) values($1,$2,$3,$4,$5,'cancelled',now(),'QA cancellation')",[cancelled,f.companyId,f.locationId,f.assetId,`QA-CANCEL-${cancelled}`]);
 await query("update vehicle_service_plans set state='linked',linked_workorder_id=$2 where id=$1",[plan,cancelled]);
 const access={companies:[{companyId:f.companyId,locations:[{locationId:f.locationId,modules:{workorders:'full'}}]}]};
 assert.equal((await getServiceArrivalAlerts(admin,{companyId:f.companyId},{bootstrap:async()=>access})).length,1,'cancelled linked work becomes due again');
 await query("update vehicle_service_plans set state='open',linked_workorder_id=null where id=$1",[plan]);
 const customer=randomUUID(); await query("insert into customer_directory_customers(id,company_id,name,created_by_user_id,updated_by_user_id) values($1,$2,'QA reassigned customer',$3,$3)",[customer,f.companyId,f.officeId]);
 await query('update assets set customer_account_id=$2 where id=$1',[f.assetId,customer]);
 assert.equal((await listArrivalAlerts(f.companyId,[f.locationId])).length,0);
 assert.equal(await acknowledgeArrivalAlert(f.companyId,[f.locationId],alerts[0].id,f.officeId),false);
 await query('update assets set customer_account_id=null where id=$1',[f.assetId]);
 assert.equal((await listArrivalAlerts(f.otherCompanyId,[f.locationId])).length,0);
 assert.equal(await acknowledgeArrivalAlert(f.otherCompanyId,[f.locationId],alerts[0].id,f.otherOfficeId),false);
 assert.equal(await acknowledgeArrivalAlert(f.companyId,[f.locationId],alerts[0].id,f.officeId),true);
 assert.equal((await listArrivalAlerts(f.companyId,[f.locationId])).length,0);
 await query('delete from service_arrival_states where company_id=$1 and asset_id=$2',[f.companyId,f.assetId]);
 await processArrivalObservation({companyId:f.companyId,assetId:f.assetId,observation:obs(0),now:t},listDueVehicleServicePlans);
 await processArrivalObservation({companyId:f.companyId,assetId:f.assetId,observation:obs(60),now:new Date(+t+60_000)},listDueVehicleServicePlans);
 const otherLocation=randomUUID();
 await query("insert into locations(id,company_id,name) values($1,$2,'QA second shop')",[otherLocation,f.companyId]);
 await query('delete from service_arrival_states where company_id=$1 and asset_id=$2',[f.companyId,f.assetId]);
 await processArrivalObservation({companyId:f.companyId,assetId:f.assetId,observation:obs(100),now:new Date(+t+100_000)},due);
 await saveArrivalSettings({companyId:f.companyId,locationId:otherLocation,actorId:f.officeId,enabled:true,latitude:35,longitude:-117,radiusMeters:100,dwellSeconds:60,freshnessSeconds:600});
 assert.equal((await query('select count(*)::int n from service_arrival_states where company_id=$1 and asset_id=$2',[f.companyId,f.assetId])).rows[0].n,1,'other shop changes preserve current visit');
 // A changed fence must invalidate any old dwell and disabling must hide alerts.
 const setting={companyId:f.companyId,locationId:f.locationId,actorId:f.officeId,enabled:true,latitude:34,longitude:-117,radiusMeters:100,dwellSeconds:60,freshnessSeconds:600};
 await query('delete from service_arrival_states where company_id=$1 and asset_id=$2',[f.companyId,f.assetId]);
 await processArrivalObservation({companyId:f.companyId,assetId:f.assetId,observation:obs(120),now:new Date(+t+120_000)},due);
 await saveArrivalSettings({...setting,radiusMeters:200});
 assert.equal((await query('select count(*)::int n from service_arrival_states where company_id=$1',[f.companyId])).rows[0].n,0,'changed fence clears old candidate');
 assert.equal(await processArrivalObservation({companyId:f.companyId,assetId:f.assetId,observation:obs(180),now:new Date(+t+180_000)},due),null);
 await processArrivalObservation({companyId:f.companyId,assetId:f.assetId,observation:obs(240),now:new Date(+t+240_000)},due);
 assert.equal((await listArrivalAlerts(f.companyId,[f.locationId])).length,1);
 await saveArrivalSettings({...setting,radiusMeters:200,enabled:false});
 assert.equal((await listArrivalAlerts(f.companyId,[f.locationId])).length,0,'disabled shop hides prior alerts');
 assert.equal(await acknowledgeArrivalAlert(f.companyId,[f.locationId],alerts[0].id,f.officeId),false);
 await saveArrivalSettings({...setting,radiusMeters:200,enabled:true});
 assert.equal((await listArrivalAlerts(f.companyId,[f.locationId])).length,0,'reenabling must not resurrect alerts from the old fence');
 await query('update locations set active=false where id=$1',[f.locationId]);
 assert.equal((await listArrivalAlerts(f.companyId,[f.locationId])).length,0,'inactive shop hides alerts');
 assert.equal(await acknowledgeArrivalAlert(f.companyId,[f.locationId],alerts[0].id,f.officeId),false);
 assert.equal(await processArrivalObservation({companyId:f.companyId,assetId:f.assetId,observation:obs(300),now:new Date(+t+300_000)},due),null);
 await query('update locations set active=true where id=$1',[f.locationId]);
 const assertDisabledShopCleared=async label=>{
   assert.equal((await query("select count(*)::int n from service_arrival_states where company_id=$1 and asset_id=$2 and state->>'locationId'=$3",[f.companyId,f.assetId,f.locationId])).rows[0].n,0,label);
   assert.equal((await listArrivalAlerts(f.companyId,[f.locationId])).length,0,label);
 };
 // Exercise both serial orders explicitly; the concurrent pair may take either.
 await processArrivalObservation({companyId:f.companyId,assetId:f.assetId,observation:obs(360),now:new Date(+t+360_000)},due);
 await processArrivalObservation({companyId:f.companyId,assetId:f.assetId,observation:obs(420),now:new Date(+t+420_000)},due);
 await saveArrivalSettings({...setting,radiusMeters:200,enabled:false});
 await assertDisabledShopCleared('observation before disable clears the disabled shop visit');
 await saveArrivalSettings({...setting,radiusMeters:200,enabled:true});
 await processArrivalObservation({companyId:f.companyId,assetId:f.assetId,observation:obs(480),now:new Date(+t+480_000)},due);
 await saveArrivalSettings({...setting,radiusMeters:200,enabled:false});
 await processArrivalObservation({companyId:f.companyId,assetId:f.assetId,observation:obs(540),now:new Date(+t+540_000)},due);
 const outside=(await query('select state from service_arrival_states where company_id=$1 and asset_id=$2',[f.companyId,f.assetId])).rows[0]?.state;
 assert.deepEqual(outside,{phase:'outside',observedAt:obs(540).observedAt},'the other enabled shop retains a valid outside observation');
 await assertDisabledShopCleared('disable before observation cannot restore a disabled shop visit');
 await saveArrivalSettings({...setting,radiusMeters:200,enabled:true});
 await processArrivalObservation({companyId:f.companyId,assetId:f.assetId,observation:obs(600),now:new Date(+t+600_000)},due);
 await Promise.all([
   processArrivalObservation({companyId:f.companyId,assetId:f.assetId,observation:obs(660),now:new Date(+t+660_000)},due),
   saveArrivalSettings({...setting,radiusMeters:200,enabled:false}),
 ]);
 await assertDisabledShopCleared('disable and observation serialize without a disabled shop visit');
 console.log('service arrival disposable database checks passed');
} finally {await closePool();}

} else { console.log('Service arrival database integration skipped; use the disposable runner.'); }
