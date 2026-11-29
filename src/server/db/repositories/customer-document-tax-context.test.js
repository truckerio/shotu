import test from 'node:test';
import assert from 'node:assert/strict';
import {getCustomerDocumentProfileForScope} from './customer-documents.repo.js';
import {locationTaxAddressHash} from '../../modules/location-tax/opentaxrate-provider.js';
import {reviewedRepairRules} from '../../modules/customer-documents/automatic-repair-tax.js';

const address='13220 Central Ave, Chino, CA 91710';
const row={id:'profile',company_id:'company',version:1,auto_location_id:'location',auto_address:address,
  auto_tax_mode:'automatic',auto_customer_billing:true,auto_setup_version:4,auto_provider:'opentaxrate',
  auto_tax_id:'tax',auto_state:'active',auto_components:[{name:'CA',rate:'8.75',compound:false}],
  auto_evidence:{addressHash:locationTaxAddressHash(address),state:'CA',rate:'8.75',rules:reviewedRepairRules('CA'),
    evidence:{effectiveDate:new Date().toISOString().slice(0,10)}}};

test('customer document profile preserves saved location transaction context through the scoped reader',async()=>{
  const profile=await getCustomerDocumentProfileForScope({companyId:'company',locationId:'location'},
    {query:async()=>({rows:[{...row,auto_transaction_context:'ordinary_retail_repair'}]})});
  assert.equal(profile.automaticTax.state,'ready');
  assert.equal(profile.automaticTax.defaultTransactionContext,'ordinary_retail_repair');
  assert.equal(profile.automaticTax.setupVersion,4);
});

test('a location without a saved ordinary-repair context still requires review',async()=>{
  const profile=await getCustomerDocumentProfileForScope({companyId:'company',locationId:'location'},
    {query:async()=>({rows:[row]})});
  assert.equal(profile.automaticTax.defaultTransactionContext,'review_required');
});

test('manual location bindings preserve saved context and setup version through the scoped reader',async()=>{
  const manualRow={...row,auto_tax_mode:'manual',auto_provider:null,auto_evidence:null,
    binding_address:address,auto_transaction_context:'ordinary_retail_repair'};
  const profile=await getCustomerDocumentProfileForScope({companyId:'company',locationId:'location'},
    {query:async()=>({rows:[manualRow]})});
  assert.equal(profile.manualTax.state,'ready');
  assert.equal(profile.manualTax.defaultTransactionContext,'ordinary_retail_repair');
  assert.equal(profile.manualTax.setupVersion,4);
});

test('legacy manual location bindings default to review instead of assuming an ordinary repair',async()=>{
  const manualRow={...row,auto_tax_mode:'manual',auto_provider:null,auto_evidence:null,binding_address:address};
  const profile=await getCustomerDocumentProfileForScope({companyId:'company',locationId:'location'},
    {query:async()=>({rows:[manualRow]})});
  assert.equal(profile.manualTax.defaultTransactionContext,'review_required');
});
