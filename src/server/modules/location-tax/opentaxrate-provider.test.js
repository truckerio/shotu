import test from 'node:test';
import assert from 'node:assert/strict';
import { lookupLocationTax, locationTaxAddressHash } from './opentaxrate-provider.js';

const address = '5350 G St, Chino, California 91710, USA';
const env = { OPENTAXRATE_URL: 'https://tax.example', OPENTAXRATE_API_KEY: 'secret' };
const payload = { state:'CA', rate:0.0775, source:'CDTFA 2026', match:'map', parts:[{kind:'state',code:'CA',rate:0.06},{kind:'city',name:'Chino',code:'1',rate:0.0175}], taxability:{'service.goods.repair':{status:'conditional'}} };
const response = (body, status=200) => new Response(JSON.stringify(body), {status, headers:{'content-type':'application/json'}});
const censusFor = url => {
 const [street,city,tail]=new URL(url).searchParams.get('address').split(', ');
 const [state,zip]=tail.split(' '); const [number,...words]=street.split(' '); const suffixType=words.pop();
 return {result:{addressMatches:[{matchedAddress:`${street.toUpperCase()}, ${city.toUpperCase()}, ${state}, ${zip}`,addressComponents:{fromAddress:number,streetName:words.join(' '),suffixType,city,state,zip}}]}};
};
const mockFetch = (tax) => async (url,options) => new URL(url).pathname.includes('onelineaddress') ? response(censusFor(url)) : tax(url,options);
const lookup = (body, status=200) => lookupLocationTax(address, {env, fetchImpl:mockFetch(async()=>response(body,status))});

test('sends full parsed address and returns exact percentage components with evidence', async () => {
 let request;
 const result = await lookupLocationTax(address,{env, fetchImpl:mockFetch(async (url, options)=>{request={url:new URL(url),options}; return response(payload)})});
 assert.equal(result.rate,'7.75'); assert.deepEqual(result.components.map(x=>x.rate),['6','1.75']);
 assert.equal(result.state,'CA'); assert.equal(result.evidence.taxability['service.goods.repair'].status,'conditional');
 assert.equal(request.url.pathname,'/v1/rate'); assert.equal(request.url.searchParams.get('state'),'CA'); assert.equal(request.url.searchParams.get('street'),'5350 G St'); assert.equal(request.url.searchParams.get('city'),'Chino'); assert.equal(request.url.searchParams.get('zip'),'91710'); assert.equal(request.url.searchParams.get('code'),'goods.general,service.goods.repair'); assert.match(request.url.searchParams.get('date'),/^\d{4}-\d{2}-\d{2}$/); assert.equal(request.options.headers['x-api-key'],'secret'); assert.equal(request.options.redirect,'error');
 assert.equal(locationTaxAddressHash(address),locationTaxAddressHash(' 5350  G ST, chino, california 91710, usa '));
});

test('rejects missing or incomplete addresses and unsafe configuration',async()=>{
 assert.equal((await lookupLocationTax('',{env})).errorReason,'address_required');
 assert.equal((await lookupLocationTax('91710',{env})).errorReason,'address_needs_confirmation');
 assert.equal((await lookupLocationTax(address,{env:{}})).errorReason,'provider_not_configured');
 assert.equal((await lookupLocationTax(address,{env:{OPENTAXRATE_URL:'http://example.com'}})).errorReason,'provider_not_configured');
});

test('fails closed for provider failures and invalid rates',async()=>{
 assert.equal((await lookup({code:'ADDRESS_NEEDS_CONFIRMATION'},422)).errorReason,'address_needs_confirmation');
 assert.equal((await lookup({code:'UNSUPPORTED_STATE'},422)).errorReason,'tax_rules_need_review');
 assert.equal((await lookup({},500)).errorReason,'provider_unavailable');
 for(const invalid of [{...payload,state:'NV'},{...payload,source:''},{...payload,match:'guess'},{...payload,parts:[]},{...payload,rate:0.09},{...payload,rate:0},{...payload,parts:[{kind:'state',code:'CA',rate:-1}]}]) assert.equal((await lookup(invalid)).errorReason,'tax_rules_need_review');
 assert.equal((await lookupLocationTax(address,{env,fetchImpl:async()=>new Response('{')})).errorReason,'provider_unavailable');
 assert.equal((await lookupLocationTax(address,{env,fetchImpl:async()=>{throw new Error('secret')}})).errorReason,'provider_unavailable');
});

test('accepts a documented zero statewide rate but does not assume Alaska has no local tax',async()=>{
 const zero={state:'OR',rate:0,source:'OR statewide rate',match:'statewide',parts:[{kind:'state',code:'OR',rate:0}]};
 assert.equal((await lookupLocationTax('1 Main St, Portland, OR 97201',{env,fetchImpl:mockFetch(async()=>response(zero))})).rate,'0');
 assert.equal((await lookupLocationTax('1 Main St, Anchorage, AK 99501',{env,fetchImpl:mockFetch(async()=>response({...zero,state:'AK',parts:[{kind:'state',code:'AK',rate:0}]}))})).errorReason,'tax_rules_need_review');
});

test('rejects components that the financial document cannot represent', async () => {
 const six = Array.from({length:6}, (_,i)=>({kind:'district',code:String(i),rate:0.01}));
 assert.equal((await lookup({...payload,rate:0.06,parts:six})).errorReason,'tax_rules_need_review');
 assert.equal((await lookup({...payload,parts:[{kind:'state',name:'X'.repeat(81),code:'CA',rate:0.0775}]})).errorReason,'tax_rules_need_review');
 assert.equal((await lookup({...payload,parts:[{kind:'district',code:'X'.repeat(81),rate:0.0775}]})).errorReason,'tax_rules_need_review');
 assert.equal((await lookup({...payload,rate:0.0775011,parts:[{kind:'state',code:'CA',rate:0.0775011}]})).errorReason,'tax_rules_need_review');
 assert.equal((await lookup({...payload,rate:0.077501,parts:[{kind:'state',code:'CA',rate:0.0775001},{kind:'city',code:'1',rate:0.0000009}]})).errorReason,'tax_rules_need_review');
 const max = await lookup({...payload,rate:0.077501,parts:[{kind:'state',name:'X'.repeat(80),code:'CA',rate:0.077501}]});
 assert.equal(max.rate,'7.7501');
});

test('does not accept a rate when Census returns a different ZIP', async () => {
 const census = {result:{addressMatches:[{matchedAddress:'5350 G ST, CHINO, CA, 91710',addressComponents:{fromAddress:'5350',streetName:'G',suffixType:'ST',city:'CHINO',state:'CA',zip:'91710'}}]}};
 let taxCalled=false;
 const result=await lookupLocationTax('5350 G St, Chino, CA 00000',{env,fetchImpl:async url=>{if(new URL(url).pathname.includes('onelineaddress')) return response(census); taxCalled=true; return response(payload)}});
 assert.equal(result.errorReason,'address_needs_confirmation');
 assert.equal(taxCalled,false);
});

test('requires an unambiguous exact Census address and handles outages', async () => {
 const base={matchedAddress:'5350 G STREET, CHINO, CA, 91710',addressComponents:{streetName:'G',suffixType:'STREET',city:'CHINO',state:'CA',zip:'91710'}};
 const run=async matches=>lookupLocationTax(address,{env,fetchImpl:async url=>new URL(url).pathname.includes('onelineaddress')?response({result:{addressMatches:matches}}):response(payload)});
 const good=await run([base]); assert.equal(good.rate,'7.75'); assert.equal(good.evidence.confirmedAddress,base.matchedAddress); assert.equal(good.evidence.addressQuality,'census_exact_components');
 for(const matches of [[],[base,base],[{...base,matchedAddress:'5351 G ST, CHINO, CA, 91710'}],[{...base,addressComponents:{...base.addressComponents,city:'ONTARIO'}}],[{...base,addressComponents:{...base.addressComponents,zip:'00000'}}]]) assert.equal((await run(matches)).errorReason,'address_needs_confirmation');
 assert.equal((await lookupLocationTax(address,{env,fetchImpl:async()=>response({},500)})).errorReason,'provider_unavailable');
 assert.equal((await lookupLocationTax(address,{env,fetchImpl:async()=>response({})})).errorReason,'provider_unavailable');
 assert.equal((await lookupLocationTax(address,{env:{...env,OPENTAXRATE_ADDRESS_URL:'http://example.com'},fetchImpl:async()=>{throw Error('unexpected')}})).errorReason,'provider_not_configured');
});
