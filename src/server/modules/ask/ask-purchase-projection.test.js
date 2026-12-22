import test from 'node:test';
import assert from 'node:assert/strict';
import { searchPurchaseOrderIdentities } from '../../db/repositories/inventory-purchasing.repo.js';
import { recordSources } from './ask-record-sources.js';

test('scoped purchase identity projects creation date without implying receipt', async()=>{
 const rows=await searchPurchaseOrderIdentities({companyId:'company',locationIds:['shop'],limit:10},{query:async(sql)=>({rows:[{id:'id',number:'PO-1',status:'draft',createdAt:sql.includes('purchase.created_at as "createdAt"') ? new Date('2026-12-02T15:00:00Z') : undefined}]})});
 const source=recordSources.purchase;
 const projected=source.project(rows[0]);
 assert.equal(projected.created,'2026-12-02');
 assert.ok(source.columns.some(column=>column.id==='created' && /created/i.test(column.label)));
 assert.equal(projected.status,'Draft');
});

test('purchase identities expose merchandise amount, currency and unpriced orders separately',()=>{
 const source=recordSources.purchase;
 assert.equal(source.columns.find(c=>c.id==='total')?.format,'money');
 for (const total of ['12.3456','0',null]) {
   const row=source.project({id:'order',status:'ordered',currency:'USD',total});
   assert.equal(row.total,total);
   assert.equal(row.currency,'USD');
 }
});

test('Ask links exact protected supplier originals and never builds a source link for missing files',()=>{
 const run={id:'run',number:'INV-1',locationId:'shop'};
 const project=recordSources.supplier_invoice.project;
 assert.equal(project(run).invoiceLinks,undefined);
 const linked=project({...run,sourceAvailable:true});
 assert.equal(linked.invoiceLinks[0].href,'/api/office/invoice-extractions/run/source');
 assert.match(linked.href,/invoiceRun=run/);
});
