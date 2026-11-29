set local lock_timeout = '5s';
set local statement_timeout = '60s';

alter table inventory_aggregate_cost_layers
  drop constraint inventory_aggregate_cost_layers_source_kind_check,
  add constraint inventory_aggregate_cost_layers_source_kind_check
    check (source_kind in ('receipt','legacy_unassigned','reconciliation','stock_task','reuse_return','position_count'));

create table inventory_position_count_cost_allocations (
  company_id uuid not null references companies(id) on delete cascade,
  operation_id uuid not null,
  count_line_id uuid not null,
  allocation_ordinal integer not null check (allocation_ordinal > 0),
  cost_layer_id uuid not null,
  cost_revision_id uuid,
  quantity_delta numeric(18,3) not null check (quantity_delta <> 0),
  unit_cost numeric(14,4) check (unit_cost is null or unit_cost >= 0),
  currency varchar(3) check (currency is null or currency ~ '^[A-Z]{3}$'),
  cost_source varchar(24) not null,
  created_at timestamptz not null default now(),
  primary key(company_id,operation_id,count_line_id,allocation_ordinal),
  constraint inventory_position_count_cost_operation_fk foreign key(company_id,operation_id)
    references inventory_position_operations(company_id,id) on delete restrict,
  constraint inventory_position_count_cost_line_fk foreign key(company_id,count_line_id)
    references inventory_position_count_lines(company_id,id) on delete restrict,
  constraint inventory_position_count_cost_layer_fk foreign key(company_id,cost_layer_id)
    references inventory_aggregate_cost_layers(company_id,id) on delete restrict,
  constraint inventory_position_count_cost_revision_fk foreign key(company_id,cost_revision_id)
    references inventory_aggregate_cost_layer_revisions(company_id,id) on delete restrict,
  constraint inventory_position_count_cost_snapshot_shape check (unit_cost is null or currency is not null)
);

comment on table inventory_position_count_cost_allocations is
  'Immutable FCFS cost-layer allocations for an applied physical position count. Positive quantities are new unknown-cost count stock; negative quantities identify the exact same-bin layers reduced.';
