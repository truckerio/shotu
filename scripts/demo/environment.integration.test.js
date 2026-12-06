import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID}from"node:crypto";
import{mkdtemp,readFile,writeFile,rm}from"node:fs/promises";
import{join}from"node:path";import{tmpdir}from"node:os";
import{checkDemoTarget}from"./demo-scope.js";
import{captureExistingRows,verifyExistingRows,verifyNewRows}from"./preservation.js";
test("complete isolated demo preserves prior rows, documents, stock and resumes",{skip:process.env.RUN_DEMO_ENVIRONMENT_TEST!=="1"},async()=>{
 assert.equal(checkDemoTarget(process.env,{apply:true}).local,true);
 const {getPool,closePool}=await import("../../src/server/db/pool.js");
 const {runDemo}=await import("./run-demo.js");
 const pool=getPool();const dir=await mkdtemp(join(tmpdir(),"complete-demo-"));const checkpointPath=join(dir,"private.json");
 try{
 const sentinel=randomUUID();await pool.query("insert into companies(id,slug,name) values($1,$2,'Existing sentinel')",[sentinel,"sentinel-"+sentinel]);
 const before=await captureExistingRows(pool);
 const result=await runDemo({apply:true,checkpointPath,enableAccess:true});
 const companyId=result.companyId;
 assert.equal(result.services.completed.length,6);
 const statuses=(await pool.query("select status,count(*)::int count from operational_workorders where company_id=$1 group by status",[companyId])).rows;
 assert.equal(statuses.find(r=>r.status==="closed")?.count,8);
 const invoices=(await pool.query("select revision.snapshot from customer_document_revisions revision join customer_documents doc on doc.id=revision.document_id and doc.company_id=revision.company_id where doc.company_id=$1 and doc.document_type='invoice'",[companyId])).rows;
 assert.equal(invoices.length,6);
 assert.ok(invoices.every(r=>Number(r.snapshot.totals.taxTotal)>0||Number(r.snapshot.totals.tax)>0),"Every invoice must show actual saved demo tax");
 const auths=(await pool.query("select classification,count(*)::int count from workorder_authorization_events where company_id=$1 group by classification",[companyId])).rows;
 assert.ok(auths.some(r=>r.classification==="required_external_customer"&&r.count===3));
 assert.ok(auths.some(r=>r.classification==="approval_not_required"&&r.count>=4));
 const stock=(await pool.query("select location_id,quantity_on_hand,quantity_reserved from inventory_items where company_id=$1 and catalog_part_id=$2 order by location_id",[companyId,(await import("./foundation.js")).demoId("part:fuelFilter")])).rows;
 assert.deepEqual(stock.map(r=>Number(r.quantity_on_hand)).sort(),[2,3]);assert.equal(stock.reduce((n,r)=>n+Number(r.quantity_reserved),0),2);
 assert.match((await pool.query("select ownership_evidence from inventory_reuse_cases where company_id=$1 and id=$2",[companyId,result.stock.tire.caseId])).rows[0].ownership_evidence,/^Inventory receipt [a-f0-9-]+ \(local_serialization\)$/);
 assert.equal((await pool.query("select count(*)::int count from inspections where company_id=$1",[companyId])).rows[0].count,3);
 assert.equal((await pool.query("select count(*)::int count from user_company_memberships where user_id=any($1::uuid[]) and company_id<>$2",[Object.values(result.access).map(a=>a.profileId),companyId])).rows[0].count,0);
 const preserved=await verifyExistingRows(pool,before);assert.ok(preserved.checked>0);
 const actorIds=Object.fromEntries(Object.entries(result.access).map(([role,a])=>[role,a.profileId]));
 assert.ok((await verifyNewRows(pool,before,{companyId,actorIds})).checked>0);
 const foreignInsert=randomUUID();await pool.query("insert into companies(id,slug,name) values($1,$2,'Unexpected foreign insert')",[foreignInsert,"foreign-"+foreignInsert]);
 await assert.rejects(verifyNewRows(pool,before,{companyId,actorIds}),/exclusive demo ownership/);
 await pool.query("delete from companies where id=$1",[foreignInsert]);
 assert.deepEqual(await runDemo({apply:true,checkpointPath,enableAccess:true}),result);
 // Simulate a committed command whose external checkpoint was lost.
 const checkpoint=JSON.parse(await readFile(checkpointPath,"utf8"));delete checkpoint.steps["service:completed-2:activate"];
 await writeFile(checkpointPath,JSON.stringify(checkpoint),{mode:0o600});
 assert.deepEqual(await runDemo({apply:true,checkpointPath,enableAccess:true}),result);
 assert.deepEqual(await verifyExistingRows(pool,before),preserved);
 }finally{await closePool();await rm(dir,{recursive:true,force:true});}
});
