import { lookupLocationTax } from "../../modules/location-tax/opentaxrate-provider.js";
import { provisionAutomaticTax } from "../../modules/location-tax/automatic-tax-binding.js";
import { provisionLocalTestTax } from "../../modules/location-tax/local-test-tax-provider.js";
import { createHash } from "node:crypto";
import { AuthError } from "../../auth/errors.js";
import { getPool, query } from "../pool.js";
import { DEFAULT_COMPANY_ID } from "../company.js";

export async function listLocations(companyId = DEFAULT_COMPANY_ID) {
  const result = await query(
    `
      select id, company_id, name, type, address, lat, lng, active, created_at, updated_at
      from locations
      where active = true
        and company_id = $1
      order by name asc
    `,
    [companyId || DEFAULT_COMPANY_ID]
  );
  return result.rows;
}

export async function defaultLocation(companyId = DEFAULT_COMPANY_ID) {
  const result = await query(
    `
      select id, company_id, name, type, address, lat, lng, active, created_at, updated_at
      from locations
      where active = true
        and company_id = $1
      order by created_at asc
      limit 1
    `,
    [companyId || DEFAULT_COMPANY_ID]
  );
  return result.rows[0] || null;
}

export async function getLocationById(locationId, companyIds = null) {
  const result = await query(
    `select id, company_id, name, type, address, lat, lng, active, created_at, updated_at
       from locations
      where id = $1
        and ($2::uuid[] is null or company_id = any($2::uuid[]))
      limit 1`,
    [locationId, companyIds?.length ? companyIds : null],
  );
  return result.rows[0] || null;
}

export async function listLocationsWithAdminCounts(companyIds) {
  const result = await query(`
    with assigned_active_user_counts as (
      select location_membership.location_id, count(*)::integer as assigned_active_user_count
      from user_location_memberships location_membership
      join user_company_memberships company_membership
        on company_membership.user_id = location_membership.user_id
       and company_membership.company_id = location_membership.company_id
       and company_membership.active
      join user_profiles profile
        on profile.id = location_membership.user_id
       and profile.active
       and profile.deleted_at is null
      where location_membership.active
      group by location_membership.location_id
    ),
    workorder_counts as (
      select location_id, count(*)::integer as open_workorder_count
      from operational_workorders
      where status not in ('closed', 'odoo_entered', 'cancelled')
      group by location_id
    ),
    invitation_counts as (
      select location_id, count(*)::integer as pending_invite_count
      from user_invitations
      where status = 'pending'
        and expires_at > now()
      group by location_id
    ),
    template_locations as (
      select distinct location_id
      from location_workorder_templates
      where active
    )
    select
      location.id,
      location.company_id,
      company.name as company_name,
      location.name,
      location.type,
      location.address,
      location.active,
      location.created_at,
      coalesce(assigned_active_user_counts.assigned_active_user_count, 0) as assigned_active_user_count,
      coalesce(assigned_active_user_counts.assigned_active_user_count, 0) as user_count,
      coalesce(workorder_counts.open_workorder_count, 0) as open_workorder_count,
      coalesce(invitation_counts.pending_invite_count, 0) as pending_invite_count,
      (template_locations.location_id is not null) as has_template
    from locations location
    join companies company on company.id=location.company_id
    left join assigned_active_user_counts on assigned_active_user_counts.location_id = location.id
    left join workorder_counts on workorder_counts.location_id = location.id
    left join invitation_counts on invitation_counts.location_id = location.id
    left join template_locations on template_locations.location_id = location.id
    where location.company_id = any($1::uuid[])
    order by location.active desc, location.name
  `, [companyIds]);
  return result.rows;
}

export async function createLocationWithTemplate({ companyId, name, type, address, actorId, customerBilling, idempotencyKey }) {
  const providerResult=await lookupLocationTax(address);
  const client = await getPool().connect();
  try {
    await client.query("begin");
    let requestHash;
    if (idempotencyKey) {
      requestHash = createHash("sha256").update(JSON.stringify({ companyId, name, type, address, customerBilling:customerBilling ?? null })).digest("hex");
      await client.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`location-create:${companyId}:${actorId}:${idempotencyKey}`]);
      const prior = (await client.query(`select request_hash,location_id from location_creation_requests
        where company_id=$1 and actor_id=$2 and idempotency_key=$3`, [companyId,actorId,idempotencyKey])).rows[0];
      if (prior) {
        if (prior.request_hash !== requestHash) throw new AuthError(409,"IDEMPOTENCY_KEY_CONFLICT","This request key was already used for different data.");
        const existing = (await client.query(`select id,company_id,name,type,address,active,created_at,updated_at from locations
          where id=$1 and company_id=$2`, [prior.location_id,companyId])).rows[0];
        await client.query("commit");
        return existing;
      }
    }
    const location = await client.query(
      `insert into locations (company_id, name, type, address)
       values ($1, $2, $3, nullif($4, ''))
       returning id, company_id, name, type, address, active, created_at, updated_at`,
      [companyId, name, type, address],
    );
    await client.query(
      `insert into location_workorder_templates (location_id, header_title, updated_by_user_id)
       values ($1, $2, $3)`,
      [location.rows[0].id, `${name.toUpperCase()} WORKORDER`, actorId],
    );
    const setup = await client.query(
      `insert into location_tax_setups (location_id, company_id, customer_billing, version,tax_mode)
       values ($1, $2, true, 1, 'automatic') returning customer_billing`,
      [location.rows[0].id, companyId],
    );
    const testVersionId = await provisionLocalTestTax(client, { companyId, locationId:location.rows[0].id,
      address:location.rows[0].address, customerBilling:setup.rows[0].customer_billing, actorId });
    const automatic=await provisionAutomaticTax(client,{companyId,locationId:location.rows[0].id,actorId,result:providerResult,locationName:name});
    if (automatic) await client.query("update location_tax_setups set tax_profile_version_id=$2,provider='opentaxrate',automatic_evidence=$3::jsonb where location_id=$1",[location.rows[0].id,automatic.versionId,JSON.stringify(automatic.evidence)]);
    else if (providerResult?.errorReason) await client.query("update location_tax_setups set lookup_error=$2 where location_id=$1",[location.rows[0].id,providerResult.errorReason]);
    if (testVersionId) await client.query("update location_tax_setups set tax_profile_version_id=$2,provider='local_fixture' where location_id=$1", [location.rows[0].id,testVersionId]);
    await client.query(
      `insert into location_tax_setup_audit(location_id,actor_id,setup)
       select location_id,$2,to_jsonb(location_tax_setups) from location_tax_setups where location_id=$1`,
      [location.rows[0].id, actorId],
    );
    if (idempotencyKey) await client.query(`insert into location_creation_requests
      (company_id,actor_id,idempotency_key,request_hash,location_id) values($1,$2,$3,$4,$5)`,
      [companyId,actorId,idempotencyKey,requestHash,location.rows[0].id]);
    await client.query("commit");
    return location.rows[0];
  } catch (error) {
    await client.query("rollback").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export async function updateLocation(locationId, input) {
  if (!input.addressGuard) return writeLocation(locationId, input, query);
  // Tax setup also locks the location first. Read its version after acquiring
  // that lock so a concurrent activation cannot invalidate the UI snapshot.
  const client = await getPool().connect();
  try {
    await client.query("begin");
    const location = (await client.query("select address from locations where id=$1 and active for update", [locationId])).rows[0];
    const setup = (await client.query("select version from location_tax_setups where location_id=$1 for update", [locationId])).rows[0];
    if (!location || (location.address ?? "") !== input.addressGuard.address || (setup?.version ?? 0) !== input.addressGuard.version) {
      throw new AuthError(409, "LOCATION_TAX_VERSION_CONFLICT", "The address or tax setup changed. Refresh before saving.");
    }
    const updated = await writeLocation(locationId, input, client.query.bind(client));
    await client.query("commit");
    return updated;
  } catch (error) {
    await client.query("rollback").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function writeLocation(locationId, input, query) {
  const result = await query(
    `update locations
        set name = coalesce($2, name),
            type = coalesce($3, type),
            address = case when $4::text is null then address else nullif($4, '') end,
            active = coalesce($5, active),
            updated_at = now()
      where id = $1
      returning id, company_id, name, type, address, active, created_at, updated_at`,
    [locationId, input.name ?? null, input.type ?? null, input.address ?? null, input.active ?? null],
  );
  return result.rows[0] || null;
}
