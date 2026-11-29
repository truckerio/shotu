set local lock_timeout = '5s';

drop view active_part_vehicle_compatibility;
drop view active_workorder_part_fitment;

alter table part_vehicle_compatibility add column catalog_part_id uuid;
alter table part_vehicle_compatibility add column recorded_part_number text;
update part_vehicle_compatibility fit
set catalog_part_id=part.id, recorded_part_number=part.normalized_part_number
from parts_catalog part
where part.company_id=fit.company_id
  and part.manufacturer_part_identity_id=fit.manufacturer_part_identity_id;
alter table part_vehicle_compatibility drop constraint part_vehicle_compatibility_pkey;
alter table part_vehicle_compatibility alter column manufacturer_part_identity_id drop not null;
alter table part_vehicle_compatibility
  add unique (company_id,catalog_part_id,configuration_key),
  add foreign key (company_id,catalog_part_id) references parts_catalog(company_id,id) on delete cascade;

alter table workorder_part_fitment alter column manufacturer_part_identity_id drop not null;
alter table workorder_part_fitment add column recorded_part_number text;
update workorder_part_fitment fit set recorded_part_number=part.normalized_part_number
from parts_catalog part where part.company_id=fit.company_id and part.id=fit.catalog_part_id;
alter table workorder_part_fitment alter column recorded_part_number set not null;
create index workorder_part_fitment_catalog_configuration_idx
  on workorder_part_fitment(company_id,catalog_part_id,configuration_key);

-- An unnamed manufacturer never links two catalog rows. Adding a manufacturer
-- later preserves evidence for the same catalog row and primary number.
create view eligible_fitment_catalog_parts as
select part.id,part.company_id,part.manufacturer_part_identity_id,part.normalized_part_number
from parts_catalog part
where part.manufacturer_part_identity_id is not null or not exists (
  select 1 from parts_catalog other
  where other.company_id=part.company_id and other.normalized_part_number=part.normalized_part_number
    and other.id<>part.id
);

create view active_workorder_part_fitment as
select evidence.*
from workorder_part_fitment evidence
join operational_workorders workorder on workorder.company_id=evidence.company_id and workorder.id=evidence.workorder_id
  and workorder.asset_id=evidence.asset_id and workorder.status in ('closed','odoo_entered')
join eligible_fitment_catalog_parts part on part.company_id=evidence.company_id and part.id=evidence.catalog_part_id
  and (case when evidence.manufacturer_part_identity_id is null then evidence.recorded_part_number=part.normalized_part_number
       else evidence.manufacturer_part_identity_id=part.manufacturer_part_identity_id end)
where exists (
  select 1 from workorder_installed_catalog_parts installed
  where installed.company_id=evidence.company_id and installed.workorder_id=evidence.workorder_id
    and installed.catalog_part_id=evidence.catalog_part_id
);

create view active_part_vehicle_compatibility as
select fit.* from part_vehicle_compatibility fit
where exists (
  select 1 from eligible_fitment_catalog_parts part
  where part.company_id=fit.company_id and part.id=fit.catalog_part_id
    and (case when fit.manufacturer_part_identity_id is null then fit.recorded_part_number=part.normalized_part_number
         else fit.manufacturer_part_identity_id=part.manufacturer_part_identity_id end)
)
and (fit.source_workorder_id is null or exists (
  select 1 from active_workorder_part_fitment evidence
  where evidence.company_id=fit.company_id and evidence.workorder_id=fit.source_workorder_id
    and evidence.catalog_part_id=fit.catalog_part_id and evidence.configuration_key=fit.configuration_key
    and evidence.recorded_at<=fit.confirmed_at
));

create function anchor_part_fitment_on_manufacturer_enrichment() returns trigger language plpgsql as $$
begin
  update part_vehicle_compatibility set manufacturer_part_identity_id=new.manufacturer_part_identity_id
  where company_id=new.company_id and catalog_part_id=new.id
    and manufacturer_part_identity_id is null and recorded_part_number=new.normalized_part_number;

  update workorder_part_fitment set manufacturer_part_identity_id=new.manufacturer_part_identity_id
  where company_id=new.company_id and catalog_part_id=new.id
    and manufacturer_part_identity_id is null and recorded_part_number=new.normalized_part_number;
  return new;
end;
$$;

create trigger parts_catalog_anchor_fitment_on_manufacturer
after update on parts_catalog
for each row when (
  old.manufacturer_part_identity_id is null and new.manufacturer_part_identity_id is not null
  and old.normalized_part_number=new.normalized_part_number
)
execute function anchor_part_fitment_on_manufacturer_enrichment();
