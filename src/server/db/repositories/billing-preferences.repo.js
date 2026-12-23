import { createHash } from "node:crypto";
import { getPool } from "../pool.js";
import { AuthError, resourceNotFound } from "../../auth/errors.js";

const digest = data => createHash("sha256").update(JSON.stringify(data)).digest("hex");
const conflict = () => new AuthError(409, "BILLING_PREFERENCES_CHANGED", "Pricing or preferences changed. Reload to review the current values.");

// Exclude any existing rate (even explicit unknown) and catalog-backed labor.
// One-time fills only create version 1. All later changes use normal pricing tools.
async function eligible(client, companyId) {
  const { rows: [scope] } = await client.query(`select
    array(select id from locations where company_id=$1 and active order by id) as shops,
    array(select p.id from local_labor_products p where p.company_id=$1 and p.active and p.uom_code='hr'
      and not exists (select from labor_rate_versions r where r.company_id=$1
        and r.labor_product_id=p.id and r.price_kind='selling_price')
      and not exists (select from parts_catalog c where c.company_id=$1 and c.uom_code=p.uom_code
        and btrim(p.code)<>'' and lower(btrim(c.part_number))=lower(btrim(p.code)))
      order by p.id) as labor,
    array(select c.id from parts_catalog c where c.company_id=$1
      and c.tracking_mode in ('quantity','serialized','measured_bulk') and c.uom_code <> 'hr'
      and not exists (select from inventory_part_selling_policy_versions s where s.company_id=$1 and s.catalog_part_id=c.id)
      and not exists (select from inventory_part_price_versions p where p.company_id=$1 and p.catalog_part_id=c.id and p.price_kind='selling')
      order by c.id) as parts`, [companyId]);
  return { ...scope, token: digest([companyId,scope]) };
}
export async function readPreferences(companyId) {
  const pool = getPool();
  const { rows: [saved] } = await pool.query("select preferences,version from business_billing_preferences where company_id=$1 order by version desc limit 1", [companyId]);
  const scope = await eligible(pool,companyId);
  const { rows: [defaults] } = await pool.query(`select v.authorization_text as "authorizationText",
    v.document_terms->>'invoice' as "invoiceTerms" from customer_document_profiles c
    join customer_document_profile_versions v on v.company_id=c.company_id and v.id=c.current_version_id
    where c.company_id=$1 and c.location_id is null`,[companyId]);
  return { preferences: saved ? {...saved.preferences,version:saved.version} : null, defaults:defaults || {},
    eligible: {labor:scope.labor.length, parts:scope.parts.length, shops:scope.shops.length, token:scope.token} };
}

async function fillPrices(client, scope, preferences, companyId, actorId, hash) {
  let parts = 0, labor = 0;
  const args = [companyId,actorId,hash];
  if (preferences.partsPricing === "markup" && scope.parts.length) {
    const result = await client.query(`insert into inventory_part_selling_policy_versions
      (company_id,created_by,request_hash,catalog_part_id,version,method,value,reason,idempotency_key)
      select $1,$2,$3,id,1,'markup_percent',$4,'Business setup · missing stock prices',
        'setup-part-'||id::text from unnest($5::uuid[]) as ids(id)`,
    [...args,preferences.markupPercent,scope.parts]);
    parts = result.rowCount;
  }
  const rates = scope.shops.map(id => ({ shop:id, amount: preferences.locationLaborRates[id] || preferences.laborRate })).filter(row=>row.amount);
  if (rates.length && scope.labor.length) {
    const result = await client.query(`insert into labor_rate_versions
      (company_id,created_by,request_hash,labor_product_id,location_id,price_kind,version,amount,currency,reason,idempotency_key)
      select $1,$2,$3,id,shop,'selling_price',1,amount,'USD','Business setup · missing hourly rates',
        'setup-labor-'||id::text||'-'||shop::text from unnest($4::uuid[]) as ids(id)
        cross join jsonb_to_recordset($5::jsonb) as rates(shop uuid,amount numeric)`,
    [...args,scope.labor,JSON.stringify(rates)]);
    labor = result.rowCount;
  }
  return { parts,labor };
}

export async function savePreferences(input, actorId) {
  const {companyId,idempotencyKey,expectedVersion,fillMissing,...preferences} = input;
  const hash = digest(input);
  const client = await getPool().connect();
  try {
    await client.query("begin");
    await client.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`billing-preferences:${companyId}`]);
    const {rows:[prior]} = await client.query("select * from business_billing_preferences where company_id=$1 and actor_id=$2 and idempotency_key=$3", [companyId,actorId,idempotencyKey]);
    if (prior) {
      if (hash !== prior.request_hash) throw conflict();
      await client.query("commit");
      return {preferences:{...prior.preferences,version:prior.version},applied:prior.applied};
    }
    const {rows:[current]} = await client.query("select version from business_billing_preferences where company_id=$1 order by version desc limit 1",[companyId]);
    if ((current?.version || 0) !== expectedVersion) throw conflict();
    if (fillMissing) {
      // Recheck exactly the reviewed set while concurrent catalog edits are excluded.
      await client.query("set local lock_timeout='2s'");
      const reviewed = await eligible(client, companyId);
      if (reviewed.token !== fillMissing) throw conflict();
      // FK inserts take a key-share lock on these products. Scope locks to
      // the reviewed company and products only, never other tenants.
      if (preferences.partsPricing === "markup") {
        await client.query("select id from parts_catalog where company_id=$1 and id=any($2::uuid[]) order by id for update", [companyId,reviewed.parts]);
      }
      if (preferences.laborRate || Object.keys(preferences.locationLaborRates).length) {
        await client.query("select id from locations where company_id=$1 and active order by id for update",[companyId]);
        await client.query("select id from local_labor_products where company_id=$1 and id=any($2::uuid[]) order by id for update",[companyId,reviewed.labor]);
      }
    }
    const scope = await eligible(client,companyId);
    if (Object.keys(preferences.locationLaborRates).some(id=>!scope.shops.includes(id))) throw resourceNotFound("Shop");
    if (fillMissing && scope.token !== fillMissing) throw conflict();
    const applied = fillMissing ? await fillPrices(client,scope,preferences,companyId,actorId,hash) : {parts:0,labor:0};
    const version = expectedVersion+1;
    await client.query(`insert into business_billing_preferences(company_id,actor_id,version,idempotency_key,request_hash,preferences,applied)
      values ($1,$2,$3,$4,$5,$6,$7)`, [companyId,actorId,version,idempotencyKey,hash,preferences,applied]);
    await client.query("commit");
    return {preferences:{...preferences,version},applied};
  } catch (error) {
    await client.query("rollback").catch(()=>{});
    if (["23505","55P03","40P01"].includes(error.code)) throw conflict();
    throw error;
  } finally { client.release(); }
}
