import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rm,stat} from "node:fs/promises";
import {tmpdir} from "node:os";import{join}from"node:path";
import{checkDemoTarget,openDemoCheckpoint,STAGING,assertActualStagingDatabase}from"./demo-scope.js";
test("refuses real local and wrong hosted databases",()=>{
 for(const DATABASE_URL of ["postgresql://localhost/workorders","postgresql://example.com/railway"])
 assert.throws(()=>checkDemoTarget({DATABASE_URL},{apply:true}));
 assert.throws(()=>checkDemoTarget({PGOPTIONS:"-c search_path=other",DATABASE_URL:"postgresql://127.0.0.1/demo_environment_test_"+"a".repeat(32)}));
 assert.equal(checkDemoTarget({DATABASE_URL:"postgresql://127.0.0.1/demo_environment_test_"+"a".repeat(32)}).local,true);
 const env={DATABASE_URL:"postgresql://remote/railway",RAILWAY_PROJECT_ID:STAGING.project,RAILWAY_ENVIRONMENT_ID:STAGING.environment,RAILWAY_SERVICE_ID:STAGING.service,RAILWAY_PUBLIC_DOMAIN:STAGING.host};
 assert.throws(()=>checkDemoTarget(env,{apply:true}));
 assert.equal(checkDemoTarget({...env,DEMO_APPLY:"isolated-demo-20261206"},{apply:true}).local,false);
});
test("private checkpoints replay completed results and retry failed work",async()=>{
 const dir=await mkdtemp(join(tmpdir(),"demo-checkpoint-"));const file=join(dir,"manifest.json");
 try{const c=await openDemoCheckpoint(file,{databaseFingerprint:"test"});let calls=0;
 assert.deepEqual(await c.step("one",async()=>({id:++calls})),{id:1});
 const reopened=await openDemoCheckpoint(file,{databaseFingerprint:"test"});
 assert.deepEqual(await reopened.step("one",()=>{throw Error("must not rerun")}),{id:1});
 await assert.rejects(reopened.step("two",()=>{throw Error("injected crash")}));
 assert.equal(await reopened.step("two",()=>"recovered"),"recovered");
 assert.equal((await stat(file)).mode&0o777,0o600);
 await assert.rejects(openDemoCheckpoint(file,{databaseFingerprint:"foreign"}));
 }finally{await rm(dir,{recursive:true,force:true});}
});

test("hosted target is bound to independently queried Railway staging endpoint",()=>{
 const configured={DATABASE_URL:"postgresql://demo:secret@staging.proxy:5432/railway"};
 const read=()=>({DATABASE_PUBLIC_URL:configured.DATABASE_URL});
 assert.equal(assertActualStagingDatabase(configured,read),true);
 for(const option of ["?host=production.proxy","?port=9999","?options=-csearch_path%3Dother","#fragment"]){
 assert.throws(()=>assertActualStagingDatabase({DATABASE_URL:configured.DATABASE_URL+option},read));
 assert.throws(()=>checkDemoTarget({DATABASE_URL:"postgresql://127.0.0.1/demo_environment_test_"+"a".repeat(32)+option}));
 }
 assert.throws(()=>assertActualStagingDatabase({DATABASE_URL:"postgresql://demo:secret@production.proxy:5432/railway"},read));
});
