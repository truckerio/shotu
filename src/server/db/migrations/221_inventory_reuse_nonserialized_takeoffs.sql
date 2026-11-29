set local lock_timeout = '5s';
set local statement_timeout = '60s';

alter table inventory_aggregate_cost_layers drop constraint inventory_aggregate_cost_layers_source_kind_check;
alter table inventory_aggregate_cost_layers add constraint inventory_aggregate_cost_layers_source_kind_check
  check (source_kind in ('receipt','legacy_unassigned','reconciliation','stock_task','reuse_return'));

create table inventory_reuse_takeoff_items (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete restrict,
  location_id uuid not null,
  catalog_part_id uuid not null,
  uom_code text not null references units_of_measure(code),
  tracking_mode text not null check (tracking_mode in ('quantity','measured_bulk')),
  quantity numeric(18,3) not null default 1 check (quantity > 0),
  serial_number text,
  status text not null default 'removed' check (status in ('removed','received','released','core_returned','scrapped')),
  custody_holder_type text not null default 'handoff' check (custody_holder_type in ('handoff','inventory_location','internal_repair','external_repair','core_vendor','scrap_area','disposed','unknown')),
  custody_location_id uuid,
  custody_bin_location text not null default '',
  custody_external_reference text,
  custody_version integer not null default 1 check (custody_version > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(company_id,id),
  foreign key(company_id,location_id) references locations(company_id,id) on delete restrict,
  foreign key(company_id,catalog_part_id) references parts_catalog(company_id,id) on delete restrict,
  foreign key(company_id,custody_location_id) references locations(company_id,id) on delete restrict,
  check (custody_holder_type <> 'inventory_location' or custody_location_id is not null)
);

create unique index inventory_reuse_takeoff_serial_uidx
  on inventory_reuse_takeoff_items(company_id,location_id,serial_number)
  where serial_number is not null;

alter table inventory_stock_movements
  add column takeoff_item_id uuid,
  add constraint inventory_stock_movements_takeoff_item_fk
    foreign key(company_id,takeoff_item_id) references inventory_reuse_takeoff_items(company_id,id) on delete restrict,
  drop constraint inventory_stock_movements_usage_shape,
  add constraint inventory_stock_movements_usage_shape check (
    (movement_type in ('issue','return') and (
      (unit_id is not null and usage_id is not null and aggregate_usage_id is null and takeoff_item_id is null
        and workorder_id is not null and asset_id is not null)
      or
      (unit_id is null and usage_id is null and aggregate_usage_id is not null and takeoff_item_id is null
        and workorder_id is not null and asset_id is null)
      or
      (movement_type='return' and unit_id is null and usage_id is null and aggregate_usage_id is null and takeoff_item_id is not null
        and workorder_id is not null and asset_id is not null)
    ))
    or movement_type not in ('issue','return')
  );

alter table inventory_reuse_cases
  add column takeoff_item_id uuid,
  alter column unit_id drop not null,
  alter column usage_id drop not null,
  alter column installation_status drop not null;

alter table inventory_reuse_cases
  add constraint inventory_reuse_cases_takeoff_item_fk
  foreign key(company_id,takeoff_item_id) references inventory_reuse_takeoff_items(company_id,id) on delete restrict;

do $$
declare constraint_name text;
begin
  for constraint_name in
    select conname from pg_constraint
    where conrelid='inventory_reuse_cases'::regclass and contype='c'
      and pg_get_constraintdef(oid) like '%installation_status%original_workorder_id%'
  loop
    execute format('alter table inventory_reuse_cases drop constraint %I',constraint_name);
  end loop;
end $$;

alter table inventory_reuse_cases add constraint inventory_reuse_cases_identity_shape check (
  (takeoff_item_id is null and unit_id is not null and usage_id is not null and installation_status is not null)
  or
  (takeoff_item_id is not null and unit_id is null and usage_id is null and installation_status is null)
);
alter table inventory_reuse_cases add constraint inventory_reuse_cases_installation_history_shape check (
  installation_status is null
  or installation_status='installed_pending_approval'
  or original_workorder_id<>removal_workorder_id
);

create unique index inventory_reuse_one_open_takeoff_case
  on inventory_reuse_cases(company_id,takeoff_item_id)
  where takeoff_item_id is not null and status not in ('released','core_returned','scrapped');

create table inventory_reuse_takeoff_events (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete restrict,
  takeoff_item_id uuid not null,
  event_type text not null check (event_type in ('removed','reuse_received','reuse_hold','reuse_released','reuse_routed','reuse_repair_started','reuse_repair_completed','reuse_core_returned','reuse_scrapped','reuse_quarantine_resolved')),
  actor_id uuid not null references user_profiles(id) on delete restrict,
  case_id uuid not null,
  workorder_id uuid not null,
  asset_id uuid not null,
  details jsonb not null default '{}',
  created_at timestamptz not null default now(),
  foreign key(company_id,takeoff_item_id) references inventory_reuse_takeoff_items(company_id,id) on delete restrict,
  foreign key(company_id,case_id) references inventory_reuse_cases(company_id,id) on delete restrict,
  foreign key(company_id,workorder_id) references operational_workorders(company_id,id) on delete restrict,
  foreign key(company_id,asset_id) references assets(company_id,id) on delete restrict
);

create index inventory_reuse_takeoff_events_timeline_idx
  on inventory_reuse_takeoff_events(company_id,takeoff_item_id,created_at,id);

comment on table inventory_reuse_takeoff_items is
  'Individual custody identity for a physically removed non-serialized part. It is not a receipt, cost layer, serialized stock unit, or proof of prior installation.';
comment on column inventory_reuse_takeoff_items.quantity is
  'Physical quantity represented by this custody identity in the catalog UOM: one individual quantity-tracked part or the explicitly measured bulk quantity.';
