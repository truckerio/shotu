import test from 'node:test';
import assert from 'node:assert/strict';
import { processAskRun } from './ask-worker.js';

test('worker reauthorizes current owner before interpreting and persists a result with its lease', async () => {
  const calls = [];
  const run = { id: 'run', leaseToken: 'lease', ownerId: 'owner', companyId: 'company', locationIds: ['shop'], text: 'question' };
  await processAskRun(run, {
    currentContext: async (owner) => { calls.push(['context', owner]); return { actor: { id: owner } }; },
    authorize: async (job, context) => { calls.push(['authorize', job.companyId, context.actor.id]); },
    interpret: async () => ({ type: 'answer', text: 'ok', sources: [] }),
    finish: async (...args) => calls.push(['finish', ...args]),
    fail: async () => assert.fail('unexpected failure'),
  });
  assert.deepEqual(calls.map((entry) => entry[0]), ['context', 'authorize', 'context', 'authorize', 'finish']);
  assert.equal(calls[4][1], 'run');
  assert.equal(calls[4][2], 'lease');
});

test('revoked owner never invokes interpretation or publishes a result', async () => {
  let interpreted = false; let failure;
  await processAskRun({ id: 'run', leaseToken: 'lease', ownerId: 'owner' }, {
    currentContext: async () => null,
    authorize: async () => assert.fail('unexpected authorize'),
    interpret: async () => { interpreted = true; },
    finish: async () => assert.fail('unexpected finish'),
    fail: async (...args) => { failure = args; },
  });
  assert.equal(interpreted, false);
  assert.equal(failure[0], 'run');
  assert.equal(failure[1], 'lease');
  assert.equal(failure[2].code, 'ASK_ACCESS_REVOKED');
});


test('provider setup failures give actionable safe guidance without exposing provider secrets', async () => {
  let failure;
  await processAskRun({id:'run',leaseToken:'lease',ownerId:'owner'}, {
    currentContext:async()=>({actor:{id:'owner'}}),authorize:async()=>{},
    interpret:async()=>{throw Object.assign(new Error('private provider details and key must not be shown'),{code:'ASK_PROVIDER_CONFIGURATION'});},
    finish:async()=>assert.fail('unexpected result'),fail:async(...args)=>{failure=args[2];},
  });
  assert.deepEqual(failure,{code:'ASK_PROVIDER_CONFIGURATION',message:'Ask needs an admin to check its setup.'});
});

test('worker persists the answer alongside the original authorized snapshot', async () => {
  const report={title:'Recorded usage',metrics:[{id:'consumed_quantity',value:'12.50',label:'Usage',unit:'gal'}],tables:[],charts:[]};
  let saved;
  await processAskRun({ownerId:'owner',text:'How much did we use?'},{
    currentContext:async()=>({actor:{id:'owner'}}),authorize:async()=>{},
    interpret:async()=>({type:'report',text:report.title,report}),
    finish:async(id,lease,result)=>{saved=result},fail:async()=>assert.fail('unexpected failure')
  });
  assert.match(saved.text,/12\.5.*gal/);
  assert.deepEqual(saved.report,report);
});
