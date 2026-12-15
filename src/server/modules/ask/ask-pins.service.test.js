import test from 'node:test';
import assert from 'node:assert/strict';
import {resolvePinnedDates,pinMetadata} from './ask-pins.service.js';
test('rolling pinned dates use local calendar boundaries and inclusive last thirty days',()=>{
 const now=new Date('2027-01-01T02:00:00Z');
 const resolve=preset=>resolvePinnedDates({kind:'rolling',preset},'America/Los_Angeles',now);
 assert.deepEqual(resolve('this_week'),{from:'2026-12-28',to:'2026-12-31'});
 assert.deepEqual(resolve('last_week'),{from:'2026-12-21',to:'2026-12-27'});
 assert.deepEqual(resolve('this_month'),{from:'2026-12-01',to:'2026-12-31'});
 assert.deepEqual(resolve('last_month'),{from:'2026-11-01',to:'2026-11-30'});
 assert.deepEqual(resolve('last_30_days'),{from:'2026-12-02',to:'2026-12-31'});
 assert.deepEqual(resolvePinnedDates({kind:'fixed',period:{from:'2024-02-29',to:'2024-03-01'}},'UTC',now),{from:'2024-02-29',to:'2024-03-01'});
 assert.throws(()=>resolvePinnedDates({kind:'fixed',period:{from:'2026-02-30',to:'2026-03-01'}},'UTC',now));
});
test('rolling previous month includes leap day',()=>{
 assert.deepEqual(resolvePinnedDates({kind:'rolling',preset:'last_month'},'America/Los_Angeles',new Date('2024-03-01T20:00:00Z')),{from:'2024-02-01',to:'2024-02-29'});
});
test('last thirty days remain thirty local calendar dates across both DST transitions',()=>{
 for(const [now,expected] of [
  ['2026-03-20T19:00:00Z',{from:'2026-02-19',to:'2026-03-20'}],
  ['2026-11-15T20:00:00Z',{from:'2026-10-17',to:'2026-11-15'}],
 ]) {
  const period=resolvePinnedDates({kind:'rolling',preset:'last_30_days'},'America/Los_Angeles',new Date(now));
  assert.deepEqual(period,expected);
  assert.equal((Date.parse(period.to)-Date.parse(period.from))/86400000+1,30);
 }
});
test('week rollover follows local Sunday and Monday rather than the UTC date',()=>{
 const sunday=new Date('2026-03-09T06:30:00Z'); // Sunday 23:30 after the spring clock change.
 const monday=new Date('2026-03-09T07:30:00Z'); // Monday 00:30 in the same zone.
 const resolve=(preset,now)=>resolvePinnedDates({kind:'rolling',preset},'America/Los_Angeles',now);
 assert.deepEqual(resolve('this_week',sunday),{from:'2026-03-02',to:'2026-03-08'});
 assert.deepEqual(resolve('last_week',sunday),{from:'2026-02-23',to:'2026-03-01'});
 assert.deepEqual(resolve('this_week',monday),{from:'2026-03-09',to:'2026-03-09'});
 assert.deepEqual(resolve('last_week',monday),{from:'2026-03-02',to:'2026-03-08'});
});

test('pin metadata identifies its source report without exposing the execution plan or owner',()=>{
 const row={id:'pin',name:'Monthly',company_id:'company',source_run_id:'source-run',owner_id:'private-owner',execution_conversation_id:'hidden-chat',date_policy:{kind:'rolling',preset:'this_month'},plan:{timezone:'UTC',period:{from:'2026-12-01',to:'2026-12-15'},locationIds:['private-shop']},updated_at:'now'};
 const metadata=pinMetadata(row);
 assert.equal(metadata.sourceRunId,'source-run');
 assert.equal(metadata.owner_id,undefined);
 assert.equal(metadata.plan,undefined);
 assert.equal(metadata.execution_conversation_id,undefined);
});
