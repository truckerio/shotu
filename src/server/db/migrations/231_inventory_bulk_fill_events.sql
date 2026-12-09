set local lock_timeout = '5s';
set local statement_timeout = '60s';

create table inventory_bulk_fill_events (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  location_id uuid not null,
  asset_id uuid not null,
  catalog_part_id uuid not null,
  source_position_id uuid not null,
  quantity numeric(14,3) not null check (quantity > 0),
  uom_code text not null references units_of_measure(code),
  occurred_at timestamptz not null,
  actor_id uuid not null references user_profiles(id) on delete restrict,
  idempotency_key text not null check (char_length(idempotency_key) between 8 and 128),
  request_hash text not null check (request_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  unique(company_id,id),
  unique(company_id,id,location_id),
  unique(company_id,id,location_id,catalog_part_id,asset_id,uom_code),
  unique(company_id,actor_id,idempotency_key),
  foreign key(company_id,location_id,source_position_id) references inventory_positions(company_id,location_id,id) on delete restrict,
  foreign key(company_id,asset_id) references assets(company_id,id) on delete restrict,
  foreign key(company_id,catalog_part_id) references parts_catalog(company_id,id) on delete restrict,
  check (occurred_at <= created_at)
);

create index inventory_bulk_fills_occurred_idx on inventory_bulk_fill_events(company_id,location_id,occurred_at desc,id desc);
create index inventory_bulk_fills_part_occurred_idx on inventory_bulk_fill_events(company_id,location_id,catalog_part_id,occurred_at desc,id desc);

create table inventory_bulk_fill_cost_allocations (
  company_id uuid not null,
  fill_event_id uuid not null,
  cost_layer_id uuid not null,
  cost_revision_id uuid,
  quantity numeric(14,3) not null check (quantity > 0),
  unit_cost numeric(14,4),
  currency varchar(3),
  cost_source text not null,
  primary key(company_id,fill_event_id,cost_layer_id),
  foreign key(company_id,fill_event_id) references inventory_bulk_fill_events(company_id,id) on delete restrict,
  foreign key(company_id,cost_layer_id) references inventory_aggregate_cost_layers(company_id,id) on delete restrict,
  foreign key(company_id,cost_revision_id) references inventory_aggregate_cost_layer_revisions(company_id,id) on delete restrict,
  check (unit_cost is null or currency is not null)
);

create table inventory_bulk_fill_voids (
  company_id uuid not null,
  fill_event_id uuid not null,
  reason text not null check (char_length(reason) between 1 and 500),
  actor_id uuid not null references user_profiles(id) on delete restrict,
  idempotency_key text not null check (char_length(idempotency_key) between 8 and 128),
  request_hash text not null check (request_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  primary key(company_id,fill_event_id),
  unique(company_id,actor_id,idempotency_key),
  foreign key(company_id,fill_event_id) references inventory_bulk_fill_events(company_id,id) on delete restrict
);

alter table inventory_stock_movements
  add column fill_event_id uuid,
  add constraint inventory_stock_movements_fill_event_fk
    foreign key(company_id,fill_event_id,location_id,catalog_part_id,asset_id,uom_code)
    references inventory_bulk_fill_events(company_id,id,location_id,catalog_part_id,asset_id,uom_code) on delete restrict,
  drop constraint inventory_stock_movements_usage_shape,
  add constraint inventory_stock_movements_usage_shape check (
    (fill_event_id is not null and movement_type in ('issue','return')
      and asset_id is not null and workorder_id is null and usage_id is null and unit_id is null
      and aggregate_usage_id is null and takeoff_item_id is null and stock_task_id is null
      and receipt_id is null and receipt_line_id is null
      and ((movement_type='issue' and quantity_delta<0) or (movement_type='return' and quantity_delta>0)))
    or (fill_event_id is null and (
      (movement_type in ('issue','return') and (
        (unit_id is not null and usage_id is not null and aggregate_usage_id is null and takeoff_item_id is null
          and workorder_id is not null and asset_id is not null)
        or (unit_id is null and usage_id is null and aggregate_usage_id is not null and takeoff_item_id is null
          and workorder_id is not null and asset_id is null)
        or (movement_type='return' and unit_id is null and usage_id is null and aggregate_usage_id is null
          and takeoff_item_id is not null and workorder_id is not null and asset_id is not null)
      ))
      or movement_type not in ('issue','return')
    ))
  );

create unique index inventory_stock_movements_fill_event_idx
  on inventory_stock_movements(company_id,fill_event_id,movement_type) where fill_event_id is not null;

alter table inventory_position_operations
  add column fill_event_id uuid,
  add constraint inventory_position_operations_fill_event_fk
    foreign key(company_id,fill_event_id,location_id) references inventory_bulk_fill_events(company_id,id,location_id) on delete restrict,
  drop constraint inventory_position_operations_command_type_check,
  add constraint inventory_position_operations_command_type_check check (
    (fill_event_id is null and command_type in ('receipt','put_away','move','workorder_pick','workorder_return','count_adjustment','reuse_release','opening_backfill'))
    or (fill_event_id is not null and command_type in ('fill_issue','fill_return')
      and receipt_id is null and count_session_id is null and workorder_id is null)
  );

create unique index inventory_position_operations_fill_event_idx
  on inventory_position_operations(company_id,fill_event_id,command_type) where fill_event_id is not null;

comment on table inventory_bulk_fill_events is 'Explicit physical bulk liquid fills. Existing workorder usage and legacy stock movements are not inferred as fills.';
