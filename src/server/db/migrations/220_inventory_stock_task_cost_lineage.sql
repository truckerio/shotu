set local lock_timeout = '5s';
set local statement_timeout = '60s';

alter table inventory_aggregate_cost_layers
  drop constraint inventory_aggregate_cost_layers_source_kind_check,
  add constraint inventory_aggregate_cost_layers_source_kind_check
    check (source_kind in ('receipt','legacy_unassigned','reconciliation','stock_task')),
  drop constraint inventory_aggregate_cost_layer_cost_shape,
  add constraint inventory_aggregate_cost_layer_cost_shape
    check (unit_cost is null or currency is not null);

create table inventory_stock_task_cost_allocations (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  task_id uuid not null,
  allocation_ordinal integer not null check (allocation_ordinal > 0),
  source_cost_layer_id uuid not null,
  source_cost_revision_id uuid,
  source_position_id uuid not null,
  source_received_at timestamptz not null,
  dispatched_quantity numeric(18,3) not null check (dispatched_quantity > 0),
  pending_quantity numeric(18,3) not null default 0 check (pending_quantity >= 0),
  available_quantity numeric(18,3) not null default 0 check (available_quantity >= 0),
  returned_quantity numeric(18,3) not null default 0 check (returned_quantity >= 0),
  held_quantity numeric(18,3) not null default 0 check (held_quantity >= 0),
  lost_quantity numeric(18,3) not null default 0 check (lost_quantity >= 0),
  scrapped_quantity numeric(18,3) not null default 0 check (scrapped_quantity >= 0),
  unit_cost numeric(14,4) check (unit_cost is null or unit_cost >= 0),
  currency varchar(3) check (currency is null or currency ~ '^[A-Z]{3}$'),
  cost_source varchar(24) not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint inventory_stock_task_cost_task_fk foreign key(company_id,task_id)
    references inventory_stock_tasks(company_id,id) on delete restrict,
  constraint inventory_stock_task_cost_layer_fk foreign key(company_id,source_cost_layer_id)
    references inventory_aggregate_cost_layers(company_id,id) on delete restrict,
  constraint inventory_stock_task_cost_revision_fk foreign key(company_id,source_cost_revision_id)
    references inventory_aggregate_cost_layer_revisions(company_id,id) on delete restrict,
  constraint inventory_stock_task_cost_position_fk foreign key(company_id,source_position_id)
    references inventory_positions(company_id,id) on delete restrict,
  constraint inventory_stock_task_cost_snapshot_shape check (
    unit_cost is null or currency is not null
  ),
  constraint inventory_stock_task_cost_conservation check (
    dispatched_quantity = pending_quantity + available_quantity + returned_quantity
      + held_quantity + lost_quantity + scrapped_quantity
  ),
  unique(company_id,id),
  unique(company_id,task_id,allocation_ordinal)
);

create index inventory_stock_task_cost_pending_idx
  on inventory_stock_task_cost_allocations(company_id,task_id,allocation_ordinal)
  where pending_quantity > 0;
create table inventory_stock_task_cost_holds (
  company_id uuid not null references companies(id) on delete cascade,
  allocation_id uuid not null,
  held_task_id uuid not null,
  quantity numeric(18,3) not null check (quantity >= 0),
  updated_at timestamptz not null default now(),
  primary key(company_id,allocation_id,held_task_id),
  constraint inventory_stock_task_cost_hold_allocation_fk foreign key(company_id,allocation_id)
    references inventory_stock_task_cost_allocations(company_id,id) on delete restrict,
  constraint inventory_stock_task_cost_hold_task_fk foreign key(company_id,held_task_id)
    references inventory_stock_tasks(company_id,id) on delete restrict
);

create index inventory_stock_task_cost_hold_task_idx
  on inventory_stock_task_cost_holds(company_id,held_task_id,allocation_id) where quantity > 0;

create table inventory_stock_task_cost_receipts (
  company_id uuid not null references companies(id) on delete cascade,
  allocation_id uuid not null,
  cost_layer_id uuid not null,
  position_id uuid not null,
  disposition varchar(16) not null check (disposition in ('received','returned','released')),
  quantity numeric(18,3) not null check (quantity > 0),
  created_at timestamptz not null default now(),
  primary key(company_id,cost_layer_id),
  constraint inventory_stock_task_cost_receipt_allocation_fk foreign key(company_id,allocation_id)
    references inventory_stock_task_cost_allocations(company_id,id) on delete restrict,
  constraint inventory_stock_task_cost_receipt_layer_fk foreign key(company_id,cost_layer_id)
    references inventory_aggregate_cost_layers(company_id,id) on delete restrict,
  constraint inventory_stock_task_cost_receipt_position_fk foreign key(company_id,position_id)
    references inventory_positions(company_id,id) on delete restrict
);

-- Historical aggregate transfers and damage tasks did not move batch cost. Do
-- not invent a receipt allocation after the fact: mark only objectively
-- mismatched local balances so position reservation and stock-task writers fail
-- closed until an operator performs explicit reconciliation.
with aggregate_state as (
  select item.company_id,item.location_id,item.id inventory_item_id,item.catalog_part_id,
         item.quantity_on_hand physical_quantity,
         coalesce((select sum(layer.quantity_on_hand) from inventory_aggregate_cost_layers layer
           where layer.company_id=item.company_id and layer.location_id=item.location_id
             and layer.catalog_part_id=item.catalog_part_id and layer.uom_code=item.uom_code),0) cost_quantity,
         coalesce((select sum(placement.quantity_on_hand)
           from inventory_aggregate_cost_layer_positions placement
           join inventory_aggregate_cost_layers layer on layer.company_id=placement.company_id and layer.id=placement.cost_layer_id
           where placement.company_id=item.company_id and placement.location_id=item.location_id
             and layer.catalog_part_id=item.catalog_part_id and layer.uom_code=item.uom_code),0) positioned_cost_quantity,
         exists(
           select 1 from (
             select position_id,sum(quantity) quantity
             from inventory_position_balances
             where company_id=item.company_id and location_id=item.location_id
               and inventory_item_id=item.id
             group by position_id
           ) physical_position
           full join (
             select placement.position_id,sum(placement.quantity_on_hand) quantity
             from inventory_aggregate_cost_layer_positions placement
             join inventory_aggregate_cost_layers layer
               on layer.company_id=placement.company_id and layer.id=placement.cost_layer_id
             where placement.company_id=item.company_id and placement.location_id=item.location_id
               and layer.catalog_part_id=item.catalog_part_id and layer.uom_code=item.uom_code
             group by placement.position_id
           ) cost_position using(position_id)
           where coalesce(physical_position.quantity,0)<>coalesce(cost_position.quantity,0)
         ) position_mismatch
  from inventory_items item join parts_catalog catalog
    on catalog.company_id=item.company_id and catalog.id=item.catalog_part_id
  where item.source_provider='local' and catalog.tracking_mode in ('quantity','measured_bulk')
)
insert into inventory_position_reconciliation_exceptions(
  company_id,location_id,inventory_item_id,catalog_part_id,exception_code,details
)
select state.company_id,state.location_id,state.inventory_item_id,state.catalog_part_id,
       'stock_task_cost_lineage_mismatch',jsonb_build_object(
         'physicalQuantity',state.physical_quantity::text,
         'costQuantity',state.cost_quantity::text,
         'positionedCostQuantity',state.positioned_cost_quantity::text,
         'positionMismatch',state.position_mismatch,
         'resolution','Reconcile physical stock and batch cost without inferring historical transfer receipts.'
       )
from aggregate_state state
where state.physical_quantity<>state.cost_quantity
   or (state.positioned_cost_quantity>0 and state.position_mismatch)
on conflict(company_id,inventory_item_id,exception_code) do nothing;

comment on table inventory_stock_task_cost_allocations is
  'Immutable dispatch cost snapshots plus conserved custody quantities for aggregate stock tasks. Missing rows require reconciliation; historical lineage is never guessed.';
comment on table inventory_stock_task_cost_receipts is
  'Transfer, return, and damage-release child layers tied to the exact dispatch allocation snapshot.';
