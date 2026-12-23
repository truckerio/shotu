import test from "node:test";
import assert from "node:assert/strict";
import { locationTaxView, listLocationTaxes, saveLocationTax } from "./location-tax.service.js";
const company = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", id="bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const context={actor:{id:"actor"},companyIds:new Set([company]),companyRoles:new Map([[company,"admin"]])};
const row={id,company_id:company,name:"Shop",type:"shop",address:"123 Main",customer_billing:true,version:1,default_transaction_context:"review_required"};
const profile={ id:"p",locationId:id,taxProfileVersionId:"t",taxState:"active",defaultCurrency:"USD",taxCurrency:"USD",lineTaxPolicy:{labor:"exclusive",part:"exclusive",shop_supply:"exclusive",fee:"exclusive",core_charge:"exclusive",credit:"out_of_scope"} };
test("tracked shop remains pending without provider and recognizes only a valid location profile",async()=>{
  assert.equal((await locationTaxView(row,async()=>null)).taxSetup.reason,"provider_not_configured");
  assert.equal((await locationTaxView({...row,address:""},async()=>null)).taxSetup.reason,"address_required");
  assert.equal((await locationTaxView(row,async()=>profile)).taxSetup.status,"ready");
  assert.equal((await locationTaxView(row,async()=>({...profile,locationId:null}))).taxSetup.status,"needs_attention");
  assert.equal((await locationTaxView({...row,customer_billing:false},async()=>profile)).taxSetup.status,"ready");
});
test("tax administration limits scope to company admins and checks location ownership",async()=>{
  const deps={listRows:async()=>[row],getProfile:async()=>null,getLocation:async()=>row,save:async()=>{}};
  assert.equal((await listLocationTaxes(context,company,deps)).length,1);
  await assert.rejects(listLocationTaxes({...context,companyRoles:new Map([[company,"office"]])},company,deps),{statusCode:403});
  await assert.rejects(saveLocationTax(context,id,{expectedVersion:1}, {...deps,getLocation:async()=>null}),{statusCode:404});
  assert.equal((await saveLocationTax(context,id,{expectedVersion:1},deps)).id,id);
});
test("legacy non-shop locations retain valid manual billing readiness including legacy disabled flags",async()=>{
  const legacy={...row,type:"yard",customer_billing:null,version:null};
  assert.equal((await locationTaxView(legacy,async()=>({...profile,locationId:null}))).taxSetup.status,"ready");
  assert.equal((await locationTaxView({...legacy,customer_billing:false,version:1},async()=>profile)).taxSetup.status,"ready");
});

test('preview works with no published commercial profile and labels existing as manual',async()=>{
  const {previewLocationTax}=await import('./location-tax.service.js');
  const profileVersionId='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const result=await previewLocationTax(context,id,{kind:'existing',profileVersionId,expectedVersion:0,defaultTransactionContext:'ordinary_retail_repair'},{
    getLocation:async()=>({...row,address:''}),listRows:async()=>[{...row,address:'',version:0}],getProfile:async()=>null,
    getSavedProfiles:async()=>[{profile_version_id:profileVersionId,name:'Saved tax',currency:'USD',jurisdiction:'Manual',components:[{name:'State',rate:'0',compound:false}],version:1,created_at:new Date().toISOString()}],
  });
  assert.equal(result.profile.mode,'manual');
  assert.equal(result.profile.currency,'USD');
  assert.equal(result.defaultTransactionContext,'ordinary_retail_repair');
  assert.ok(result.capability);
});

test('location tax view exposes the saved transaction context and legacy rows default to review',async()=>{
  assert.equal((await locationTaxView(row,async()=>profile)).taxSetup.defaultTransactionContext,'review_required');
  assert.equal((await locationTaxView({...row,default_transaction_context:'ordinary_retail_repair'},async()=>profile)).taxSetup.defaultTransactionContext,'ordinary_retail_repair');
  assert.equal((await locationTaxView({...row,default_transaction_context:undefined},async()=>profile)).taxSetup.defaultTransactionContext,'review_required');
});

test('blank-address explicit manual binding points to missing commercial setup, not an address',async()=>{
  const bound={...row,address:'',tax_mode:'manual',tax_profile_version_id:'t',tax_state:'active',binding_address:'',address_changed_at:null};
  const deps={getSavedRow:async()=>({tax_profile_version_id:'t',name:'Manual tax',currency:'USD',jurisdiction:'Manual',components:[{name:'State',rate:'5',compound:false}],tax_mode:'manual'})};
  const missing=await locationTaxView(bound,async()=>null,deps);
  assert.equal(missing.taxSetup.reason,'commercial_profile_required');
  assert.equal(missing.saved.validity,'needs_review');
  const archived=await locationTaxView({...bound,tax_state:null},async()=>null,deps);
  assert.equal(archived.taxSetup.reason,'tax_profile_unavailable');
});

test('ZIP preview reuses only the authorized matching complete address and requires missing address details',async()=>{
  const {previewLocationTax}=await import('./location-tax.service.js');
  let lookedUp=[];
  const address='100 Main Street, Test City, CA 90001';
  const deps={getLocation:async()=>({...row,address}),listRows:async()=>[{...row,version:0}],getProfile:async()=>null,
    lookup:async value=>{lookedUp.push(value);return {provider:null,errorReason:'provider_unavailable'};}};
  await assert.rejects(previewLocationTax(context,id,{kind:'automatic',postalCode:'90001',expectedVersion:0},deps),{code:'provider_unavailable'});
  assert.deepEqual(lookedUp,[address]);
  lookedUp=[];
  for (const input of [{postalCode:'10001'},{postalCode:'bad'},{postalCode:''},{postalCode:'90001',address:'Only ZIP 90001'},{postalCode:'90001',address:'100 Main Street, New York, NY 10001'}]) {
    await assert.rejects(previewLocationTax(context,id,{kind:'automatic',expectedVersion:0,...input},deps),{code:'LOCATION_TAX_ADDRESS_REQUIRED'});
  }
  await assert.rejects(previewLocationTax(context,id,{kind:'automatic',postalCode:'90001',expectedVersion:0},{...deps,getLocation:async()=>({...row,address:''})}),{code:'LOCATION_TAX_ADDRESS_REQUIRED'});
  assert.deepEqual(lookedUp,[],'No provider lookup for ZIP-only, invalid ZIP, or mismatched full address');
  await assert.rejects(previewLocationTax({...context,companyRoles:new Map([[company,'office']])},id,{kind:'automatic',postalCode:'90001',expectedVersion:0},deps),{statusCode:404});
});

test('automatic shop preview displays the verified repair policy without adding display fields to activation', async () => {
  const { previewLocationTax, applyLocationTax } = await import('./location-tax.service.js');
  const { locationTaxAddressHash } = await import('./opentaxrate-provider.js');
  const address = '100 Main Street, Phoenix, AZ 85003';
  let applied;
  const deps = {
    getLocation: async () => ({ ...row, address }),
    listRows: async () => [{ ...row, address, version: 0 }],
    getProfile: async () => null,
    lookup: async () => ({
      provider: 'opentaxrate', addressHash: locationTaxAddressHash(address), state: 'AZ',
      evidence: { effectiveDate: new Date().toISOString().slice(0,10) },
      components: [{ name: 'QA', rate: '5', compound: false }],
    }),
    apply: async (_company, _shop, _actor, payload) => { applied = payload; },
  };
  const proposal = await previewLocationTax(context, id, {
    kind: 'automatic', expectedVersion: 0, postalCode: '85003', defaultTransactionContext: 'ordinary_retail_repair',
  }, deps);
  assert.equal(proposal.repairRules?.part.replacement_part, 'taxable');
  assert.equal(proposal.repairRules.labor.ordinary_repair, 'non_taxable');
  assert.equal(proposal.repairRules.part.fee, 'unknown');
  assert.equal(applied, undefined);
  await applyLocationTax(context, id, { capability: proposal.capability, expectedVersion: 0, idempotencyKey: 'qa-display' }, deps);
  assert.ok(applied.rulesVersion);
  assert.ok(!('repairRules' in applied));
  assert.ok(!('repairRules' in applied.result));
});
