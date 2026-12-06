import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile, chmod } from "node:fs/promises";
import { dirname, resolve } from "node:path";
export const STAGING={project:"88693bd1-3961-4b7e-843e-b42b2db522bb",environment:"0892b27a-cd21-4be0-a996-3f26abdf8b58",service:"c00a8cb4-11fa-4562-aae5-5138723ea18f",host:"junior-staging.up.railway.app"};
export function checkDemoTarget(env,{apply=false}={}) {
 if(env.PGOPTIONS)throw Error("PGOPTIONS is not permitted for demo setup");
 const u=new URL(env.DATABASE_URL);
 if(u.search||u.hash)throw Error("Database URL options and fragments are not permitted");
 if(!["postgres:","postgresql:"].includes(u.protocol)) throw Error("PostgreSQL required");
 const local=["127.0.0.1","localhost","[::1]"].includes(u.hostname);
 if(local) {
  if(!/^\/demo_environment_test_[a-f0-9]{32}$/.test(u.pathname)) throw Error("Disposable demo test database required");
 } else {
  if(env.RAILWAY_PROJECT_ID!==STAGING.project||env.RAILWAY_ENVIRONMENT_ID!==STAGING.environment||env.RAILWAY_SERVICE_ID!==STAGING.service||env.RAILWAY_PUBLIC_DOMAIN!==STAGING.host) throw Error("Exact staging app identity required");
  if(apply&&env.DEMO_APPLY!=="isolated-demo-20261206") throw Error("Explicit demo staging apply marker required");
 }
 return {local,apply,databaseFingerprint:createHash("sha256").update(u.host+u.pathname).digest("hex")};
}
export async function openDemoCheckpoint(path,target) {
 const file=resolve(path);
 await mkdir(dirname(file),{recursive:true,mode:0o700});
 let state;
 try{state=JSON.parse(await readFile(file,"utf8"));}catch(e){if(e.code!=="ENOENT")throw e;}
 if(state&&(state.schema!==1||state.databaseFingerprint!==target.databaseFingerprint)) throw Error("Checkpoint belongs to another database");
 state??={schema:1,databaseFingerprint:target.databaseFingerprint,createdAt:new Date().toISOString(),steps:{}};
 const save=async()=>{const temp=file+".tmp";await writeFile(temp,JSON.stringify(state,null,2),{mode:0o600});await chmod(temp,0o600);await rename(temp,file);};
 return {state,save,async step(name,callback){
  if(state.steps[name]?.status==="completed")return state.steps[name].result;
  state.steps[name]={status:"running",startedAt:new Date().toISOString()};await save();
  try{const result=await callback();state.steps[name]={status:"completed",result:result??null,completedAt:new Date().toISOString()};await save();return result;}
  catch(error){state.steps[name]={status:"failed",message:error.message};await save();throw error;}
 }};
}

export function assertActualStagingDatabase(env,readVariables=()=>JSON.parse(execFileSync("railway",["variables","--project",STAGING.project,"--environment",STAGING.environment,"--service","ba48f51a-45d4-487f-8b24-4c01993d32fc","--json"],{encoding:"utf8",stdio:["ignore","pipe","pipe"]}))) {
 const actual=new URL(readVariables().DATABASE_PUBLIC_URL);
 const target=new URL(env.DATABASE_URL);
 if(actual.search||actual.hash||target.search||target.hash)throw Error("Database URL options and fragments are not permitted");
 if(actual.protocol!==target.protocol||actual.host!==target.host||actual.pathname!==target.pathname||actual.username!==target.username)throw Error("Configured database is not Railway's independently resolved staging database");
 return true;
}
