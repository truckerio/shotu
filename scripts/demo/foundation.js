import { createHash } from "node:crypto";
import {normalizePartNumber} from "../../src/server/modules/parts/part.constants.js";
import { permissionsForRole } from "../../src/server/auth/permissions.js";
export const DEMO_COMPANY_ID = "d6e02026-1206-4de0-8000-000000000001";
export const DEMO_SLUG = "demo-shop-workflow-20261206";
export function demoId(key) {
  const hex=createHash("sha256").update(DEMO_SLUG+":"+key).digest("hex").slice(0,32).split("");
  hex[12]="4"; hex[16]="8";
  const s=hex.join(""); return `${s.slice(0,8)}-${s.slice(8,12)}-${s.slice(12,16)}-${s.slice(16,20)}-${s.slice(20)}`;
}
const partDefinitions={
 fuelFilter:["FS19915","Fuel filter","ea","quantity",32,18],
 oilFilter:["LF14000NN","Oil filter","ea","quantity",46,28],
 airFilter:["AIR","Air filter","ea","quantity",75,48],
 oil:["OIL","Engine oil","gal","measured_bulk",16,11.5],
 tire:["TIRE","Commercial tire","ea","serialized",320,240],
 brake:["BRAKE","Brake component","ea","quantity",125,85],
 laborDiagnostic:["PTR001","Diagnostic labor","hr","no_stock",110,55],
 laborGeneral:["PTR005","Full wet service hourly labor","hr","no_stock",125,65],
};
export async function seedDemoFoundation(pool,{step,sourceBasis=[]}) {
 const f={pool,companyId:DEMO_COMPANY_ID,id:demoId,key:k=>demoId(k),step,locations:{},parts:{},assets:{},customers:{},actorIds:{},localLaborProductId:demoId("local-labor")};
 for(const key of ["chino","pomona"]) f.locations[key]={id:demoId("location:"+key),positionId:demoId("position:"+key)};
 for(const role of ["admin","office","manager","mechanic","surveillance"]) f.actorIds[role]=demoId("actor:"+role);
 for(const [key,[sku,description,uomCode,trackingMode,sellingPrice,cost]] of Object.entries(partDefinitions)) f.parts[key]={id:demoId("part:"+key),partNumber:"DEMO-"+sku,description,uomCode,trackingMode,sellingPrice,cost};
 for(const [i,key] of ["truck1","truck2","truck3","truck4","trailer1","trailer2"].entries()) f.assets[key]={id:demoId("asset:"+key),unitNo:"DEMO-"+(key.startsWith("trailer")?"TR-":"")+(101+i)};
 for(const [key,name] of Object.entries({fleetA:"DEMO Valley Freight",fleetB:"DEMO Westline Transport",walkIn:"DEMO Walk-in customer"})) f.customers[key]={id:demoId("customer:"+key),name};
 f.context=(role,locationKey="chino")=>{
  const actualRole=role==="manager"?"office":role;
  const location=f.locations[locationKey]?.id??locationKey;
  if(!Object.values(f.locations).some(l=>l.id===location)) throw Error("Foreign demo location");
  if(!f.actorIds[role]) throw Error("Unknown demo role");
  return {actor:{id:f.actorIds[role],role:actualRole},companyIds:new Set([f.companyId]),companyRoles:new Map([[f.companyId,actualRole]]),locationIds:new Set([location]),permissions:permissionsForRole(actualRole)};
 };
 for(const [role,id] of Object.entries(f.actorIds)){
 const existing=(await pool.query("select id,display_name,auth_user_id,deleted_at,active from user_profiles where id=$1",[id])).rows[0];
 if(!existing)continue;
 const memberships=(await pool.query("select company_id,role from user_company_memberships where user_id=$1",[id])).rows;
 const foreignLocations=(await pool.query("select location_id from user_location_memberships where user_id=$1 and company_id<>$2",[id,f.companyId])).rows;
 if(existing.display_name!=="DEMO "+role||existing.deleted_at||!existing.active||memberships.length!==1||memberships[0].company_id!==f.companyId||memberships[0].role!==(role==="manager"?"office":role)||foreignLocations.length)throw Error("Unexpected existing demo actor identity");
 if(existing.auth_user_id){const auth=(await pool.query("select email from auth_user where id=$1",[existing.auth_user_id])).rows[0];if(auth?.email!=="demoworkflow20261206"+role+"@example.invalid")throw Error("Unexpected demo actor authentication");}
 }
 await step("foundation",async()=>{
  const client=await pool.connect();
  try {await client.query("begin");
   const prior=(await client.query("select id,slug,name from companies where id=$1 or slug=$2",[f.companyId,DEMO_SLUG])).rows;
   if(prior.length && (prior.length!==1||prior[0].id!==f.companyId||prior[0].slug!==DEMO_SLUG||prior[0].name!=="DEMO — Shop workflow")) throw Error("Demo namespace ownership mismatch");
   for(const [table,ids] of Object.entries({locations:Object.values(f.locations).map(x=>x.id),inventory_positions:Object.values(f.locations).map(x=>x.positionId),parts_catalog:Object.values(f.parts).map(x=>x.id),assets:Object.values(f.assets).map(x=>x.id),customer_directory_customers:Object.values(f.customers).map(x=>x.id),local_labor_products:[f.localLaborProductId]})) {
    const foreign=(await client.query(`select id from ${table} where id=any($1::uuid[]) and company_id<>$2`,[ids,f.companyId])).rows;
    if(foreign.length)throw Error("Demo identifier belongs to foreign company: "+table);
   }
   const foreignActors=(await client.query("select user_id from user_company_memberships where user_id=any($1::uuid[]) and company_id<>$2",[Object.values(f.actorIds),f.companyId])).rows;
   if(foreignActors.length)throw Error("Demo actor has foreign membership");
   await client.query("insert into companies(id,slug,name) values($1,$2,'DEMO — Shop workflow') on conflict(id) do nothing",[f.companyId,DEMO_SLUG]);
   for(const [role,id] of Object.entries(f.actorIds)) {
    await client.query("insert into user_profiles(id,display_name) values($1,$2) on conflict(id) do nothing",[id,"DEMO "+role]);
    await client.query("insert into user_company_memberships(user_id,company_id,role) values($1,$2,$3) on conflict do nothing",[id,f.companyId,role==="manager"?"office":role]);
   }
   for(const [key,location] of Object.entries(f.locations)) {
    await client.query("insert into locations(id,company_id,name) values($1,$2,$3) on conflict(id) do nothing",[location.id,f.companyId,"DEMO — "+(key==="chino"?"Chino":"Pomona")+" shop"]);
    for(const id of Object.values(f.actorIds)) await client.query("insert into user_location_memberships(user_id,location_id,company_id) values($1,$2,$3) on conflict do nothing",[id,location.id,f.companyId]);
    await client.query("insert into inventory_positions(id,company_id,location_id,code,name,kind,usage,can_store,is_pickable,created_by) values($1,$2,$3,'DEMO-STOCK','DEMO main stock','area','storage',true,true,$4) on conflict(id) do nothing",[location.positionId,f.companyId,location.id,f.actorIds.admin]);
   }
   for(const part of Object.values(f.parts)) await client.query("insert into parts_catalog(id,company_id,normalized_part_number,part_number,manufacturer,description,uom_code,tracking_mode,tax_category_code,source_provider) values($1,$2,$3,$4,'',$5,$6,$7,$8,'local') on conflict(id) do nothing",[part.id,f.companyId,normalizePartNumber(part.partNumber),part.partNumber,"DEMO ONLY — "+part.description,part.uomCode,part.trackingMode,part.trackingMode==="no_stock"?"ordinary_repair_labor":"replacement_part"]);
   await client.query("insert into local_labor_products(id,company_id,name,normalized_name,code,normalized_code,created_by_user_id,tax_category_code) values($1,$2,'DEMO Preventive maintenance labor','demo preventive maintenance labor','DEMO-PM','demo-pm',$3,'ordinary_repair_labor') on conflict(id) do nothing",[f.localLaborProductId,f.companyId,f.actorIds.admin]);
   for(const [key,customer] of Object.entries(f.customers)) {
    await client.query("insert into customer_directory_customers(id,company_id,name,address,created_by_user_id,updated_by_user_id) values($1,$2,$3,'DEMO ONLY — synthetic address',$4,$4) on conflict(id) do nothing",[customer.id,f.companyId,customer.name,f.actorIds.office]);
    await client.query("insert into customer_directory_contacts(id,company_id,customer_id,name,email,created_by_user_id,updated_by_user_id) values($1,$2,$3,'DEMO Fleet contact',$4,$5,$5) on conflict(id) do nothing",[demoId("contact:"+key),f.companyId,customer.id,key.toLowerCase()+"@example.invalid",f.actorIds.office]);
   }
   for(const [key,asset] of Object.entries(f.assets)) await client.query("insert into assets(id,company_id,location_id,provider,unit_type,unit_no,name) values($1,$2,$3,'manual',$4,$5,$6) on conflict(id) do nothing",[asset.id,f.companyId,f.locations[key==="truck4"?"pomona":"chino"].id,key.startsWith("trailer")?"Trailer":"Truck",asset.unitNo,"DEMO ONLY — "+asset.unitNo]);
   await client.query("commit"); return {companyId:f.companyId,sourceBasis};
  }catch(error){await client.query("rollback");throw error;}finally{client.release();}
 });
 return f;
}
