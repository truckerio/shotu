import assert from "node:assert/strict";
import test from "node:test";
import { handleCustomerDirectoryApi } from "./customer-directory.routes.js";

test("exact customer validates tenant and record before returning canonical details",async()=>{
  const companyId="11111111-1111-4111-8111-111111111111";
  const customerId="22222222-2222-4222-8222-222222222222";
  const foreign="33333333-3333-4333-8333-333333333333";
  const context={actor:{id:"owner",role:"office"},sessionMode:"standard",
    companyIds:new Set([companyId]),companyRoles:new Map([[companyId,"office"]])};
  const sent=[];
  const request=(company,read)=>handleCustomerDirectoryApi({method:"GET"},{},
    new URL(`http://x/api/customers/${customerId}?companyId=${company}`),
    {requestContext:context,sendJson:(_res,status,body)=>sent.push({status,body})},{recordDependencies:{read}});
  await assert.rejects(request("bad",()=>assert.fail("invalid inputs cannot query")),{statusCode:400});
  await assert.rejects(request(foreign,()=>assert.fail("foreign tenant cannot query")),{statusCode:404});
  await assert.rejects(request(companyId,async()=>null),{statusCode:404});
  const row={id:customerId,companyId,name:"Redwood",contacts:[{name:"Dispatch"}]};
  await request(companyId,async input=>{
    assert.deepEqual(input,{companyId,customerId});
    return row;
  });
  assert.deepEqual(sent,[{status:200,body:{customer:row}}]);
});
