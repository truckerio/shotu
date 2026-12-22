import test from 'node:test';
import assert from 'node:assert/strict';
import { findServiceOrderSource, linkedDirectoryRecord, recordSourceNavigation } from './record-source-navigation.js';
const id = '11111111-1111-4111-8111-111111111111', companyId = '22222222-2222-4222-8222-222222222222';
test('record targets map stable identities to app destinations and invoice PDF actions', () => {
  for (const [kind,key] of [['customer','customerId'],['vehicle','unitId'],['part','partId']]) {
    const link = recordSourceNavigation({kind,id,companyId,locationId:companyId});
    assert.equal(new URL(link.href,'https://test.invalid').searchParams.get(key),id);
    assert.equal(new URL(link.href,'https://test.invalid').searchParams.get('companyId'),companyId);
    assert.ok(!link.href.includes('/api/'));
  }
  assert.deepEqual(recordSourceNavigation({kind:'invoice',id,companyId}),{revisionId:id});
  assert.deepEqual(linkedDirectoryRecord(`?customerId=${id}&companyId=${companyId}`,'customerId'),{id,companyId});
});
test('untrusted target types, IDs and incomplete scope never become app links', () => {
  for (const target of [{kind:'customer',id:'javascript:alert(1)',companyId},{kind:'customer',id},{kind:'script',id,companyId},{kind:'part',id,companyId}]) assert.equal(recordSourceNavigation(target),null);
  assert.equal(linkedDirectoryRecord('?customerId=anything&companyId='+companyId,'customerId'),null);
});

test('unassigned archive links require the same service order in the reauthorized report',()=>{
  const target={kind:'odoo_service_order',id,companyId,assetId:null,archive:true};
  const identity=recordSourceNavigation(target).serviceOrder;
  const result={report:{recordLinks:[{target}]}};
  assert.equal(findServiceOrderSource(result,identity),target);
  assert.equal(findServiceOrderSource(result,{...identity,companyId:id}),undefined);
  assert.equal(recordSourceNavigation({...target,archive:false}),null);
});
