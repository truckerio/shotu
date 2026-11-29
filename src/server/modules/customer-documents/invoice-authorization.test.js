import test from 'node:test';
import assert from 'node:assert/strict';
import { reconcileInvoiceAuthorization } from './invoice-authorization.js';
const actual={sourceEvidence:{id:'job',version:3,pricingFingerprint:'a'.repeat(64)},financialFingerprint:'b'.repeat(64),lines:[]};
test('recorded approval-not-required permits invoice without manufacturing acceptance',async()=>{
 const result=await reconcileInvoiceAuthorization({query:async(sql)=>({rows:sql.includes('from workorder_authorization_events')?[{id:'event',classification:'approval_not_required'}]:[]})},actual,null,{companyId:'tenant',workorderId:'job'});
 assert.equal(result.invoiceEligible,true);assert.equal(result.authorizationBasis,'approval_not_required');assert.equal(result.acceptedEstimateRevisionId,null);
});
test('required or missing authorization never bypasses customer acceptance',async()=>{
 for(const rows of [[],[{id:'event',classification:'required_external_customer'}]]){
 const result=await reconcileInvoiceAuthorization({query:async()=>({rows})},actual,null,{companyId:'tenant',workorderId:'job'});
 assert.equal(result.invoiceEligible,false);assert.equal(result.authorizationBasis,'accepted_estimate');}
});

test('approval-not-required blocks a quiet tax-profile change even without a discount', async () => {
 const current = { ...actual, profileVersionId: 'profile', taxProfileVersionId: 'tax-v2', lines: [
  { type: 'part', description: 'Brake hose', quantity: '2', unit: 'ea', unitPrice: '40' },
 ] };
 const latest = { id: 'estimate-v1', document_id: 'estimate', document_number: 'EST-1', revision_number: 1, snapshot: {
  profileVersionId: 'profile', taxProfileVersionId: 'tax-v1', totals: { discountTotal: '0.00' }, lines: [
   { type: 'part', description: 'Brake hose', quantity: '2', unit: 'ea', unitPrice: '40' },
  ],
 } };
 const client = { query: async (sql) => {
  if (sql.includes('from workorder_authorization_events')) return { rows: [{ id: 'event', classification: 'approval_not_required' }] };
  if (sql.includes('from customer_documents')) return { rows: [latest] };
  return { rows: [] };
 } };
 const result = await reconcileInvoiceAuthorization(client, current, null, { companyId: 'tenant', workorderId: 'job' });
 assert.equal(result.invoiceEligible, false);
 assert.equal(result.requiresRevisedEstimate, true);
 assert.equal(result.status, 'updated_estimate_required');
 assert.equal(result.invoiceEstimate, null);
});

test('approval-not-required keeps the issued quote when its tax-profile ID is unchanged', async () => {
 const current = { ...actual, profileVersionId: 'profile', taxProfileVersionId: 'tax-v1', lines: [
  { type: 'part', description: 'Brake hose', quantity: '2', unit: 'ea', unitPrice: '40', taxCategory: 'replacement_part' },
 ] };
 const latest = { id: 'estimate-v1', document_id: 'estimate', document_number: 'EST-1', revision_number: 1, snapshot: {
  profileVersionId: 'profile', taxProfileVersionId: 'tax-v1', totals: { discountTotal: '0.00' }, lines: [
   { type: 'part', description: 'Brake hose', quantity: '2', unit: 'ea', unitPrice: '40', taxCategory: 'legacy-part' },
  ],
 } };
 const client = { query: async (sql) => {
  if (sql.includes('from workorder_authorization_events')) return { rows: [{ id: 'event', classification: 'approval_not_required' }] };
  if (sql.includes('from customer_documents')) return { rows: [latest] };
  return { rows: [] };
 } };
 const result = await reconcileInvoiceAuthorization(client, current, null, { companyId: 'tenant', workorderId: 'job' });
 assert.equal(result.invoiceEligible, true);
 assert.equal(result.requiresRevisedEstimate, false);
 assert.equal(result.invoiceEstimate.id, 'estimate-v1');
});
