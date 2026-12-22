import assert from 'node:assert/strict';
import test from 'node:test';
import * as presentation from './ask-presentation.service.js';
import { operationalRecordSources } from './ask-operational-record-sources.js';
import { executeAttentionReport } from './ask-attention.service.js';
import { executeAskPurchasePricingPlan } from './ask-purchase-pricing.service.js';

const scope={companyId:'co',company:{name:'Demo'},locationIds:['shop'],locations:[{id:'shop',name:'Shop'}]};
const params=href=>new URL(href,'https://example.org').searchParams;
const record={id:'rid',companyId:'co',locationId:'shop',partId:'part',source:'workorder'};
test('stock links open the exact scoped part, never guess a yard',()=>{
 const link=params(presentation.askPartRecordHref(record,scope,{}));
 assert.equal(link.get('inventorySection'),'stock');
 assert.equal(link.get('companyId'),'co');
 assert.equal(link.get('taskLocation'),'shop');
 assert.equal(link.get('partId'),'part');
 assert.equal(presentation.askPartRecordHref(record,{...scope,locationIds:['shop','second']},{}),undefined);
});
test('low stock rows open the selected shop and part',async()=>{
 const report=await executeAttentionReport({metric:'low_stock',timezone:'UTC'},scope,{query:async()=>({rows:[{id:'part',minimum:2,low:true}]})});
 const link=params(report.tables[0].rows[0].href);
 assert.equal(link.get('partId'),'part');
 assert.equal(link.get('taskLocation'),'shop');
});
for(const [kind,fields] of Object.entries({
 supplier:{inventorySection:'purchases',supplierId:'rid',companyId:'co'},
 serialized_unit:{inventorySection:'stock',serialUnitId:'rid',partId:'part',taskLocation:'shop'},
 fill:{fillEvent:'rid',fillSource:'workorder',fillLocation:'shop',fillPart:'part'}
})) test(kind+' uses the selected identity',()=>{
 const link=params(operationalRecordSources[kind].project(record,scope).href);
 for(const [key,value] of Object.entries(fields)) assert.equal(link.get(key),value);
});
test('direct receipt totals deduplicate links by physical receipt',async()=>{
 const row={receipt_id:'receipt',location_id:'shop',received_at:'2026-12-12',currency:'USD',unit_cost:'12',quantity:'3',uom_code:'ea',part_number:'Part',catalog_part_id:'part'};
 const result=await executeAskPurchasePricingPlan({metric:'direct_received_value',currency:'USD',groupBy:[],period:{from:'2026-12-01',to:'2026-12-31'},timezone:'UTC'},scope,{}, {client:{query:async()=>({rows:[row,row]})}});
 assert.equal(result.recordLinks?.length,1);
 assert.equal(params(result.recordLinks[0].href).get('receiptId'),'receipt');
});
