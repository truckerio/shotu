import assert from "node:assert/strict";
function q(value){return '"'+value.replaceAll('"','""')+'"';}
const excluded=new Set(["auth_session","auth_verification"]); // Session/expiry housekeeping is not business data.
export async function captureExistingRows(pool) {
 const c=await pool.connect();const tables={};
 try{await c.query("begin isolation level repeatable read read only");
 const schema=(await c.query(`select t.table_name,array_agg(k.column_name::text order by k.ordinal_position) filter(where k.column_name is not null) keys
 from information_schema.tables t left join information_schema.table_constraints tc on tc.table_schema=t.table_schema and tc.table_name=t.table_name and tc.constraint_type='PRIMARY KEY'
 left join information_schema.key_column_usage k on k.constraint_name=tc.constraint_name and k.table_schema=tc.table_schema and k.table_name=tc.table_name
 where t.table_schema='public' and t.table_type='BASE TABLE' group by t.table_name order by t.table_name`)).rows;
 for(const {table_name:name,keys} of schema){if(excluded.has(name))continue;
 if(!keys?.length){
 const rows=(await c.query(`select md5(to_jsonb(t)::text) hash,count(*)::int count from ${q(name)} t group by 1 order by 1`)).rows;
 tables[name]={keys:[],rows};continue;
 }
 const key="jsonb_build_array("+keys.map(k=>"t."+q(k)).join(",")+")::text";
 const rows=(await c.query(`select ${key} key,md5(to_jsonb(t)::text) hash from ${q(name)} t order by ${key}`)).rows;
 tables[name]={keys,rows};
 }
 await c.query("commit");return {capturedAt:new Date().toISOString(),tables};
 }catch(e){await c.query("rollback");throw e;}finally{c.release();}
}
export async function verifyExistingRows(pool,baseline) {
 const c=await pool.connect();const changed=[];let checked=0;
 try{await c.query("begin isolation level repeatable read read only");
 for(const [name,{keys,rows}] of Object.entries(baseline.tables)){
 if(!rows.length)continue;
 if(!keys.length){
 const now=(await c.query(`select md5(to_jsonb(t)::text) hash,count(*)::int count from ${q(name)} t group by 1`)).rows;
 const counts=new Map(now.map(r=>[r.hash,r.count]));
 const differences=rows.filter(r=>(counts.get(r.hash)??0)<r.count);
 if(differences.length)changed.push({table:name,count:differences.length});checked+=rows.reduce((n,r)=>n+r.count,0);continue;
 }
 const key="jsonb_build_array("+keys.map(k=>"t."+q(k)).join(",")+")::text";
 const now=(await c.query(`select ${key} key,md5(to_jsonb(t)::text) hash from ${q(name)} t where ${key}=any($1::text[])`,[rows.map(r=>r.key)])).rows;
 const hashes=new Map(now.map(r=>[r.key,r.hash]));
 const differences=rows.filter(r=>hashes.get(r.key)!==r.hash);
 if(differences.length)changed.push({table:name,count:differences.length});checked+=rows.length;
 }
 await c.query("commit");assert.deepEqual(changed,[],"Pre-existing rows changed: "+JSON.stringify(changed));return {checked,changed};
 }catch(e){await c.query("rollback");throw e;}finally{c.release();}
}

// Check additions too: preserving every old row alone cannot prove tenant isolation.
export async function verifyNewRows(pool,baseline,{companyId,actorIds}) {
 const c=await pool.connect();let checked=0;
 try{await c.query("begin isolation level repeatable read read only");
 const authIds=(await c.query("select auth_user_id from user_profiles where id=any($1::uuid[]) and auth_user_id is not null",[Object.values(actorIds)])).rows.map(r=>r.auth_user_id);
 const fks=(await c.query(`select child.relname child,parent.relname parent,
 array(select a.attname::text from unnest(con.conkey) with ordinality k(n,o) join pg_attribute a on a.attrelid=con.conrelid and a.attnum=k.n order by k.o) child_keys,
 array(select a.attname::text from unnest(con.confkey) with ordinality k(n,o) join pg_attribute a on a.attrelid=con.confrelid and a.attnum=k.n order by k.o) parent_keys
 from pg_constraint con join pg_class child on child.oid=con.conrelid join pg_class parent on parent.oid=con.confrelid join pg_namespace ns on ns.oid=child.relnamespace where con.contype='f' and ns.nspname='public'`)).rows;
 const cache=new Map();
 async function ownership(table,row,depth=0){
  if(Object.hasOwn(row,"company_id"))return row.company_id===companyId?"demo":"foreign";
  if(table==="companies")return row.id===companyId?"demo":"foreign";
  if(table==="user_profiles")return Object.values(actorIds).includes(row.id)?"demo":"foreign";
  if(table==="auth_user")return authIds.includes(row.id)?"demo":"foreign";
  if(table==="auth_account")return authIds.includes(row.user_id)?"demo":"foreign";
  if(depth>5)return "unknown";
  let anchored=false;
  for(const fk of fks.filter(f=>f.child===table)){
   const values=fk.child_keys.map(k=>row[k]);if(values.some(v=>v==null))continue;
   const cacheKey=fk.parent+JSON.stringify(values);let result=cache.get(cacheKey);
   if(!result){
    const parent=(await c.query(`select to_jsonb(t) row from ${q(fk.parent)} t where ${fk.parent_keys.map((k,i)=>q(k)+"=$"+(i+1)).join(" and ")}`,values)).rows[0]?.row;
    result=parent?await ownership(fk.parent,parent,depth+1):"unknown";cache.set(cacheKey,result);
   }
   if(result==="foreign")return "foreign";
   if(result==="demo")anchored=true;
  }
  return anchored?"demo":"unknown";
 }
 for(const [table,{keys,rows}] of Object.entries(baseline.tables)){
  let added;
  if(keys.length){const key="jsonb_build_array("+keys.map(k=>"t."+q(k)).join(",")+")::text";
   added=(await c.query(`select to_jsonb(t) row from ${q(table)} t where not (${key}=any($1::text[]))`,[rows.map(r=>r.key)])).rows;
  }else{added=(await c.query(`select to_jsonb(t) row from ${q(table)} t where not(md5(to_jsonb(t)::text)=any($1::text[]))`,[rows.map(r=>r.hash)])).rows;}
  for(const {row}of added){assert.equal(await ownership(table,row),"demo","New row lacks exclusive demo ownership: "+table);checked++;}
 }
 await c.query("commit");return {checked};
 }catch(e){await c.query("rollback");throw e;}finally{c.release();}
}
