import test from 'node:test';
import assert from 'node:assert/strict';
import { decideArrival } from './arrival-decision.js';
const shops=[{locationId:'a',enabled:true,lat:34,lng:-117,radiusMeters:100,dwellSeconds:60,freshnessSeconds:600}];
const point=(seconds,lat=34)=>({lat,lng:-117,observedAt:new Date(Date.UTC(2026,0,1,0,0,seconds)).toISOString()});
const step=(state,observation,at=observation.observedAt,settings=shops)=>decideArrival(state,observation,settings,new Date(at));
test('distinct observations and dwell confirm bootstrap presence; retries cannot confirm twice',()=>{
 let r=step(null,point(0)); assert.equal(r.state.phase,'candidate'); assert.equal(r.event,null);
 assert.equal(step(r.state,point(0)).event,null); r=step(r.state,point(60)); assert.equal(r.event.kind,'presence');
 assert.equal(step(r.state,point(60)).event,null); assert.equal(step(r.state,point(59)).event,null);
});
test('passing, boundary jitter, exit and reentry yield only one event per visit',()=>{
 let r=step(null,point(0,34.01)); r=step(r.state,point(1)); r=step(r.state,point(20,34.01)); assert.equal(r.event,null);
 r=step(r.state,point(30)); r=step(r.state,point(90)); assert.equal(r.event.kind,'arrival');
 r=step(r.state,point(100,34.00095)); assert.equal(r.state.phase,'inside'); assert.equal(r.event,null);
 r=step(r.state,point(110,34.01)); assert.equal(r.state.phase,'outside'); r=step(r.state,point(120)); r=step(r.state,point(180)); assert.equal(r.event.kind,'arrival');
});
test('stale, future, invalid, disabled or missing observations never end visits',()=>{
 const s=step(step(null,point(0)).state,point(60)).state;
 for(const result of [step(s,point(61),point(1000).observedAt),step(s,point(120),point(60).observedAt),step(s,{lat:null,lng:-117,observedAt:point(120).observedAt}),step(s,point(120),point(120).observedAt,[])]) assert.deepEqual(result,{state:s,event:null});
});
test('overlap chooses nearest normalized distance then stable location id',()=>{
 const both=[{...shops[0],locationId:'b'},{...shops[0],locationId:'a'}];
 assert.equal(step(null,point(0),point(0).observedAt,both).state.locationId,'a');
});

test('a long observation outage restarts confirmation rather than assuming continuous dwell',()=>{
 const first=step(null,point(0)).state; const after=step(first,point(1000));
 assert.equal(after.event,null); assert.equal(after.state.startedAt,point(1000).observedAt);
});

test('candidate must remain inside entry radius for the whole dwell',()=>{
 let r=step(null,point(0));
 r=step(r.state,point(10,34.00095));
 r=step(r.state,point(60));
 assert.equal(r.event,null);
 assert.equal(r.state.phase,'candidate');
 assert.equal(r.state.startedAt,point(60).observedAt);
});

test('GPS observations predating fence configuration cannot start dwell',()=>{
 const setting=[{...shops[0],effectiveAt:point(30).observedAt}];
 assert.deepEqual(step(null,point(0),point(0).observedAt,setting),{state:null,event:null});
 assert.equal(step(null,point(30),point(30).observedAt,setting).state.phase,'candidate');
});
