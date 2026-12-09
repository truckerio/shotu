set local lock_timeout = '5s';
set local statement_timeout = '60s';

create table inventory_workorder_bulk_fill_events (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  location_id uuid not null,
  catalog_part_id uuid not null,
  asset_id uuid not null,
  workorder_id uuid not null,
  aggregate_usage_id uuid not null,
  stock_issue_id uuid not null,
  quantity numeric(14,3) not null check(quantity>0),
  uom_code text not null references units_of_measure(code),
  occurred_at timestamptz not null,
  actor_id uuid not null references user_profiles(id) on delete restrict,
  idempotency_key text not null check(char_length(idempotency_key) between 8 and 128),
  request_hash text not null check(request_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  unique(company_id,id),
  unique(company_id,actor_id,idempotency_key),
  foreign key(company_id,location_id) references locations(company_id,id) on delete restrict,
  foreign key(company_id,catalog_part_id) references parts_catalog(company_id,id) on delete restrict,
  foreign key(company_id,asset_id) references assets(company_id,id) on delete restrict,
  foreign key(company_id,workorder_id) references operational_workorders(company_id,id) on delete restrict,
  foreign key(company_id,aggregate_usage_id) references workorder_aggregate_part_usages(company_id,id) on delete restrict,
  foreign key(company_id,stock_issue_id) references inventory_stock_movements(company_id,id) on delete restrict,
  check(occurred_at<=created_at)
);

create index inventory_workorder_fill_scope_idx
  on inventory_workorder_bulk_fill_events(company_id,location_id,occurred_at desc,id desc);
create index inventory_workorder_fill_usage_idx
  on inventory_workorder_bulk_fill_events(company_id,aggregate_usage_id);
create index inventory_workorder_fill_order_idx
  on inventory_workorder_bulk_fill_events(company_id,workorder_id);

create table inventory_workorder_bulk_fill_retirements (
  company_id uuid not null,
  fill_event_id uuid not null,
  kind text not null check(kind in ('manual_void','source_reversed','source_over_capacity','source_scope_changed')),
  reason text not null check(char_length(reason) between 1 and 500),
  actor_id uuid references user_profiles(id) on delete restrict,
  idempotency_key text check(char_length(idempotency_key) between 8 and 128),
  request_hash text check(request_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  primary key(company_id,fill_event_id),
  unique(company_id,actor_id,idempotency_key),
  foreign key(company_id,fill_event_id) references inventory_workorder_bulk_fill_events(company_id,id) on delete restrict,
  check((kind='manual_void' and actor_id is not null and idempotency_key is not null and request_hash is not null)
    or (kind<>'manual_void' and idempotency_key is null and request_hash is null))
);

create index workorder_aggregate_bulk_fill_candidates_idx
  on workorder_aggregate_part_usages(company_id,location_id,catalog_part_id,consumed_at desc,id)
  where status='consumed' and tracking_mode='measured_bulk';

-- This source shares the existing Workorder's one stock issue.
create view inventory_workorder_bulk_fill_sources as
select u.company_id,u.location_id,u.id as aggregate_usage_id,u.catalog_part_id,w.asset_id,
  w.id as workorder_id,w.serial as workorder_serial,w.created_at as workorder_created_at,
  u.consumed_at,u.uom_code,u.quantity+u.adjustment_total as net_quantity,m.id as stock_issue_id
from workorder_aggregate_part_usages u
join operational_workorders w on w.company_id=u.company_id and w.id=u.workorder_id and w.location_id=u.location_id
join assets a on a.company_id=w.company_id and a.id=w.asset_id and a.customer_account_id is null
join units_of_measure unit on unit.code=u.uom_code and unit.category='liquid_volume'
join inventory_stock_movements m on m.company_id=u.company_id
  and m.idempotency_key='aggregate-consume:'||u.id::text
  and m.aggregate_usage_id=u.id and m.workorder_id=u.workorder_id
  and m.location_id=u.location_id and m.catalog_part_id=u.catalog_part_id and m.uom_code=u.uom_code
  and m.movement_type='issue' and m.quantity_delta=-u.quantity
where u.status='consumed' and u.tracking_mode='measured_bulk'
  and u.quantity+u.adjustment_total>0 and w.status in ('closed','odoo_entered')
  and lower(a.unit_type) in ('truck','tractor','vehicle','trailer','equipment');

create function inventory_guard_workorder_bulk_fill() returns trigger language plpgsql as $$
declare
  capacity numeric;
  annotated numeric;
begin
  perform 1 from operational_workorders w where w.company_id=new.company_id and w.id=new.workorder_id
    for no key update nowait;
  perform 1 from workorder_aggregate_part_usages u where u.company_id=new.company_id and u.id=new.aggregate_usage_id
    for update nowait;
  select source.net_quantity into capacity from inventory_workorder_bulk_fill_sources source
    where source.company_id=new.company_id and source.location_id=new.location_id and source.catalog_part_id=new.catalog_part_id
      and source.workorder_id=new.workorder_id and source.aggregate_usage_id=new.aggregate_usage_id
      and source.stock_issue_id=new.stock_issue_id and source.asset_id=new.asset_id and source.uom_code=new.uom_code
      and new.occurred_at between source.workorder_created_at and source.consumed_at;
  if capacity is null then
    raise exception using errcode='23514', constraint='inventory_workorder_bulk_fill_source',
      message='An approved measured-liquid issue must support the fill date and source.';
  end if;
  select coalesce(sum(e.quantity),0) into annotated from inventory_workorder_bulk_fill_events e
    where e.company_id=new.company_id and e.aggregate_usage_id=new.aggregate_usage_id
      and not exists(select 1 from inventory_workorder_bulk_fill_retirements r where r.company_id=e.company_id and r.fill_event_id=e.id);
  if annotated+new.quantity>capacity then
    raise exception using errcode='23514', constraint='inventory_workorder_bulk_fill_capacity',
      message='Fill quantities exceed the approved measured usage.';
  end if;
  return new;
end;
$$;
create trigger inventory_workorder_bulk_fill_source_guard before insert on inventory_workorder_bulk_fill_events
  for each row execute function inventory_guard_workorder_bulk_fill();

create function inventory_retire_workorder_bulk_fills_for_usage() returns trigger language plpgsql as $$
declare
  retirement_kind text;
  explanation text;
  annotated numeric;
begin
  if old.status<>'consumed' then return new; end if;
  select coalesce(sum(e.quantity),0) into annotated from inventory_workorder_bulk_fill_events e
    where e.company_id=new.company_id and e.aggregate_usage_id=new.id
      and not exists(select 1 from inventory_workorder_bulk_fill_retirements r where r.company_id=e.company_id and r.fill_event_id=e.id);
  if annotated=0 then return new; end if;
  if new.status<>'consumed' then
    retirement_kind := 'source_reversed';
    explanation := 'The Workorder usage was reversed. Verify the fill records before entering them again.';
  elsif annotated>new.quantity+new.adjustment_total then
    retirement_kind := 'source_over_capacity';
    explanation := 'The adjusted Workorder amount no longer supports these fill records. Verify the actual fills.';
  else
    return new;
  end if;
  insert into inventory_workorder_bulk_fill_retirements(company_id,fill_event_id,kind,reason,actor_id)
    select e.company_id,e.id,retirement_kind,explanation,new.finalized_by_user_id
    from inventory_workorder_bulk_fill_events e where e.company_id=new.company_id and e.aggregate_usage_id=new.id
    on conflict(company_id,fill_event_id) do nothing;
  return new;
end;
$$;
create trigger inventory_workorder_bulk_fill_usage_correction after update of status,adjustment_total on workorder_aggregate_part_usages
  for each row when (old.status is distinct from new.status or old.adjustment_total is distinct from new.adjustment_total)
  execute function inventory_retire_workorder_bulk_fills_for_usage();

create function inventory_retire_workorder_bulk_fills_for_scope() returns trigger language plpgsql as $$
begin
  insert into inventory_workorder_bulk_fill_retirements(company_id,fill_event_id,kind,reason)
    select e.company_id,e.id,'source_scope_changed','The Workorder unit or yard changed. Verify the original fill evidence.'
    from inventory_workorder_bulk_fill_events e where e.company_id=old.company_id and e.workorder_id=old.id
    on conflict(company_id,fill_event_id) do nothing;
  return new;
end;
$$;
create trigger inventory_workorder_bulk_fill_scope_correction after update of location_id,asset_id on operational_workorders
  for each row when (old.location_id is distinct from new.location_id or old.asset_id is distinct from new.asset_id)
  execute function inventory_retire_workorder_bulk_fills_for_scope();

create view inventory_bulk_fill_evidence as
select e.id,e.company_id,e.location_id,e.catalog_part_id,e.asset_id,e.quantity,e.uom_code,e.occurred_at,e.created_at,e.actor_id,
  'standalone'::text source_kind,null::uuid workorder_id,null::uuid aggregate_usage_id,
  issue.id stock_issue_id,returned.id stock_return_id,e.source_position_id,
  case when v.fill_event_id is null then 'confirmed' else 'voided' end evidence_status,
  v.created_at retired_at,v.reason retired_reason
from inventory_bulk_fill_events e
join inventory_stock_movements issue on issue.company_id=e.company_id and issue.fill_event_id=e.id
  and issue.movement_type='issue' and issue.quantity_delta=-e.quantity
left join inventory_bulk_fill_voids v on v.company_id=e.company_id and v.fill_event_id=e.id
left join inventory_stock_movements returned on returned.company_id=e.company_id and returned.fill_event_id=e.id
  and returned.movement_type='return' and returned.quantity_delta=e.quantity
union all
select e.id,e.company_id,e.location_id,e.catalog_part_id,e.asset_id,e.quantity,e.uom_code,e.occurred_at,e.created_at,e.actor_id,
  'workorder'::text,e.workorder_id,e.aggregate_usage_id,e.stock_issue_id,null::uuid,null::uuid,
  case when r.kind='manual_void' then 'voided'
    when r.kind is not null or source.stock_issue_id is null then 'needs_review' else 'confirmed' end,
  r.created_at,coalesce(r.reason,case when source.stock_issue_id is null then 'The original Workorder stock issue is no longer eligible.' end)
from inventory_workorder_bulk_fill_events e
left join inventory_workorder_bulk_fill_retirements r on r.company_id=e.company_id and r.fill_event_id=e.id
left join inventory_workorder_bulk_fill_sources source on source.company_id=e.company_id and source.aggregate_usage_id=e.aggregate_usage_id
  and source.stock_issue_id=e.stock_issue_id and source.location_id=e.location_id and source.asset_id=e.asset_id;

create view inventory_confirmed_bulk_fill_events as
select * from inventory_bulk_fill_evidence where evidence_status='confirmed';

comment on view inventory_confirmed_bulk_fill_events is
  'Explicit fill counts only. Workorder-linked annotations use the original Workorder issue and must never be added to consumed quantities or costs.';
