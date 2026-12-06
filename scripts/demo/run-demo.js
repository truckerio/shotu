import {readFile,writeFile,rename} from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { getPool,closePool } from "../../src/server/db/pool.js";
import { checkDemoTarget,openDemoCheckpoint,assertActualStagingDatabase } from "./demo-scope.js";
import { seedDemoFoundation,DEMO_COMPANY_ID,demoId } from "./foundation.js";
import { seedDemoPurchases,seedDemoStockFollowups } from "./stock-scenarios.js";
import {captureExistingRows,verifyExistingRows,verifyNewRows} from "./preservation.js";
import { enableDemoAccess } from "./demo-access.js";
import { seedDemoServiceScenarios } from "./service-scenarios.js";
export async function runDemo({apply=false,checkpointPath,sourceBasis=[],enableAccess=false}={}) {
 const target=checkDemoTarget(process.env,{apply});
 if(!apply)return {mode:"dry-run",companyId:DEMO_COMPANY_ID,target};
 if(!checkpointPath)throw Error("Private checkpoint path required");
 if(!target.local)assertActualStagingDatabase(process.env);
 const pool=getPool();if(pool.options.connectionString!==process.env.DATABASE_URL)throw Error("Effective pool target differs from validated database");const lock=await pool.connect();let baseline,checkpoint;
 const actors=Object.fromEntries(["admin","office","manager","mechanic","surveillance"].map(r=>[r,demoId("actor:"+r)]));
 try{
  const acquired=(await lock.query("select pg_try_advisory_lock(hashtext($1)) acquired",["staging-full-demo-20261206"])).rows[0].acquired;
  if(!acquired)throw Error("Another demo run is active");
  checkpoint=await openDemoCheckpoint(checkpointPath,target);
  const preservationPath=checkpointPath+".preservation.json";
  try{baseline=JSON.parse(await readFile(preservationPath,"utf8"));if(baseline.databaseFingerprint!==target.databaseFingerprint)throw Error("Foreign preservation baseline");}
  catch(error){if(error.code!=="ENOENT")throw error;
   const existing=(await pool.query("select id from companies where id=$1",[DEMO_COMPANY_ID])).rows;
   if(existing.length)throw Error("Existing demo requires its original preservation baseline");
   baseline={...await captureExistingRows(pool),databaseFingerprint:target.databaseFingerprint};
   await writeFile(preservationPath+".tmp",JSON.stringify(baseline),{mode:0o600});await rename(preservationPath+".tmp",preservationPath);
  }
  const f=await seedDemoFoundation(pool,{step:checkpoint.step,sourceBasis});
  const purchases=await seedDemoPurchases(f);
  const services=await seedDemoServiceScenarios(f);
  const stock=await seedDemoStockFollowups(f,services);
  const access=enableAccess?await enableDemoAccess(f):null;
  return {companyId:f.companyId,purchases,services,stock,access};
 }finally{
  try{if(baseline){const old=await verifyExistingRows(pool,baseline);const added=await verifyNewRows(pool,baseline,{companyId:DEMO_COMPANY_ID,actorIds:actors});checkpoint.state.preservation={old,added,verifiedAt:new Date().toISOString()};await checkpoint.save();}}
  finally{await lock.query("select pg_advisory_unlock(hashtext($1))",["staging-full-demo-20261206"]);lock.release();}
 }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 try{const result=await runDemo({apply:process.argv.includes("--apply"),checkpointPath:process.env.DEMO_CHECKPOINT_PATH,enableAccess:process.argv.includes("--enable-access"),sourceBasis:process.env.DEMO_SOURCE_BASIS_FILE?JSON.parse(await readFile(process.env.DEMO_SOURCE_BASIS_FILE,"utf8")):[]});console.log(JSON.stringify({mode:process.argv.includes("--apply")?"applied":"dry-run",companyId:result.companyId}));}
 finally{await closePool();}
}
