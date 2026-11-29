create table workorder_part_fitment (
  company_id uuid not null,
  workorder_id uuid not null,
  asset_id uuid not null,
  catalog_part_id uuid not null,
  manufacturer_part_identity_id uuid not null references manufacturer_part_identities(id),
  configuration_key text not null,
  configuration jsonb not null,
  label text not null,
  recorded_at timestamptz not null default now(),
  primary key (company_id, workorder_id, catalog_part_id),
  foreign key (company_id, workorder_id) references operational_workorders(company_id, id) on delete cascade,
  foreign key (company_id, asset_id) references assets(company_id, id) on delete restrict,
  foreign key (company_id, catalog_part_id) references parts_catalog(company_id, id) on delete restrict,
  check (configuration_key = md5(configuration::text))
);

create index workorder_part_fitment_configuration_idx
  on workorder_part_fitment(company_id, configuration_key, manufacturer_part_identity_id);

-- Use recorded installation/consumption rather than draft lines or stock reservations.
create view workorder_installed_catalog_parts as
select usage.company_id, usage.workorder_id, usage.catalog_part_id
from workorder_serialized_part_usages usage
join operational_workorders workorder on workorder.company_id=usage.company_id and workorder.id=usage.workorder_id
  and workorder.asset_id=usage.asset_id
where usage.status='installed'
union
select usage.company_id, usage.workorder_id, usage.catalog_part_id
from workorder_aggregate_part_usages usage
where usage.status='consumed' and usage.quantity+usage.adjustment_total>0
  and (usage.tracking_mode='quantity' or exists (
    select 1 from workorder_aggregate_part_usage_events event
    where event.company_id=usage.company_id and event.usage_id=usage.id
      and event.event_type='installed_pending_approval' and event.created_at=usage.pending_at
      and event.details @> '{"installationConfirmed":true}'::jsonb
  ))
union
select workorder.company_id, request.workorder_id, request.catalog_part_id
from part_allocations allocation
join workorder_part_requests request on request.id=allocation.part_request_id
join operational_workorders workorder on workorder.id=request.workorder_id
where allocation.status='installed' and allocation.quantity>0
  and request.approval_status='approved' and request.catalog_part_id is not null;

create view active_workorder_part_fitment as
select evidence.*
from workorder_part_fitment evidence
join operational_workorders workorder on workorder.company_id=evidence.company_id and workorder.id=evidence.workorder_id
  and workorder.asset_id=evidence.asset_id and workorder.status in ('closed','odoo_entered')
join parts_catalog part on part.company_id=evidence.company_id and part.id=evidence.catalog_part_id
  and part.manufacturer_part_identity_id=evidence.manufacturer_part_identity_id
where exists (
  select 1 from workorder_installed_catalog_parts installed
  where installed.company_id=evidence.company_id and installed.workorder_id=evidence.workorder_id
    and installed.catalog_part_id=evidence.catalog_part_id
);

alter table part_vehicle_compatibility add column source_workorder_id uuid;
alter table part_vehicle_compatibility
  add foreign key (company_id, source_workorder_id) references operational_workorders(company_id, id) on delete cascade;

create view active_part_vehicle_compatibility as
select fit.*
from part_vehicle_compatibility fit
where fit.source_workorder_id is null or exists (
  select 1 from active_workorder_part_fitment evidence
  where evidence.company_id=fit.company_id and evidence.workorder_id=fit.source_workorder_id
    and evidence.manufacturer_part_identity_id=fit.manufacturer_part_identity_id
    and evidence.configuration_key=fit.configuration_key
    and evidence.recorded_at<=fit.confirmed_at
);
