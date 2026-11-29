import test from "node:test";
import assert from "node:assert/strict";
import { localTestProviderEnabled, provisionLocalTestTax } from "./local-test-tax-provider.js";
const valid={ QA_LOCATION_TAX_PROVIDER:"local_fixture",NODE_ENV:"test",DATABASE_URL:`postgresql://localhost/inspection_maintenance_test_${"a".repeat(32)}`,BETTER_AUTH_URL:"http://localhost:3000" };
test("local tax fixture refuses production, remote and non-disposable environments",()=>{
  assert.equal(localTestProviderEnabled({}),false);
  assert.equal(localTestProviderEnabled(valid),true);
  for (const patch of [{NODE_ENV:"production"},{DATABASE_URL:"postgresql://remote/inspection_maintenance_test_"+"a".repeat(32)},{DATABASE_URL:"postgresql://localhost/real"},{BETTER_AUTH_URL:"https://remote.example"},{BETTER_AUTH_URL:"http://127.0.0.1:3000"}]) {
    assert.throws(()=>localTestProviderEnabled({...valid,...patch}));
  }
});
test("unmatched address and disabled billing never provision tax",async()=>{
  const client={query:()=>{throw Error("unexpected query");}};
  assert.equal(await provisionLocalTestTax(client,{address:"other",customerBilling:true},valid),null);
  assert.equal(await provisionLocalTestTax(client,{address:"100 Test Road, Test City, CA 90001",customerBilling:false},valid),null);
});
test("local fixture accepts the supported asyncpg database URL form only",()=>{
  assert.equal(localTestProviderEnabled({...valid,DATABASE_URL:valid.DATABASE_URL.replace("postgresql:","postgresql+asyncpg:")}),true);
  assert.throws(()=>localTestProviderEnabled({...valid,DATABASE_URL:valid.DATABASE_URL.replace("postgresql:","mysql:")}));
});
