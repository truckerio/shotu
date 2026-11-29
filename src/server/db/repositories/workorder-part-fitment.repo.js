import { getPool, query } from "../pool.js";

export async function captureWorkorderPartFitment(client, companyId, workorderId) {
  await client.query(
    "delete from workorder_part_fitment where company_id=$1 and workorder_id=$2",
    [companyId, workorderId],
  );
  await client.query(
    `insert into workorder_part_fitment (
       company_id, workorder_id, asset_id, catalog_part_id, manufacturer_part_identity_id,
       configuration_key, configuration, label, recorded_part_number
     )
     select installed.company_id, installed.workorder_id, fleet.asset_id, part.id, part.manufacturer_part_identity_id,
            fleet.configuration_key, fleet.configuration, fleet.label, part.normalized_part_number
     from workorder_installed_catalog_parts installed
     join operational_workorders workorder on workorder.company_id=installed.company_id and workorder.id=installed.workorder_id
     join fleet_part_configurations fleet on fleet.company_id=workorder.company_id and fleet.asset_id=workorder.asset_id
     join parts_catalog part on part.company_id=installed.company_id and part.id=installed.catalog_part_id
     where installed.company_id=$1 and installed.workorder_id=$2
       and part.tracking_mode is distinct from 'no_stock'
       and exists (select 1 from eligible_fitment_catalog_parts eligible
         where eligible.company_id=part.company_id and eligible.id=part.id)`,
    [companyId, workorderId],
  );
}

export async function listWorkorderPartFitment(companyId, workorderId) {
  const result = await query(
    `select part.id as "catalogPartId", part.part_number as "partNumber", part.manufacturer, evidence.label,
            exists (select 1 from active_part_vehicle_compatibility fit
              where fit.company_id=evidence.company_id and fit.catalog_part_id=evidence.catalog_part_id
                and fit.configuration_key=evidence.configuration_key) as confirmed
     from active_workorder_part_fitment evidence
     join parts_catalog part on part.company_id=evidence.company_id and part.id=evidence.catalog_part_id
     where evidence.company_id=$1 and evidence.workorder_id=$2
     order by part.part_number, part.manufacturer, part.id`,
    [companyId, workorderId],
  );
  return result.rows;
}

export async function listPartWorkorderHistory({ companyIds, catalogPartId, configurationKey, cursor, limit }) {
  const result = await query(
    `select workorder.id as "orderId", workorder.serial as reference, workorder.closed_at as "completedAt",
            coalesce(workorder.closed_at, evidence.recorded_at)::text as "cursorDate",
            coalesce(nullif(asset.unit_no, ''), nullif(asset.name, '')) as "unitName",
            exists (select 1 from active_part_vehicle_compatibility fit
              where fit.company_id=evidence.company_id and fit.catalog_part_id=evidence.catalog_part_id
                and fit.configuration_key=evidence.configuration_key) as confirmed
     from active_workorder_part_fitment evidence
     join operational_workorders workorder on workorder.company_id=evidence.company_id and workorder.id=evidence.workorder_id
     join assets asset on asset.company_id=evidence.company_id and asset.id=evidence.asset_id
     where evidence.company_id=any($1::uuid[]) and evidence.catalog_part_id=$2 and evidence.configuration_key=$3
       and ($4::timestamptz is null or
         (coalesce(workorder.closed_at, evidence.recorded_at), workorder.id) < ($4::timestamptz, $5::uuid))
     order by coalesce(workorder.closed_at, evidence.recorded_at) desc, workorder.id desc
     limit $6`,
    [companyIds, catalogPartId, configurationKey, cursor?.cursorDate ?? null, cursor?.orderId ?? null, limit],
  );
  return result.rows;
}

export async function confirmWorkorderPartFitment({ companyId, workorderId, catalogPartId, actorId }) {
  const client = await getPool().connect();
  try {
    await client.query("begin");
    await client.query("select id from operational_workorders where company_id=$1 and id=$2 for update", [companyId, workorderId]);
    await client.query("select id from parts_catalog where company_id=$1 and id=$2 for update", [companyId, catalogPartId]);
    const result = await client.query(
      `select evidence.* from active_workorder_part_fitment evidence
       where company_id=$1 and workorder_id=$2 and catalog_part_id=$3`,
      [companyId, workorderId, catalogPartId],
    );
    const evidence = result.rows[0];
    if (!evidence) {
      await client.query("rollback");
      return false;
    }
    const saved = await client.query(
      `insert into part_vehicle_compatibility (
         company_id, catalog_part_id, configuration_key, configuration, label, confirmed_by, source_workorder_id,
         confirmed_at, manufacturer_part_identity_id, recorded_part_number
       )
       select $1,$2,$3,$4,$5,$6,$7,clock_timestamp(),manufacturer_part_identity_id,normalized_part_number
       from eligible_fitment_catalog_parts where company_id=$1 and id=$2
       on conflict (company_id, catalog_part_id, configuration_key) do update
       set source_workorder_id=excluded.source_workorder_id, confirmed_by=excluded.confirmed_by, confirmed_at=excluded.confirmed_at,
           manufacturer_part_identity_id=excluded.manufacturer_part_identity_id, recorded_part_number=excluded.recorded_part_number
       where not exists (select 1 from active_part_vehicle_compatibility active
         where active.company_id=$1 and active.catalog_part_id=$2 and active.configuration_key=$3)`,
      [companyId, catalogPartId, evidence.configuration_key, evidence.configuration,
        evidence.label, actorId, workorderId],
    );
    if (saved.rowCount) {
      await client.query("update parts_catalog set version=version+1, updated_at=now() where company_id=$1 and id=$2", [companyId, catalogPartId]);
    }
    await client.query("commit");
    return true;
  } catch (error) {
    await client.query("rollback").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}
