import test from 'node:test';
import assert from 'node:assert/strict';
import { withAutomaticTax,automaticBindingState,provisionAutomaticTax } from './automatic-tax-binding.js';
import { locationTaxAddressHash } from './opentaxrate-provider.js';
import { reviewedRepairRules } from '../customer-documents/automatic-repair-tax.js';
import { locationTaxView } from './location-tax.service.js';
const row={id:'site',company_id:'company',name:'Shop',address:'5350 G St, Chino, CA 91710',tax_mode:'automatic',customer_billing:true,provider:'opentaxrate',tax_profile_version_id:'tax',tax_state:'active',tax_components:[{name:'CA',rate:'8.75',compound:false}],automatic_evidence:{addressHash:locationTaxAddressHash('5350 G St, Chino, CA 91710'),state:'CA',rate:'8.75',rules:reviewedRepairRules('CA'),evidence:{effectiveDate:new Date().toISOString().slice(0,10)}}};
test('tax address never silently rewrites published shop identity',()=>{
 const identity={legalName:'Published business',address:'Published legal address'};
 const profile={shopIdentity:identity};
 assert.deepEqual(withAutomaticTax(profile,row).shopIdentity,identity);
 assert.equal(withAutomaticTax(profile,row).taxProfileVersionId,'tax');
});
test('rate alone never claims commercial readiness and billing-disabled scope is explicit',async()=>{
 const result=await locationTaxView(row,async()=>null);
 assert.equal(result.taxSetup.status,'needs_attention');assert.equal(result.taxSetup.reason,'commercial_profile_required');
 assert.equal(result.taxSetup.taxRate,'8.75');
 assert.equal(withAutomaticTax({id:'profile'},{...row,customer_billing:false}).automaticTax.state,'ready');
});
test('expired, changed address and unreviewed state bindings remain unusable',()=>{
 assert.equal(automaticBindingState(row).ready,true);
 assert.equal(automaticBindingState({...row,address:'Elsewhere'}).ready,false);
 assert.equal(automaticBindingState(row,new Date('2099-01-01')).reason,'rate_expired');
 assert.equal(automaticBindingState({...row,automatic_evidence:{...row.automatic_evidence,state:'AZ',rules:null}}).reason,'tax_rules_need_review');
});
test('automatic binding exposes the saved transaction context and defaults legacy rows to review',()=>{
 assert.equal(withAutomaticTax({id:'profile'},{...row,default_transaction_context:'ordinary_retail_repair'}).automaticTax.defaultTransactionContext,'ordinary_retail_repair');
 assert.equal(withAutomaticTax({id:'profile'},row).automaticTax.defaultTransactionContext,'review_required');
});

function provisioningClient({active=true,currency='USD',jurisdiction='CA',components=[{name:'CA',rate:'8.75',compound:false}]}={}) {
 let created=0;
 return {created,get count(){return created;},async query(sql,params=[]){
   if(sql.includes('from inventory_tax_profile_versions v join inventory_tax_profiles p')) {
     const requestedComponents=typeof params[3]==='string' ? JSON.parse(params[3]) : null;
     const same=active && params[2]===jurisdiction && currency==='USD' && JSON.stringify(requestedComponents)===JSON.stringify(components);
     return {rows:same?[{id:'existing-tax'}]:[]};
   }
   if(sql.startsWith('insert into inventory_tax_profiles')) {created+=1;return {rows:[{id:`profile-${created}`}]};}
   if(sql.startsWith('insert into inventory_tax_profile_versions')) return {rows:[{id:`new-tax-${created}`}]};
   if(sql.startsWith('update inventory_tax_profiles')) return {rows:[]};
   assert.fail(`Unexpected provisioning query: ${sql}`);
 }};
}

const verifiedResult=(overrides={})=>({provider:'opentaxrate',addressHash:'verified-address',state:'CA',rate:'8.75',
 components:[{name:'CA',rate:'8.75',compound:false}],evidence:{effectiveDate:'2026-11-28'},...overrides});

test('fresh daily evidence reuses the active immutable tax version when material tax facts are unchanged',async()=>{
 const client=provisioningClient();
 const previous={...verifiedResult({evidence:{effectiveDate:'2026-11-27'}}),rules:reviewedRepairRules('CA'),bindingHash:'yesterday'};
 const result=await provisionAutomaticTax(client,{companyId:'company',locationId:'site',actorId:'actor',
   result:verifiedResult(),currentVersionId:'existing-tax',currentEvidence:previous,locationName:'Shop'});
 assert.equal(result.versionId,'existing-tax');
 assert.equal(result.evidence.evidence.effectiveDate,'2026-11-28');
 assert.notEqual(result.evidence.bindingHash,'yesterday');
 assert.equal(client.count,0);
});

test('material rate, state, address, policy, or active-version changes create a new immutable tax version',async()=>{
 const baseEvidence={...verifiedResult(),rules:reviewedRepairRules('CA'),bindingHash:'current'};
 const cases=[
   {name:'rate',client:provisioningClient(),result:verifiedResult({rate:'9',components:[{name:'CA',rate:'9',compound:false}]})},
   {name:'state',client:provisioningClient(),result:verifiedResult({state:'NY'})},
   {name:'address',client:provisioningClient(),result:verifiedResult({addressHash:'different-address'})},
   {name:'policy',client:provisioningClient(),evidence:{...baseEvidence,rules:{...baseEvidence.rules,policyVersion:'older-policy'}},result:verifiedResult()},
   {name:'archived',client:provisioningClient({active:false}),result:verifiedResult()},
 ];
 for(const scenario of cases) {
   const provisioned=await provisionAutomaticTax(scenario.client,{companyId:'company',locationId:'site',actorId:'actor',
     result:scenario.result,currentVersionId:'existing-tax',currentEvidence:scenario.evidence || baseEvidence,locationName:'Shop'});
   assert.match(provisioned.versionId,/^new-tax-/,scenario.name);
   assert.equal(scenario.client.count,1,scenario.name);
 }
});
