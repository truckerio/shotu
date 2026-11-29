import test from 'node:test';
import assert from 'node:assert/strict';
import { saveLocationTax } from '../../modules/location-tax/location-tax.service.js';
const company='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',id='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const context={actor:{id:'actor'},companyIds:new Set([company]),companyRoles:new Map([[company,'admin']])};
test('authorized automatic save looks up full address before persistence and never calls provider across tenants',async()=>{
 const calls=[];const row={id,company_id:company,address:'5350 G St, Chino, CA 91710',version:1,tax_mode:'automatic',customer_billing:true};
 const deps={getLocation:async()=>row,listRows:async()=>[row],getProfile:async()=>null,lookup:async address=>{calls.push(['lookup',address]);return {provider:null,errorReason:'provider_unavailable'};},save:async(...args)=>calls.push(['save',args])};
 await saveLocationTax(context,id,{expectedVersion:1,customerBilling:false,idempotencyKey:'request123'},deps);
 assert.deepEqual(calls.map(c=>c[0]),['lookup','save']);
 calls.length=0;await assert.rejects(saveLocationTax(context,id,{expectedVersion:1},{...deps,getLocation:async()=>({...row,company_id:'other'})}),{statusCode:404});assert.deepEqual(calls,[]);
});

test('automatic refresh renews only an expired binding at the same address and preserves it on lookup failure',async()=>{
 const {refreshAutomaticLocationTax}=await import('./location-tax.repo.js');
 const {locationTaxAddressHash}=await import('../../modules/location-tax/opentaxrate-provider.js');
 const {reviewedRepairRules}=await import('../../modules/customer-documents/automatic-repair-tax.js');
 const address='5350 G St, Chino, CA 91710'; const calls=[];
 let row={id,tax_mode:'manual',version:3,address};
 const result={provider:'opentaxrate',addressHash:locationTaxAddressHash(address),state:'CA',evidence:{effectiveDate:new Date().toISOString().slice(0,10)}};
 let response={provider:null,errorReason:'provider_unavailable'};
 const deps={listRows:async()=>[row],lookup:async value=>{calls.push(['lookup',value]);return response;},save:async(...args)=>calls.push(['save',args])};
 await refreshAutomaticLocationTax({companyId:company,locationId:id,actorId:'actor'},deps);assert.equal(calls.length,0);
 row={...row,tax_mode:'automatic',provider:'opentaxrate',tax_profile_version_id:'version',tax_state:'active',automatic_evidence:{addressHash:locationTaxAddressHash(address),state:'CA',rules:reviewedRepairRules('CA'),evidence:{effectiveDate:'2000-01-01'}}};
 await refreshAutomaticLocationTax({companyId:company,locationId:id,actorId:'actor'},deps);
 assert.deepEqual(calls.map(x=>x[0]),['lookup']);
 response=result; await refreshAutomaticLocationTax({companyId:company,locationId:id,actorId:'actor'},deps);
 assert.deepEqual(calls.map(x=>x[0]),['lookup','lookup','save']);
 assert.equal(calls[2][1][2].expectedVersion,3);
});

test('automatic refresh does not renew when the reviewed policy changed',async()=>{
 const {refreshAutomaticLocationTax}=await import('./location-tax.repo.js');
 const {locationTaxAddressHash}=await import('../../modules/location-tax/opentaxrate-provider.js');
 const address='5350 G St, Chino, CA 91710';let calls=0;
 const row={id,tax_mode:'automatic',provider:'opentaxrate',version:3,address,tax_profile_version_id:'version',tax_state:'active',automatic_evidence:{addressHash:locationTaxAddressHash(address),state:'CA',rules:{policyVersion:'old'},evidence:{effectiveDate:'2000-01-01'}}};
 await refreshAutomaticLocationTax({companyId:company,locationId:id,actorId:'actor'},{listRows:async()=>[row],lookup:async()=>{calls++;},save:async()=>{calls++;}});
 assert.equal(calls,0);
});

test('automatic refresh never looks up or activates a changed address',async()=>{
 const {refreshAutomaticLocationTax}=await import('./location-tax.repo.js');
 let calls=0;
 const row={id,tax_mode:'automatic',version:4,address:'999 New St, Chino, CA 91710',lookup_error:'address_needs_confirmation',updated_at:new Date(0).toISOString()};
 await refreshAutomaticLocationTax({companyId:company,locationId:id,actorId:'actor'},{listRows:async()=>[row],lookup:async()=>{calls++;},save:async()=>{calls++;}});
 assert.equal(calls,0);
});

test('recent failed refresh waits before retrying an otherwise eligible binding',async()=>{
 const {refreshAutomaticLocationTax}=await import('./location-tax.repo.js');
 const {locationTaxAddressHash}=await import('../../modules/location-tax/opentaxrate-provider.js');
 const {reviewedRepairRules}=await import('../../modules/customer-documents/automatic-repair-tax.js');
 const address='5350 G St, Chino, CA 91710';let calls=0;
 const row={id,tax_mode:'automatic',provider:'opentaxrate',version:3,address,tax_profile_version_id:'version',tax_state:'active',lookup_error:'provider_unavailable',updated_at:new Date().toISOString(),automatic_evidence:{addressHash:locationTaxAddressHash(address),state:'CA',rules:reviewedRepairRules('CA'),evidence:{effectiveDate:'2000-01-01'}}};
 const deps={listRows:async()=>[row],lookup:async()=>{calls++;return {errorReason:'provider_unavailable'};},save:async()=>{throw Error('failed lookup must not save');}};
 await refreshAutomaticLocationTax({companyId:company,locationId:id,actorId:'actor'},deps);assert.equal(calls,0);
 row.updated_at=new Date(Date.now()-16*60*1000).toISOString();
 await refreshAutomaticLocationTax({companyId:company,locationId:id,actorId:'actor'},deps);assert.equal(calls,1);
});
