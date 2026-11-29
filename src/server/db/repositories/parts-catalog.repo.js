import { query } from "../pool.js";
import { normalizePartNumber } from "../../modules/parts/part.constants.js";
import { DEFAULT_UOM_CODE } from "../../../../shared/units-of-measure.js";

const DEFAULT_SEARCH_LIMIT = 8;
const MAX_SEARCH_LIMIT = 12;

function publicQuantity(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

function escapeLikePattern(value) {
  return String(value || "").replace(/[\\%_]/g, "\\$&");
}

function publicInventory(row) {
  if (!row.inventory_item_id) return null;
  return {
    itemId: row.inventory_item_id,
    locationId: row.inventory_location_id,
    locationName: row.inventory_location_name || "",
    quantityOnHand: publicQuantity(row.quantity_on_hand),
    quantityReserved: publicQuantity(row.quantity_reserved),
    available: publicQuantity(row.quantity_available),
    lowStock: row.low_stock === true,
    serializationRequired: row.serialization_required === true,
    binLocation: row.bin_location || "",
    uomCode: row.inventory_uom_code || row.uom_code || DEFAULT_UOM_CODE,
    updatedAt: row.inventory_updated_at,
  };
}

function publicCatalogPart(row) {
  return {
    id: row.id,
    partNumber: row.part_number,
    normalizedPartNumber: row.normalized_part_number,
    manufacturer: row.manufacturer,
    description: row.description,
    category: row.category,
    uomCode: row.uom_code || DEFAULT_UOM_CODE,
    decimalScale: Number.isInteger(Number(row.decimal_scale)) ? Number(row.decimal_scale) : 0,
    trackingMode: row.tracking_mode || null,
    taxCategoryCode: row.tax_category_code || null,
    repairOrder: row.repair_template,
    aliases: Array.isArray(row.aliases) ? row.aliases : [],
    referenceNumbers: Array.isArray(row.reference_numbers) ? row.reference_numbers : [],
    version: Number(row.version || 1),
    ...(row.confirmed_fit === true ? { confirmedFit: true } : {}),
    ...(row.previously_used === true ? { previouslyUsed: true } : {}),
    matchType: row.match_type,
    matchRank: row.match_rank === undefined ? undefined : Number(row.match_rank),
    barcode: row.catalog_barcode ?? row.barcode ?? "",
    source: row.inventory_item_id ? "local" : (row.source_provider || (row.odoo_external_id ? "odoo" : "company")),
    externalId: row.odoo_external_id || row.external_id || "",
    providerUpdatedAt: row.provider_updated_at || null,
    lastSeenAt: row.last_seen_at || null,
    providerManaged: row.provider_managed === true || Boolean(row.odoo_external_id),
    editableFields: row.provider_managed === true || row.odoo_external_id
      ? ["description", "manufacturer", "uomCode", "trackingMode", "taxCategoryCode", "referenceNumbers"]
      : ["description", "partNumber", "manufacturer", "category", "barcode", "uomCode", "trackingMode", "taxCategoryCode", "referenceNumbers"],
    inventory: publicInventory(row),
  };
}

/**
 * Search one company's durable catalog. Supports both
 *   searchCompanyCatalogParts(companyId, { text, locationId, limit })
 * and
 *   searchCompanyCatalogParts(companyId, text, { locationId, limit }).
 */
export async function searchCompanyCatalogParts(companyId, input, options = {}) {
  const values = typeof input === "object" && input !== null
    ? input
    : { ...options, text: input };
  const text = String(values.text || "").trim();
  if (!companyId || text.length < 2) return { catalogAvailable: false, items: [] };

  const normalized = normalizePartNumber(text);
  const escapedText = escapeLikePattern(text.toLocaleLowerCase("en-US"));
  const escapedNormalized = escapeLikePattern(normalized);
  const allowBroadTextMatch = text.length >= 3;
  const textMatchPattern = allowBroadTextMatch ? `%${escapedText}%` : `${escapedText}%`;
  const normalizedMatchPattern = allowBroadTextMatch ? `%${escapedNormalized}%` : `${escapedNormalized}%`;
  const limit = Math.min(MAX_SEARCH_LIMIT, Math.max(1, Number.parseInt(values.limit, 10) || DEFAULT_SEARCH_LIMIT));
  const locationId = values.locationId || null;
  const purpose = ["issue", "request", "master_match", "workorder_assignment"].includes(values.purpose) ? values.purpose : "request";

  const result = await query(
    `
      with catalog_state as (
        select exists (
          select 1 from parts_catalog where company_id = $1
        ) as catalog_available
      ), candidates as (
        select
          pc.*,
          exists (
            select 1 from fleet_part_configurations vehicle
            join active_part_vehicle_compatibility fit on fit.company_id=vehicle.company_id
              and fit.configuration_key=vehicle.configuration_key
            where vehicle.company_id=pc.company_id and vehicle.asset_id=$12::uuid
              and fit.catalog_part_id=pc.id
          ) as confirmed_fit,
          exists (
            select 1 from fleet_part_configurations vehicle
            join active_workorder_part_fitment used on used.company_id=vehicle.company_id
              and used.configuration_key=vehicle.configuration_key
            where vehicle.company_id=pc.company_id and vehicle.asset_id=$12::uuid
              and used.catalog_part_id=pc.id
          ) as previously_used,
          uom.decimal_scale,
          case
            when $2 <> '' and pc.normalized_part_number = $2 then 0
            when exists (
              select 1 from odoo_product_mappings exact_barcode
              where exact_barcode.company_id = pc.company_id
                and exact_barcode.catalog_part_id = pc.id
                and lower(exact_barcode.barcode) = $3
            ) then 1
            when exists (select 1 from part_reference_numbers reference where reference.company_id=pc.company_id and reference.catalog_part_id=pc.id and reference.normalized_reference_number=$2) then 2
            when exists (
              select 1 from jsonb_array_elements_text(pc.aliases) alias
              where lower(alias) = $3
            ) then 3
            when ($2 <> '' and pc.normalized_part_number like $4 escape '\\')
              or lower(pc.part_number) like $5 escape '\\' then 3
            when exists (
              select 1 from odoo_product_mappings prefix_barcode
              where prefix_barcode.company_id = pc.company_id
                and prefix_barcode.catalog_part_id = pc.id
                and lower(prefix_barcode.barcode) like $5 escape '\\'
            ) then 4
            when lower(pc.description) = $3 then 5
            when lower(pc.description) like $6 escape '\\'
              or lower(pc.manufacturer) like $6 escape '\\'
              or lower(pc.category) like $6 escape '\\' then 6
            else 7
          end as match_rank,
          case
            when $2 <> '' and pc.normalized_part_number = $2 then 'exact_part_number'
            when exists (
              select 1 from odoo_product_mappings exact_barcode
              where exact_barcode.company_id = pc.company_id
                and exact_barcode.catalog_part_id = pc.id
                and lower(exact_barcode.barcode) = $3
            ) then 'exact_barcode'
            when exists (select 1 from part_reference_numbers reference where reference.company_id=pc.company_id and reference.catalog_part_id=pc.id and reference.normalized_reference_number=$2) then 'exact_reference_number'
            when exists (
              select 1 from jsonb_array_elements_text(pc.aliases) alias
              where lower(alias) = $3
            ) then 'exact_alias'
            when ($2 <> '' and pc.normalized_part_number like $4 escape '\\')
              or lower(pc.part_number) like $5 escape '\\' then 'part_prefix'
            when exists (
              select 1 from odoo_product_mappings prefix_barcode
              where prefix_barcode.company_id = pc.company_id
                and prefix_barcode.catalog_part_id = pc.id
                and lower(prefix_barcode.barcode) like $5 escape '\\'
            ) then 'barcode_prefix'
            when lower(pc.description) = $3 then 'exact_description'
            when lower(pc.description) like $6 escape '\\'
              or lower(pc.manufacturer) like $6 escape '\\'
              or lower(pc.category) like $6 escape '\\' then 'text_match'
            else 'related'
          end as match_type
        from parts_catalog pc
        join units_of_measure uom on uom.code = pc.uom_code and uom.active
        where pc.company_id = $1
          and (uom.category <> 'time' or ($11::text='workorder_assignment' and pc.tracking_mode='no_stock'))
          and (pc.tracking_mode is distinct from 'no_stock' or $11::text='workorder_assignment')
          and (
            ($11::text = 'workorder_assignment' and uom.category = 'time' and pc.tracking_mode is not distinct from 'no_stock')
            or not exists (
              select 1 from odoo_product_mappings service_mapping
              join odoo_service_products service_product
                on service_product.company_id = service_mapping.company_id
               and service_product.external_id = service_mapping.external_id
              where service_mapping.company_id = pc.company_id
                and service_mapping.catalog_part_id = pc.id
                and service_product.product_type = 'service'
            )
          )
          and (
            ($2 <> '' and pc.normalized_part_number like $7 escape '\\')
            or lower(pc.part_number) like $6 escape '\\'
            or exists (
              select 1 from odoo_product_mappings matching_barcode
              where matching_barcode.company_id = pc.company_id
                and matching_barcode.catalog_part_id = pc.id
                and lower(matching_barcode.barcode) like $6 escape '\\'
            )
            or lower(pc.description) = $3
            or exists (select 1 from part_reference_numbers reference where reference.company_id = pc.company_id and reference.catalog_part_id = pc.id and lower(reference.reference_number) like $6 escape '\\')
            or exists (select 1 from part_reference_numbers reference where reference.company_id = pc.company_id and reference.catalog_part_id = pc.id and $2 <> '' and reference.normalized_reference_number like $4 escape '\\')
            or exists (
              select 1 from jsonb_array_elements_text(pc.aliases) alias
              where lower(alias) = $3
            )
            or ($10::boolean and (
              lower(pc.description) like $6 escape '\\'
              or lower(pc.manufacturer) like $6 escape '\\'
              or lower(pc.category) like $6 escape '\\'
              or lower(pc.aliases::text) like $6 escape '\\'
            ))
          )
      )
      select
        candidates.*,
        candidates.barcode as catalog_barcode,
        coalesce((select jsonb_agg(reference.reference_number order by lower(reference.reference_number), reference.id) from part_reference_numbers reference where reference.company_id=candidates.company_id and reference.catalog_part_id=candidates.id), '[]'::jsonb) as reference_numbers,
        exists (select 1 from odoo_product_mappings ownership where ownership.company_id=candidates.company_id and ownership.catalog_part_id=candidates.id) as provider_managed,
        provider.external_id as odoo_external_id,
        provider.barcode,
        provider.active as provider_active,
        provider.provider_updated_at,
        provider.last_seen_at,
        case when inventory.id is not null then 'local'
          when provider.external_id is not null then 'odoo'
          else candidates.source_provider end as source_provider,
        inventory.id as inventory_item_id,
        inventory.location_id as inventory_location_id,
        inventory.location_name as inventory_location_name,
        inventory.quantity_on_hand,
        inventory.quantity_reserved,
        inventory.quantity_available,
        inventory.low_stock,
        inventory.serialization_required,
        inventory.bin_location,
        inventory.uom_code as inventory_uom_code,
        inventory.updated_at as inventory_updated_at,
        catalog_state.catalog_available
      from catalog_state
      left join candidates on true
      left join lateral (
        select mapping.*
        from odoo_product_mappings mapping
        where mapping.company_id = candidates.company_id
          and mapping.catalog_part_id = candidates.id
        order by mapping.active desc, mapping.last_seen_at desc, mapping.updated_at desc
        limit 1
      ) provider on true
      left join lateral (
        select
          item.id,
          item.location_id,
          location.name as location_name,
          item.quantity_on_hand,
          item.quantity_reserved,
          greatest(item.quantity_on_hand - item.quantity_reserved, 0) as quantity_available,
          exists (
            select 1
            from inventory_replenishment_alerts alert
            where alert.company_id = item.company_id
              and alert.location_id = item.location_id
              and alert.catalog_part_id = item.catalog_part_id
              and alert.resolved_at is null
          ) as low_stock,
          physical_position.code as bin_location,
          item.uom_code,
          item.updated_at,
          exists (
            select 1
              from inventory_receipt_lines serialized_line
              join inventory_receipts serialized_receipt
                on serialized_receipt.company_id = serialized_line.company_id
               and serialized_receipt.id = serialized_line.receipt_id
             where serialized_line.company_id = item.company_id
               and serialized_line.catalog_part_id = item.catalog_part_id
               and serialized_line.uom_code = item.uom_code
               and serialized_line.tracking_mode = 'serial'
               and serialized_receipt.location_id = item.location_id
               and serialized_receipt.provider in ('local', 'local_count', 'local_serialization')
          ) as serialization_required
        from inventory_items item
        left join locations location
          on location.id = item.location_id
          and location.company_id = item.company_id
        left join lateral (
          select placement.code
          from (
            select
              position.code,
              greatest(balance.quantity - balance.quantity_reserved, 0) as available_quantity
            from inventory_position_balances balance
            join inventory_positions position
              on position.company_id = balance.company_id
              and position.location_id = balance.location_id
              and position.id = balance.position_id
            where balance.company_id = item.company_id
              and balance.location_id = item.location_id
              and balance.inventory_item_id = item.id
              and balance.quantity > 0
              and position.is_active
              and coalesce(candidates.tracking_mode, 'quantity') <> 'serialized'
            union all
            select
              position.code,
              count(*) filter (where unit.status = 'in_stock')::numeric as available_quantity
            from inventory_serialized_units unit
            join inventory_receipt_lines receipt_line
              on receipt_line.company_id = unit.company_id
              and receipt_line.id = unit.receipt_line_id
            join inventory_positions position
              on position.company_id = unit.company_id
              and position.location_id = unit.location_id
              and position.id = unit.current_position_id
            where unit.company_id = item.company_id
              and unit.location_id = item.location_id
              and receipt_line.catalog_part_id = item.catalog_part_id
              and receipt_line.uom_code = item.uom_code
              and unit.status in ('in_stock', 'reserved')
              and position.is_active
              and coalesce(candidates.tracking_mode, 'quantity') = 'serialized'
            group by position.code
          ) placement
          order by placement.available_quantity desc, placement.code asc
          limit 1
        ) physical_position on true
        where $8::uuid is not null
          and item.company_id = candidates.company_id
          and item.source_provider = 'local'
          and item.catalog_part_id = candidates.id
          and item.location_id = $8::uuid
          and item.uom_code = candidates.uom_code
        order by (item.quantity_on_hand - item.quantity_reserved) desc, item.updated_at desc
        limit 1
      ) inventory on true
      where candidates.id is null
        or $11::text in ('master_match', 'workorder_assignment')
        or (
          inventory.id is not null
          and ($11::text = 'request' or inventory.quantity_available > 0)
        )
      order by
        candidates.match_rank,
        candidates.confirmed_fit desc,
        candidates.previously_used desc,
        (coalesce(inventory.quantity_available, 0) > 0) desc,
        coalesce(provider.active, false) desc,
        coalesce(provider.last_seen_at, candidates.updated_at) desc,
        candidates.part_number asc
      limit $9
    `,
    [
      companyId,
      normalized,
      text.toLocaleLowerCase("en-US"),
      `${escapedNormalized}%`,
      `${escapedText}%`,
      textMatchPattern,
      normalizedMatchPattern,
      locationId,
      limit,
      allowBroadTextMatch,
      purpose,
      values.compatibilityAssetId || null,
    ],
  );

  return {
    catalogAvailable: result.rows[0]?.catalog_available ?? false,
    items: result.rows.filter((row) => row.id).map(publicCatalogPart),
  };
}

export async function findCompanyCatalogPart(companyId, input) {
  const text = String(input || "").trim();
  if (!companyId || text.length < 2) return null;
  const normalized = normalizePartNumber(text);
  const result = await query(
    `
      select
        pc.*,
        uom.decimal_scale,
        coalesce((select jsonb_agg(reference.reference_number order by lower(reference.reference_number), reference.id) from part_reference_numbers reference where reference.company_id=pc.company_id and reference.catalog_part_id=pc.id), '[]'::jsonb) as reference_numbers,
        exists (select 1 from odoo_product_mappings ownership where ownership.company_id=pc.company_id and ownership.catalog_part_id=pc.id) as provider_managed,
        case
          when pc.normalized_part_number = $2 then 'exact_part_number'
          when lower(pc.part_number) = lower($3) then 'exact_part_number'
          when exists (select 1 from part_reference_numbers reference where reference.company_id=pc.company_id and reference.catalog_part_id=pc.id and reference.normalized_reference_number=$2) then 'exact_reference_number'
          when exists (
            select 1 from jsonb_array_elements_text(pc.aliases) alias
            where lower(alias) = lower($3)
          ) then 'exact_alias'
          when lower(pc.description) = lower($3) then 'exact_description'
          else 'related'
        end as match_type
      from parts_catalog pc
      join units_of_measure uom on uom.code = pc.uom_code and uom.active
      where pc.company_id = $1
        and (
          pc.normalized_part_number = $2
          or lower(pc.part_number) = lower($3)
          or lower(pc.description) = lower($3)
          or exists (select 1 from part_reference_numbers reference where reference.company_id=pc.company_id and reference.catalog_part_id=pc.id and reference.normalized_reference_number=$2)
          or exists (
            select 1 from jsonb_array_elements_text(pc.aliases) alias
            where lower(alias) = lower($3)
          )
        )
      order by
        case
          when pc.normalized_part_number = $2 then 0
          when lower(pc.part_number) = lower($3) then 1
          when exists (select 1 from part_reference_numbers reference where reference.company_id=pc.company_id and reference.catalog_part_id=pc.id and reference.normalized_reference_number=$2) then 2
          when exists (
            select 1 from jsonb_array_elements_text(pc.aliases) alias
            where lower(alias) = lower($3)
          ) then 2
          else 3
        end
      fetch first 1 row with ties
    `,
    [companyId, normalized, text],
  );
  return result.rows.length === 1 ? publicCatalogPart(result.rows[0]) : null;
}

export const partsCatalogInternals = Object.freeze({ publicCatalogPart });
