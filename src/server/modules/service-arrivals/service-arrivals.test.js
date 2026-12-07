import test from 'node:test';
import assert from 'node:assert/strict';
import { gpsObservationFromStat } from './service-arrivals.service.js';
import { handleServiceArrivalsApi } from '../../routes/service-arrivals.routes.js';
test('GPS extraction uses the observation timestamp and ignores vehicle metadata',()=>{
 assert.deepEqual(gpsObservationFromStat([{time:'2026-01-01T00:00:00Z',value:{latitude:34,longitude:-117}}]),{time:'2026-01-01T00:00:00Z',latitude:34,longitude:-117});
 assert.equal(gpsObservationFromStat({latitude:34,longitude:-117}).time,undefined);
});
test('route rejects malformed settings before reaching writer',async()=>{
 let wrote=false; let status;
 const helpers={requestContext:{},readBody:async()=>({companyId:'bad',locationId:'bad',enabled:true,radiusMeters:100,dwellSeconds:60,freshnessSeconds:600}),sendJson:(_r,s)=>{status=s;}};
 const handled=await handleServiceArrivalsApi({method:'PUT'},{},new URL('http://local/api/service-arrivals/settings'),helpers,{updateSettings:async()=>{wrote=true;}});
 assert.equal(handled,true); assert.equal(status,400); assert.equal(wrote,false);
});

test('route accepts legacy database UUIDs for authorized settings requests',async()=>{
 const id='00000000-0000-0000-0000-000000000001'; let received; let status;
 const handled=await handleServiceArrivalsApi({method:'GET'},{},new URL(`http://local/api/service-arrivals/settings?companyId=${id}&locationId=${id}`),{requestContext:{},sendJson:(_r,s)=>{status=s;}},{getSettings:async(_context,input)=>(received=input,{enabled:false})});
 assert.equal(handled,true); assert.equal(status,200); assert.equal(received.companyId,id);
});

test('settings route passes explicit confirmed coordinates and rejects invalid latitude',async()=>{
 const id='00000000-0000-0000-0000-000000000001'; let status, saved;
 const body={companyId:id,locationId:id,enabled:true,latitude:34,longitude:-117,radiusMeters:150,dwellSeconds:300,freshnessSeconds:3600};
 const helpers={requestContext:{},readBody:async()=>body,sendJson:(_r,s)=>{status=s;}};
 const dependencies={updateSettings:async(_context,value)=>(saved=value,value)};
 await handleServiceArrivalsApi({method:'PUT'},{},new URL('http://local/api/service-arrivals/settings'),helpers,dependencies);
 assert.equal(status,200);assert.equal(saved.latitude,34);assert.equal(saved.longitude,-117);
 saved=null;body.latitude=91;
 await handleServiceArrivalsApi({method:'PUT'},{},new URL('http://local/api/service-arrivals/settings'),helpers,dependencies);
 assert.equal(status,400);assert.equal(saved,null);
});

test('disabled company bypasses GPS lookups and missing GPS cannot enter transactions',async()=>{
 const {processSamsaraArrivalObservations}=await import('./service-arrivals.service.js'); let lookups=0,processed=0;
 const deps={hasEnabled:async()=>false,candidates:async()=>{lookups++;return [];},process:async()=>{processed++;}};
 await processSamsaraArrivalObservations({companyId:'c',assets:[{providerVehicleId:'1',lastLocation:{latitude:34,longitude:-117,time:new Date().toISOString()}}]},deps);
 assert.equal(lookups,0);assert.equal(processed,0);
 deps.hasEnabled=async()=>true;deps.candidates=async()=>[{id:'a',providerVehicleId:'1'}];
 await processSamsaraArrivalObservations({companyId:'c',assets:[{providerVehicleId:'1',lastLocation:null}]},deps);
 assert.equal(processed,0);
});

test('one failing GPS observation does not prevent later assets from processing',async()=>{
 const {processSamsaraArrivalObservations}=await import('./service-arrivals.service.js');const seen=[];
 const deps={hasEnabled:async()=>true,candidates:async()=>[{id:'a',providerVehicleId:'1'},{id:'b',providerVehicleId:'2'}],process:async({assetId})=>{seen.push(assetId);if(assetId==='a')throw Error('synthetic failure');},logError:()=>{}};
 const gps={latitude:34,longitude:-117,time:new Date().toISOString()};
 await processSamsaraArrivalObservations({companyId:'c',assets:[{providerVehicleId:'1',lastLocation:gps},{providerVehicleId:'2',lastLocation:gps}]},deps);
 assert.deepEqual(seen,['a','b']);
});

test('read-only staff can see alerts but cannot dismiss without workorder write at both shops',async()=>{
 const {getServiceArrivalAlerts,acknowledgeServiceArrival}=await import('./service-arrivals.service.js');
 const ctx={actor:{id:'u',role:'office'},companyIds:new Set(['c']),companyRoles:new Map([['c','office']])};
 const access={companies:[{companyId:'c',locations:[{locationId:'arrival',modules:{workorders:'read'}},{locationId:'origin',modules:{workorders:'full'}}]}]};
 const deps={bootstrap:async()=>access,list:async()=>[{id:'a',locationId:'arrival',originLocationId:'origin',assetId:'v',planId:'p',visitStartedAt:'2026-01-01'}],due:async()=>[{id:'p'}],ack:async(_company,locationIds)=>{assert.deepEqual(locationIds,['origin']);return false;}};
 assert.equal((await getServiceArrivalAlerts(ctx,{companyId:'c'},deps))[0].canDismiss,false);
 await assert.rejects(acknowledgeServiceArrival(ctx,{companyId:'c',alertId:'a'},deps));
});

test('alert paging finds valid plans beyond the first hundred stale entries',async()=>{
 const {getServiceArrivalAlerts}=await import('./service-arrivals.service.js');
 const ctx={actor:{id:'u',role:'office'},companyIds:new Set(['c']),companyRoles:new Map([['c','office']])};
 const access={companies:[{companyId:'c',locations:[{locationId:'shop',modules:{workorders:'full'}}]}]};
 let calls=0;
 const alert=(id,assetId,planId)=>({id,assetId,planId,locationId:'shop',originLocationId:'shop',visitStartedAt:'2026-01-01',confirmedAt:'2026-02-01'});
 const stale=Array.from({length:100},(_,i)=>alert(`stale-${i}`,'old','old-plan'));
 const deps={bootstrap:async()=>access,list:async(_c,_locations,cursor)=>{calls++;return cursor?[alert('valid','valid','plan')]:stale;},due:async({assetId})=>assetId==='valid'?[{id:'plan'}]:[]};
 const result=await getServiceArrivalAlerts(ctx,{companyId:'c'},deps);
 assert.equal(result.length,1);assert.equal(result[0].id,'valid');assert.equal(calls,2);
});
