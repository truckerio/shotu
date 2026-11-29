import test from "node:test";
import assert from "node:assert/strict";
import { saveLocationTaxSetup } from "./location-tax.repo.js";
const input={expectedVersion:2,idempotencyKey:"request-key",customerBilling:true,address:"123 Main"};
function database({version=2,prior=null,fallback}={}) {
  const calls=[];
  const client={async query(sql,args=[]) { calls.push({sql,args});
    if (sql.includes("select * from locations")) return {rows:[{address:"old"}]};
    if (sql.includes("select request_hash,result")) return {rows:prior?[prior]:[]};
    if (sql.includes("select * from location_tax_setups")) return {rows:version?[{version,company_fallback_allowed:fallback}]:[]};
    if (sql.includes("insert into location_tax_setups")) return {rows:[{version:3,customer_billing:true,updated_at:"now"}]};
    return {rows:[]}; },release(){} };
  return {calls,pool:{connect:async()=>client}};
}
test("saves setup and address in one transaction and records audit and request",async()=>{
  const db=database(); const result=await saveLocationTaxSetup("loc","company",input,"actor",db);
  assert.equal(result.version,3); assert.equal(db.calls[0].sql,"begin");
  assert.ok(db.calls.some(call=>call.sql.includes("update locations")));
  assert.ok(db.calls.some(call=>call.sql.includes("insert into location_tax_setup_audit")));
  assert.ok(db.calls.some(call=>call.sql.includes("insert into location_tax_setup_requests")));
  assert.equal(db.calls.at(-1).sql,"commit");
});
test("rejects stale version without writing and rolls back",async()=>{
  const db=database({version:3});
  await assert.rejects(saveLocationTaxSetup("loc","company",input,"actor",db),{statusCode:409,code:"LOCATION_TAX_VERSION_CONFLICT"});
  assert.equal(db.calls.at(-1).sql,"rollback"); assert.ok(!db.calls.some(call=>call.sql.startsWith("update locations")));
});
test("rejects reused idempotency key with different contents",async()=>{
  const db=database({prior:{request_hash:"different",result:{}}});
  await assert.rejects(saveLocationTaxSetup("loc","company",input,"actor",db),{statusCode:409,code:"IDEMPOTENCY_KEY_CONFLICT"});
  assert.equal(db.calls.at(-1).sql,"rollback");
});

test("saving a legacy false flag cannot enable a prohibited company fallback",async()=>{
  const db=database({fallback:false});
  await saveLocationTaxSetup("loc","company",{...input,customerBilling:false,mode:"manual"},"actor",db);
  const insert=db.calls.find(call=>call.sql.includes("insert into location_tax_setups"));
  assert.equal(insert.args[2],true);
  assert.equal(insert.args[5],false);
});
