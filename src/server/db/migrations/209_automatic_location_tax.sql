alter table location_tax_setups drop constraint location_tax_setups_provider_check;
alter table location_tax_setups add constraint location_tax_setups_provider_check check(provider is null or provider in ('local_fixture','opentaxrate'));
alter table location_tax_setups add column tax_mode text not null default 'manual' check(tax_mode in ('manual','automatic'));
alter table location_tax_setups add column automatic_evidence jsonb;
alter table location_tax_setups add column lookup_error text;
update location_tax_setups set tax_mode='automatic' where provider='local_fixture' or not company_fallback_allowed;
create or replace function location_tax_address_changed() returns trigger language plpgsql as $$
begin
 if new.address is distinct from old.address then
  update location_tax_setups set version=version+1,updated_at=now(),address_changed_at=now(),tax_profile_version_id=null,provider=null,automatic_evidence=null,lookup_error='address_needs_confirmation' where location_id=new.id;
  insert into location_tax_setup_audit(location_id,actor_id,setup) select location_id,null,jsonb_build_object('event','address_changed','version',version) from location_tax_setups where location_id=new.id;
 end if;
 return new;
end $$;
create function clear_repair_tax_confirmation() returns trigger language plpgsql as $$
declare workorder uuid;
begin
 workorder=case when TG_OP='DELETE' then old.workorder_id else new.workorder_id end;
 update operational_workorders set form_data=form_data-'partsTaxKind'-'repairTaxConfirmed',progress_version=progress_version+1
 where id=workorder and (form_data ? 'partsTaxKind' or form_data ? 'repairTaxConfirmed');
 return null;
end $$;
create trigger serialized_repair_tax_changed after insert or update or delete on workorder_serialized_part_usages for each row execute function clear_repair_tax_confirmation();
create trigger aggregate_repair_tax_changed after insert or update or delete on workorder_aggregate_part_usages for each row execute function clear_repair_tax_confirmation();
create function clear_changed_form_tax_confirmation() returns trigger language plpgsql as $$
begin
 if coalesce(new.form_data->'parts','[]'::jsonb) is distinct from coalesce(old.form_data->'parts','[]'::jsonb) then new.form_data=new.form_data-'partsTaxKind'-'repairTaxConfirmed'; end if;
 if new.form_data->>'laborHours' is distinct from old.form_data->>'laborHours' or
   jsonb_build_array(new.form_data->'laborProduct'->>'productId',coalesce(new.form_data->'laborProduct'->>'uomCode','hr')) is distinct from
   jsonb_build_array(old.form_data->'laborProduct'->>'productId',coalesce(old.form_data->'laborProduct'->>'uomCode','hr')) then new.form_data=new.form_data-'laborTaxKind'-'repairTaxConfirmed'; end if;
 return new;
end $$;
create trigger workorder_repair_tax_scope_changed before update of form_data on operational_workorders for each row execute function clear_changed_form_tax_confirmation();
