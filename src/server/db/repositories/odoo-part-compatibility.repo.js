import { query } from "../pool.js";

export async function listOdooPartCompatibilityHistory({ companyIds, catalogPartId, configurationKey = null }) {
  const result = await query(
    `with target_part as (
       select id, company_id from parts_catalog where id=$1 and company_id=any($2::uuid[])
     ), matched_history as (
     select history.id as "orderId", history.reference, history.sort_date,
            history."completedAt", history."recordedAt", history.delivered, history."eligiblePartLine",
            (nullif(history.asset_external_id, '') is not null and asset.id is null) as "vehicleUnmapped",
            coalesce(nullif(asset.unit_no, ''), nullif(asset.name, ''), nullif(vehicle.unit_number, ''),
              history.odoo_unit_name) as "unitName",
            case when asset.id is null then null when vehicle.mapping_status='mapped' then 'confirmed_mapping'
              else 'exact_vin' end as "vehicleMatch",
            profile.configuration_key as "currentConfigurationKey",
            profile.label as "currentConfigurationLabel"
     from target_part part
     join lateral (
       select service.id, service.reference, service.asset_id, service.asset_external_id,
              case when service.completion_date_kind='verified_completed' then service.completed_at end as "completedAt",
              coalesce(service.recorded_at, service.ordered_at) as "recordedAt",
              case when jsonb_typeof(service.raw_metadata->'vehicle_id')='array'
                then nullif(service.raw_metadata->'vehicle_id'->>1, '') end as odoo_unit_name,
              bool_or(case when jsonb_typeof(line.raw_payload->'qty_delivered')='number'
                then (line.raw_payload->>'qty_delivered')::numeric > 0 else false end) as delivered,
              bool_or(case when jsonb_typeof(line.raw_payload->'qty_delivered')='number'
                then (line.raw_payload->>'qty_delivered')::numeric > 0 else true end) as "eligiblePartLine",
              coalesce(service.completed_at, service.recorded_at, service.ordered_at) as sort_date
       from service_history_lines line
       join service_history_orders service
         on service.company_id=line.company_id and service.id=line.service_order_id
       join odoo_product_mappings product
         on product.company_id=line.company_id and product.external_id=line.product_external_id
         and product.catalog_part_id=line.catalog_part_id
       where line.company_id=part.company_id and line.catalog_part_id=part.id
         and service.source_provider='odoo' and service.status in ('sale','done')
         and line.line_kind='goods' and line.quantity > 0
       group by service.id
     ) history on true
     left join odoo_vehicles vehicle
       on vehicle.company_id=part.company_id and vehicle.external_id=history.asset_external_id
       and vehicle.mapping_status<>'ignored'
     left join lateral (
       select (array_agg(candidate.id))[1] as id
       from (
         select fleet.id from assets fleet
         where fleet.company_id=vehicle.company_id
           and upper(btrim(vehicle.vin)) ~ '^[A-HJ-NPR-Z0-9]{17}$'
           and upper(btrim(fleet.vin))=upper(btrim(vehicle.vin))
         limit 2
       ) candidate
       having count(*)=1
     ) exact_vehicle on vehicle.active and vehicle.mapping_status in ('suggested','unmatched')
       and not exists (
         select 1 from odoo_vehicles other
         where other.company_id=vehicle.company_id and other.id<>vehicle.id and other.active
           and other.mapping_status<>'ignored' and upper(btrim(other.vin))=upper(btrim(vehicle.vin))
       )
       and not exists (
         select 1 from odoo_vehicles mapped
         where mapped.company_id=vehicle.company_id and mapped.mapping_status='mapped'
           and mapped.app_asset_id=exact_vehicle.id
       )
       and not exists (
         select 1 from integration_mappings exclusion
         where exclusion.company_id=vehicle.company_id and exclusion.provider='odoo'
           and exclusion.entity_type='vehicle_exclusion' and exclusion.status='disabled'
           and exclusion.internal_id=exact_vehicle.id::text
       )
     left join assets asset on asset.company_id=part.company_id
       and asset.id=coalesce(vehicle.app_asset_id, exact_vehicle.id)
       and (vehicle.mapping_status='mapped' or history.asset_id is null or history.asset_id=asset.id)
     left join fleet_part_configurations profile
       on profile.company_id=asset.company_id and profile.asset_id=asset.id
     ), scoped_history as (
       select * from matched_history
       where $3::text is null
         or ($3='unmatched' and "currentConfigurationKey" is null)
         or "currentConfigurationKey"=$3
       order by sort_date desc nulls last, "orderId"
       limit 20
     )
     select part.id as part_id, history.*
     from target_part part left join scoped_history history on true
     order by history.sort_date desc nulls last, history."orderId"`,
    [catalogPartId, companyIds, configurationKey],
  );
  if (!result.rows.length) return null;
  return result.rows.filter(({ orderId }) => orderId).map(({ part_id, sort_date, ...row }) => row);
}
