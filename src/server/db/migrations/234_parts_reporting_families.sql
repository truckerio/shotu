set local lock_timeout = '5s';
set local statement_timeout = '60s';

create table parts_catalog_reporting_families (
  company_id uuid not null references companies(id),
  catalog_part_id uuid not null,
  family_code text check (family_code in ('def','engine_oil','coolant','fuel_filter','oil_filter','air_filter','tire','brake')),
  version integer not null check (version > 0),
  assigned_by uuid not null references user_profiles(id),
  updated_at timestamptz not null default now(),
  primary key(company_id,catalog_part_id),
  foreign key(company_id,catalog_part_id) references parts_catalog(company_id,id)
);
create index parts_catalog_reporting_family_members on parts_catalog_reporting_families(company_id,family_code,catalog_part_id) where family_code is not null;

create table parts_catalog_reporting_family_events (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null,
  catalog_part_id uuid not null,
  version integer not null,
  family_code text,
  created_by uuid not null references user_profiles(id),
  request_id uuid not null,
  request_hash text not null check (request_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  foreign key(company_id,catalog_part_id) references parts_catalog(company_id,id),
  unique(company_id,catalog_part_id,version),
  unique(company_id,catalog_part_id,request_id)
);
create trigger parts_reporting_family_history_immutable before update or delete on parts_catalog_reporting_family_events
  for each row execute function reject_workorder_work_log_history_mutation();
comment on table parts_catalog_reporting_families is 'Manually reviewed reporting groups. Unclassified parts are not inferred into a family by name; assigning a family never changes stock or converts units.';
