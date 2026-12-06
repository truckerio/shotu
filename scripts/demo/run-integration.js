import pg from "pg";import{randomUUID}from"node:crypto";import{spawnSync}from"node:child_process";
if(process.env.PGOPTIONS)throw Error("PGOPTIONS is not permitted for demo tests");
const source=new URL(process.env.DATABASE_URL||"postgresql://"+process.env.USER+"@127.0.0.1:5433/postgres");
if(source.search||source.hash)throw Error("Database URL options and fragments are not permitted");
if(!["127.0.0.1","localhost","[::1]"].includes(source.hostname))throw Error("Demo integration requires local PostgreSQL");
const database="demo_environment_test_"+randomUUID().replaceAll("-","");
const adminUrl=new URL(source);adminUrl.pathname="/postgres";const target=new URL(source);target.pathname="/"+database;
const client=new pg.Client({connectionString:adminUrl.href});await client.connect();
try{
 await client.query(`create database "${database}"`);
 const env={...process.env,DATABASE_URL:target.href,RUN_DEMO_ENVIRONMENT_TEST:"1",INVENTORY_QR_SIGNING_KEY:"ab".repeat(32)};
 for(const args of [["src/server/db/migrate.js"],["src/server/db/migrate.js"],["--test","scripts/demo/environment.integration.test.js"]]){
  const result=spawnSync(process.execPath,args,{env,stdio:"inherit"});if(result.status!==0)throw Error("Demo rehearsal failed: "+args.join(" "));
 }
}finally{await client.query(`drop database if exists "${database}" with(force)`);await client.end();}
