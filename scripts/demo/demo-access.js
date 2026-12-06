import {verifyPassword} from "better-auth/crypto";
import assert from "node:assert/strict";
import {randomBytes} from "node:crypto";
export async function enableDemoAccess(f) {
 const {auth}=await import("../../src/server/auth/auth.js");
 const credentials=await f.step("access:private-credentials",()=>Object.fromEntries(Object.keys(f.actorIds).map(role=>[role,{username:"demoworkflow20261206"+role,email:"demoworkflow20261206"+role+"@example.invalid",password:randomBytes(24).toString("base64url")}])));
 const result={};
 for(const [role,account] of Object.entries(credentials)){
  result[role]=await f.step("access:enable:"+role,async()=>{
   const profile=(await f.pool.query("select id,auth_user_id from user_profiles where id=$1",[f.actorIds[role]])).rows[0];assert.ok(profile);
   const memberships=(await f.pool.query("select company_id from user_company_memberships where user_id=$1",[profile.id])).rows;
   assert.ok(memberships.length===1&&memberships[0].company_id===f.companyId,"Demo profile has foreign access");
   let user=(await f.pool.query("select id,username from auth_user where lower(email)=lower($1)",[account.email])).rows[0];
   if(user){assert.equal(user.username,account.username);const linked=(await f.pool.query("select id from user_profiles where auth_user_id=$1",[user.id])).rows;assert.ok(linked.every(p=>p.id===profile.id),"Demo email belongs to another profile");}
   else{await auth.api.signUpEmail({body:{name:"DEMO "+role,...account,displayUsername:account.username}});user=(await f.pool.query("select id,username from auth_user where email=$1",[account.email])).rows[0];}
   assert.ok(user);
   const credential=(await f.pool.query("select password from auth_account where user_id=$1 and provider_id='credential'",[user.id])).rows[0];
   assert.ok(credential&&await verifyPassword({hash:credential.password,password:account.password}),"Existing auth account does not match private demo credentials");
   assert.ok(!profile.auth_user_id||profile.auth_user_id===user.id,"Demo profile auth mismatch");
   const linked=await f.pool.query("update user_profiles set auth_user_id=$2,contact_email=$3 where id=$1 and (auth_user_id is null or auth_user_id=$2)",[profile.id,user.id,account.email]);
   assert.equal(linked.rowCount,1,"Demo auth profile link failed");
   return {profileId:profile.id,authUserId:user.id,username:account.username};
  });
 }
 return result;
}
