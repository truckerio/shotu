import { query } from "../pool.js";

export async function listPartVehicleConfigurations({ companyIds, locationIds, isAdmin }) {
  const result = await query(
    `select configuration_key as id, min(label) as label
     from fleet_part_configurations
     where company_id = any($1::uuid[]) and ($3::boolean or location_id = any($2::uuid[]))
     group by configuration_key order by min(label), configuration_key`,
    [companyIds, locationIds, isAdmin],
  );
  return result.rows;
}

export async function listPartCompatibility(client, companyId, catalogPartId) {
  const result = await client.query(
    `select configuration_key as id, label from active_part_vehicle_compatibility
     where company_id=$1 and catalog_part_id=$2 order by label, configuration_key`,
    [companyId, catalogPartId],
  );
  return result.rows;
}

export async function savePartCompatibility(client, { companyId, catalogPartId, keys, actorId, current, allowReconfirmation }) {
  const saved = new Set(current.map(({ id }) => id));
  const added = keys.filter((key) => !saved.has(key));
  const result = await client.query(
    `insert into part_vehicle_compatibility
       (company_id, catalog_part_id, manufacturer_part_identity_id, recorded_part_number, configuration_key, configuration, label, confirmed_by)
     select distinct on (fleet.configuration_key) $1, $2, part.manufacturer_part_identity_id, part.normalized_part_number,
       fleet.configuration_key, fleet.configuration, fleet.label, $4
     from fleet_part_configurations fleet
     join eligible_fitment_catalog_parts part on part.company_id=fleet.company_id and part.id=$2
     where fleet.company_id=$1 and fleet.configuration_key=any($3::text[])
     order by fleet.configuration_key, fleet.label
     on conflict (company_id, catalog_part_id, configuration_key) do update
     set source_workorder_id=null, confirmed_at=now(), confirmed_by=excluded.confirmed_by,
         manufacturer_part_identity_id=excluded.manufacturer_part_identity_id, recorded_part_number=excluded.recorded_part_number
     where $5::boolean
     returning configuration_key`,
    [companyId, catalogPartId, added, actorId, allowReconfirmation],
  );
  if (result.rowCount !== added.length) return false;
  await client.query(
    `delete from active_part_vehicle_compatibility
     where company_id=$1 and catalog_part_id=$2 and not (configuration_key=any($3::text[]))`,
    [companyId, catalogPartId, keys],
  );
  return true;
}
