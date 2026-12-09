set local lock_timeout = '5s';
set local statement_timeout = '60s';

create unique index workorder_labor_revision_scope_unique
  on workorder_labor_entry_revisions(company_id,workorder_id,id);

-- Prospective verification only. Older jobs retain unknown component coverage.
create table workorder_repair_cost_events (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null,
  location_id uuid not null,
  workorder_id uuid not null,
  sequence integer not null check (sequence > 0),
  kind text not null check (kind in ('labor','vendor_bill','vendor_correction','vendor_reversal','review')),
  created_by uuid not null references user_profiles(id),
  request_id uuid not null,
  request_hash text not null check (request_hash ~ '^[0-9a-f]{64}$'),
  evidence_reference text not null check (char_length(btrim(evidence_reference)) between 2 and 240),
  amount numeric(18,4) check (amount >= 0),
  currency text check (currency ~ '^[A-Z]{3}$'),
  labor_revision_id uuid,
  vendor_name text,
  bill_reference text,
  bill_line text,
  reverses_id uuid,
  corrects_id uuid,
  coverage jsonb,
  source_fingerprint text check (source_fingerprint ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  foreign key (company_id,workorder_id) references operational_workorders(company_id,id),
  foreign key (company_id,location_id) references locations(company_id,id),
  unique (company_id,workorder_id,id),
  unique (company_id,location_id,workorder_id,sequence),
  unique (company_id,location_id,workorder_id,request_id),
  foreign key (company_id,workorder_id,labor_revision_id)
    references workorder_labor_entry_revisions(company_id,workorder_id,id),
  foreign key (company_id,workorder_id,reverses_id)
    references workorder_repair_cost_events(company_id,workorder_id,id),
  foreign key (company_id,workorder_id,corrects_id)
    references workorder_repair_cost_events(company_id,workorder_id,id),
  constraint repair_cost_shape check (
    (kind='review' and amount is null and currency is null and coverage is not null and jsonb_typeof(coverage)='object')
    or (kind<>'review' and amount is not null and currency is not null and coverage is null)
  ),
  constraint repair_cost_review_source_shape check ((kind='review') = (source_fingerprint is not null)),
  constraint repair_cost_labor_shape check ((kind='labor') = (labor_revision_id is not null)),
  constraint repair_cost_reverse_shape check ((kind='vendor_reversal') = (reverses_id is not null)),
  constraint repair_cost_correction_shape check ((kind='vendor_correction') = (corrects_id is not null)),
  constraint repair_cost_bill_shape check (
    (kind='vendor_bill' and vendor_name is not null and bill_reference is not null and bill_line is not null)
    or (kind<>'vendor_bill' and vendor_name is null and bill_reference is null and bill_line is null)
  )
);

create unique index repair_cost_unique_vendor_line
  on workorder_repair_cost_events (company_id,lower(btrim(vendor_name)),lower(btrim(bill_reference)),lower(btrim(bill_line)))
  where kind='vendor_bill';

create unique index repair_cost_once_reversed
  on workorder_repair_cost_events (company_id,workorder_id,reverses_id)
  where kind='vendor_reversal';

create index repair_cost_vendor_corrections
  on workorder_repair_cost_events (company_id,workorder_id,corrects_id,sequence desc)
  where kind='vendor_correction';

create trigger workorder_repair_cost_events_immutable
  before update or delete on workorder_repair_cost_events
  for each row execute function reject_workorder_work_log_history_mutation();

comment on table workorder_repair_cost_events is
  'Reviewed actual labor, outsourced repair bill lines, corrections, reversals, and component attestations. These events neither invoice customers nor post inventory.';


-- Purchasing records receipt allocations against a bill, without a service-line
-- crosswalk. A matched header therefore cannot certify a separate service line.
create function workorder_repair_cost_stock_bill_match(tenant uuid, vendor text, bill_reference text)
returns boolean language sql stable as $$
  select exists (
    select 1 from inventory_supplier_bills b
    join inventory_suppliers s on s.company_id=b.company_id and s.id=b.supplier_id
    join inventory_bill_receipt_allocations a on a.company_id=b.company_id and a.bill_id=b.id
    where b.company_id=tenant and lower(btrim(s.name))=lower(btrim(vendor))
      and lower(btrim(b.reference))=lower(btrim(bill_reference))
  ) or exists (
    select 1 from inventory_purchase_bill_documents file
    join inventory_purchase_orders po on po.company_id=file.company_id and po.id=file.order_id
    join inventory_suppliers s on s.company_id=po.company_id and s.id=po.supplier_id
    where file.company_id=tenant and lower(btrim(s.name))=lower(btrim(vendor))
      and lower(btrim(file.reference))=lower(btrim(bill_reference))
  )
$$;

-- Bind attestation to effective source identities rather than the date of review.
-- Movement deltas, cost corrections, labor revisions, and late bill matches are
-- visible even when the source dates predate the review.
create function workorder_repair_cost_fingerprint(tenant uuid, yard uuid, job uuid)
returns text language sql stable as $$
  with evidence(key, record) as (
    select 'aggregate:'||a.id, jsonb_build_array(a.location_id,a.status,a.quantity,a.adjustment_total,a.uom_code,a.consumed_at at time zone 'UTC')
    from workorder_aggregate_part_usages a where a.company_id=tenant and a.workorder_id=job
    union all
    select 'aggregate-cost:'||a.id||':'||c.cost_layer_id,
      jsonb_build_array(c.quantity,c.status,layer.uom_code,layer.unit_cost,layer.currency,line.unit_cost,line.currency,revision.id)
    from workorder_aggregate_part_usages a
    join inventory_aggregate_usage_cost_allocations c on c.company_id=a.company_id and c.usage_id=a.id
    join inventory_aggregate_cost_layers layer on layer.company_id=c.company_id and layer.id=c.cost_layer_id
    left join inventory_receipt_lines line on line.company_id=layer.company_id and line.id=layer.receipt_line_id
    left join lateral (
      select r.id from inventory_aggregate_cost_layer_revisions r
      where r.company_id=layer.company_id and r.cost_layer_id=layer.id order by r.version desc limit 1
    ) revision on true
    where a.company_id=tenant and a.workorder_id=job
    union all
    select 'serialized:'||u.id,
      jsonb_build_array(u.location_id,u.status,u.unit_id,u.uom_code,line.id,line.uom_code,line.unit_cost,line.currency)
    from workorder_serialized_part_usages u
    left join inventory_serialized_units unit on unit.company_id=u.company_id and unit.id=u.unit_id
    left join inventory_receipt_lines line on line.company_id=unit.company_id and line.id=unit.receipt_line_id
    where u.company_id=tenant and u.workorder_id=job
    union all
    select 'serialized-event:'||e.id, jsonb_build_array(e.event_type,e.created_at at time zone 'UTC')
    from workorder_serialized_part_usages u
    join inventory_unit_events e on e.company_id=u.company_id and e.usage_id=u.id
    where u.company_id=tenant and u.workorder_id=job and e.event_type in ('installed','installed_pending_approval')
    union all
    select 'serialized-reuse:'||r.id, jsonb_build_array(r.installation_status)
    from workorder_serialized_part_usages u
    join inventory_reuse_cases r on r.company_id=u.company_id and r.usage_id=u.id
    where u.company_id=tenant and u.workorder_id=job
    union all
    select 'serialized-issue:'||m.id, jsonb_build_array(m.quantity_delta,m.idempotency_key)
    from workorder_serialized_part_usages u
    join inventory_stock_movements m on m.company_id=u.company_id and m.usage_id=u.id
    where u.company_id=tenant and u.workorder_id=job and m.movement_type='issue'
    union all
    select 'manual:'||e.evidence_id,jsonb_build_array(e.original_hash,amendment.id,amendment.action)
    from workorder_manual_part_evidence e
    left join lateral (
      select a.id,a.action from workorder_manual_part_amendments a
      where a.company_id=e.company_id and a.workorder_id=e.workorder_id and a.evidence_id=e.evidence_id
      order by a.created_at desc,a.id desc limit 1
    ) amendment on true
    where e.company_id=tenant and e.workorder_id=job
    union all
    select 'labor:'||e.id, jsonb_build_array(e.version,e.minutes,e.work_date)
    from workorder_labor_entries e where e.company_id=tenant and e.workorder_id=job
    union all
    select 'cost-event:'||e.id, jsonb_build_array(e.location_id,e.kind,
      case when e.kind='vendor_bill' then workorder_repair_cost_stock_bill_match(tenant,e.vendor_name,e.bill_reference) end)
    from workorder_repair_cost_events e where e.company_id=tenant and e.workorder_id=job and e.kind<>'review'
  )
  select encode(digest(jsonb_build_array(yard,coalesce(jsonb_agg(jsonb_build_array(key,record) order by key),'[]'::jsonb))::text,'sha256'),'hex')
  from evidence
$$;
