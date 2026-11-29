set local lock_timeout = '5s';
set local statement_timeout = '60s';

create or replace function clear_repair_tax_confirmation() returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' then
    if row(new.company_id, new.workorder_id, new.location_id, new.catalog_part_id, new.uom_code, new.repair_order)
       is not distinct from
       row(old.company_id, old.workorder_id, old.location_id, old.catalog_part_id, old.uom_code, old.repair_order) then
      if tg_table_name = 'workorder_serialized_part_usages' then
        if row(new.unit_id, new.asset_id) is not distinct from row(old.unit_id, old.asset_id)
          and old.status in ('issued', 'reserved', 'installed_pending_approval', 'installed')
          and new.status in ('issued', 'reserved', 'installed_pending_approval', 'installed') then
          return null;
        end if;
      elsif row(new.quantity, new.adjustment_total, new.tracking_mode)
        is not distinct from row(old.quantity, old.adjustment_total, old.tracking_mode)
        and old.status in ('reserved', 'installed_pending_approval', 'consumed')
        and new.status in ('reserved', 'installed_pending_approval', 'consumed') then
        return null;
      end if;
    end if;
  end if;

  if tg_op <> 'INSERT' then
    update operational_workorders
       set form_data = form_data - 'partsTaxKind' - 'repairTaxConfirmed',
           progress_version = progress_version + 1
     where company_id = old.company_id and id = old.workorder_id
       and (form_data ? 'partsTaxKind' or form_data ? 'repairTaxConfirmed');
  end if;
  if tg_op <> 'DELETE' then
    update operational_workorders
       set form_data = form_data - 'partsTaxKind' - 'repairTaxConfirmed',
           progress_version = progress_version + 1
     where company_id = new.company_id and id = new.workorder_id
       and (form_data ? 'partsTaxKind' or form_data ? 'repairTaxConfirmed');
  end if;
  return null;
end
$$;
