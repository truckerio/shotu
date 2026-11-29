set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- Build replacement indexes before dropping the previous uniqueness rules.
-- A failed index build aborts the migration without rewriting stock.
create unique index parts_catalog_company_manufacturer_part_uidx
  on parts_catalog (company_id, (coalesce(manufacturer_part_identity_id::text, 'legacy:' || normalized_part_number)));
create index parts_catalog_company_number_idx
  on parts_catalog (company_id, normalized_part_number);

-- Historical provider rows retain their catalog links and their original IDs.
create unique index inventory_items_company_location_catalog_uom_uidx
  on inventory_items (
    company_id,
    coalesce(location_id, '00000000-0000-0000-0000-000000000000'::uuid),
    catalog_part_id,
    uom_code
  ) where catalog_part_id is not null and source_provider = 'local';
create unique index inventory_items_company_location_legacy_uom_uidx
  on inventory_items (
    company_id,
    coalesce(location_id, '00000000-0000-0000-0000-000000000000'::uuid),
    normalized_part_number,
    uom_code
  ) where catalog_part_id is null or source_provider <> 'local';

drop index parts_catalog_company_part_uidx;
drop index inventory_items_company_location_part_uom_uidx;
