import { createHash, randomUUID } from "node:crypto";
const FIXTURES = new Map([
  ["100 Test Road, Test City, CA 90001", "5"],
  ["200 Test Road, Test City, CA 90001", "7"],
]);
const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
export function localTestProviderEnabled(env = process.env) {
  if (env.QA_LOCATION_TAX_PROVIDER !== "local_fixture") return false;
  let database, auth;
  try { database = new URL(env.DATABASE_URL.replace(/^postgresql\+asyncpg:/, "postgresql:")); auth = new URL(env.BETTER_AUTH_URL); }
  catch { throw new Error("Local test tax provider requires disposable loopback database and local authentication URL."); }
  if (env.NODE_ENV === "production" || !["postgres:","postgresql:"].includes(database.protocol) ||
      !LOOPBACK.has(database.hostname) || !/^\/inspection_maintenance_test_[a-f0-9]{32}$/.test(database.pathname) ||
      !["http:","https:"].includes(auth.protocol) || auth.hostname !== "localhost") {
    throw new Error("Local test tax provider requires a non-production disposable loopback environment.");
  }
  return true;
}
export async function provisionLocalTestTax(client, {companyId, locationId, address, customerBilling, actorId, currentVersionId}, env = process.env) {
  if (!localTestProviderEnabled(env) || !customerBilling || !FIXTURES.has(address)) return null;
  if (currentVersionId) {
    const current = (await client.query(`select version.id from inventory_tax_profile_versions version
      join inventory_tax_profiles profile on profile.company_id=version.company_id and profile.id=version.profile_id
      where version.company_id=$1 and version.id=$2 and profile.current_version_id=version.id and version.state='active'`,[companyId,currentVersionId])).rows[0];
    if (current) return current.id;
  }
  const rate=FIXTURES.get(address);
  const profile=(await client.query("insert into inventory_tax_profiles(company_id) values($1) returning id",[companyId])).rows[0];
  const hash=createHash("sha256").update(JSON.stringify({locationId,address,rate})).digest("hex");
  const version=(await client.query(`insert into inventory_tax_profile_versions
    (company_id,profile_id,version,name,currency,jurisdiction,components,state,reason,created_by,idempotency_key,request_hash)
    values($1,$2,1,'Local test tax','USD','Local test only',$3::jsonb,'active','Local test fixture only',$4,$5,$6) returning id`,
    [companyId,profile.id,JSON.stringify([{name:"Local test tax",rate,compound:false}]),actorId,`local-test-${randomUUID()}`,hash])).rows[0];
  await client.query("update inventory_tax_profiles set current_version_id=$3 where company_id=$1 and id=$2",[companyId,profile.id,version.id]);
  return version.id;
}
