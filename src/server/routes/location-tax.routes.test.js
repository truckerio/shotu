import test from "node:test";
import assert from "node:assert/strict";
import { handleLocationTaxApi } from "./location-tax.routes.js";
const id="bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
async function call(method,path,body,dependencies={}) {
  let response; const helpers={requestContext:dependencies.requestContext || {},readBody:async()=>body,sendJson:(_res,status,data)=>{response={status,data};}};
  const handled=await handleLocationTaxApi({method},{},new URL(path,"http://localhost"),helpers,dependencies);
  return {handled,...response};
}
test('legacy setup route checks ownership and requires preview without reading a mutation body',async()=>{
  const company='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const admin={actor:{id:'actor'},companyIds:new Set([company]),companyRoles:new Map([[company,'admin']])};
  const office={...admin,companyRoles:new Map([[company,'office']])};
  const route=`/api/admin/location-taxes/${id}/setup`;
  let saved=false;
  const deps={requestContext:admin,getLocation:async()=>({id,company_id:company}),saveLocationTax:async()=>{saved=true;}};
  const valid=await call('POST',route,{expectedVersion:1,idempotencyKey:'12345678',customerBilling:true},deps);
  assert.equal(valid.status,409); assert.equal(valid.data.code,'LOCATION_TAX_PREVIEW_REQUIRED'); assert.equal(saved,false);
  assert.equal((await call('POST',route,{address:'New address'},deps)).status,409,'even a legacy body cannot bypass review');
  await assert.rejects(call('POST',route,{}, {...deps,requestContext:office}),{statusCode:404});
  await assert.rejects(call('POST',route,{}, {...deps,requestContext:{}}),{statusCode:401});
  await assert.rejects(call('POST',route,{}, {...deps,getLocation:async()=>null}),{statusCode:404});
  assert.equal((await call('POST','/api/admin/location-taxes/bad/setup',{},deps)).status,400);
  assert.equal((await call('GET','/api/admin/location-taxes?companyId=bad',{},deps)).status,400);
  assert.equal(saved,false);
});

test('saved profile routes validate preview and apply commands',async()=>{
  let calls=[];
  const deps={listLocationTaxProfiles:async(_ctx,locationId)=>{calls.push(['profiles',locationId]);return [{profileVersionId:id}];},
    previewLocationTax:async(_ctx,locationId,input)=>{calls.push(['preview',locationId,input]);return {capability:'token'};},
    applyLocationTax:async(_ctx,locationId,input)=>{calls.push(['apply',locationId,input]);return {id:locationId};}};
  assert.equal((await call('GET',`/api/admin/location-taxes/${id}/profiles`,undefined,deps)).data.profiles[0].profileVersionId,id);
  assert.equal((await call('POST',`/api/admin/location-taxes/${id}/setup/preview`,{kind:'existing',profileVersionId:id,expectedVersion:0,defaultTransactionContext:'ordinary_retail_repair'},deps)).status,200);
  assert.equal(calls.find(item=>item[0]==='preview')[2].defaultTransactionContext,'ordinary_retail_repair');
  assert.equal((await call('POST',`/api/admin/location-taxes/${id}/setup/preview`,{kind:'existing',expectedVersion:0},deps)).status,400);
  assert.equal((await call('POST',`/api/admin/location-taxes/${id}/setup/preview`,{kind:'automatic',profileVersionId:id,expectedVersion:0},deps)).status,400);
  assert.equal((await call('POST',`/api/admin/location-taxes/${id}/setup/preview`,{kind:'existing',profileVersionId:id,expectedVersion:0,defaultTransactionContext:'exempt'},deps)).status,400);
  assert.equal((await call('POST',`/api/admin/location-taxes/${id}/setup/apply`,{capability:'a'.repeat(32),expectedVersion:0,idempotencyKey:'12345678'},deps)).status,200);
  assert.deepEqual(calls.map(item=>item[0]),['profiles','preview','apply']);
});

test('legacy setup POST refuses mutation and requires staged preview',async()=>{
  let saved=false;
  const result=await call('POST',`/api/admin/location-taxes/${id}/setup`,{expectedVersion:1,idempotencyKey:'12345678',address:'Changed'},
    {authorizeLocationTax:async()=>({id}),saveLocationTax:async()=>{saved=true;return {id};}});
  assert.equal(result.status,409);
  assert.equal(result.data.code,'LOCATION_TAX_PREVIEW_REQUIRED');
  assert.equal(saved,false);
});

test('automatic preview accepts a ZIP and rejects malformed or unrelated ZIP input before lookup',async()=>{
  let received;
  const deps={previewLocationTax:async(_context,_id,input)=>{received=input;return {capability:'preview'};}};
  const path=`/api/admin/location-taxes/${id}/setup/preview`;
  assert.equal((await call('POST',path,{kind:'automatic',postalCode:'90001',expectedVersion:0},deps)).status,200);
  assert.equal(received.postalCode,'90001');
  for (const postalCode of ['', '9000','900011','90A01']) {
    assert.equal((await call('POST',path,{kind:'automatic',postalCode,expectedVersion:0},deps)).status,400);
  }
  assert.equal((await call('POST',path,{kind:'existing',postalCode:'90001',profileVersionId:id,expectedVersion:0},deps)).status,400);
});
