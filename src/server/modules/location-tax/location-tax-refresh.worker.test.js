import test from 'node:test';
import assert from 'node:assert/strict';
import {runLocationTaxRefresh} from './location-tax-refresh.worker.js';
test('server refresh is disabled without provider configuration and uses only selected active administrator scopes',async()=>{
 let queries=0;const calls=[];
 const deps={env:{},migrate:async()=>{},query:async sql=>{queries++;assert.match(sql,/m\.role='admin'/);assert.match(sql,/m\.active/);assert.match(sql,/u\.active/);assert.doesNotMatch(sql,/s\.customer_billing/);return {rows:[{company_id:'company',location_id:'location',actor_id:'admin'}]};},refresh:async input=>calls.push(input)};
 assert.equal(await runLocationTaxRefresh(deps),0);assert.equal(queries,0);
 assert.equal(await runLocationTaxRefresh({...deps,env:{OPENTAXRATE_URL:'http://localhost:8301'}}),1);
 assert.deepEqual(calls,[{companyId:'company',locationId:'location',actorId:'admin'}]);
});
