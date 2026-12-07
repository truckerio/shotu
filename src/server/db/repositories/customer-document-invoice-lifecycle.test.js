import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getCustomerDocumentSummaryByWorkorder } from './customer-documents.repo.js';
for (const status of ['voided', 'superseded']) test(`invoice summary preserves ${status} without enabling customer approval`, async () => {
 const summary = await getCustomerDocumentSummaryByWorkorder({ companyId:'c',locationId:'l',workorderId:'w' }, { query:async()=>({rows:[{id:'r',document_id:'d',document_type:'invoice',revision_number:1,response_event_type:status,is_latest:true}]}) });
 assert.equal(summary.invoice.response.status,status);
 assert.equal(summary.invoice.eligibility.canRespond,false);
 assert.equal(summary.invoice.eligibility.canActivate,false);
});
