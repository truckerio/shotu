set local lock_timeout = '5s';
set local statement_timeout = '60s';

create table if not exists vehicle_service_plans (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete restrict,
  asset_id uuid not null,
  customer_id uuid,
  origin_location_id uuid not null,
  origin_workorder_id uuid not null,
  work_description text not null check (char_length(btrim(work_description)) between 1 and 2000),
  preset_version_id uuid,
  preset_label text,
  preset_version_number integer,
  due_policy jsonb not null check (jsonb_typeof(due_policy) = 'object'),
  state text not null default 'open' check (state in ('open','linked','resolved','cancelled')),
  linked_workorder_id uuid,
  version integer not null default 1 check (version > 0),
  created_by_user_id uuid not null references user_profiles(id) on delete restrict,
  updated_by_user_id uuid not null references user_profiles(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (company_id,id),
  foreign key (company_id,asset_id) references assets(company_id,id) on delete restrict,
  foreign key (company_id,customer_id) references customer_directory_customers(company_id,id) on delete restrict,
  foreign key (company_id,origin_location_id,origin_workorder_id)
    references operational_workorders(company_id,location_id,id) on delete restrict,
  foreign key (company_id,linked_workorder_id) references operational_workorders(company_id,id) on delete restrict,
  foreign key (company_id,preset_version_id) references template_versions(company_id,id) on delete restrict,
  check (num_nonnulls(preset_version_id,preset_label,preset_version_number) in (0,3)),
  check (state <> 'linked' or linked_workorder_id is not null),
  check (state <> 'open' or linked_workorder_id is null),
  check (linked_workorder_id is distinct from origin_workorder_id)
);

create index if not exists vehicle_service_plans_scope_idx
  on vehicle_service_plans(company_id,asset_id,customer_id,origin_location_id,created_at,id);
create index if not exists vehicle_service_plans_link_idx
  on vehicle_service_plans(company_id,linked_workorder_id) where linked_workorder_id is not null;

create table if not exists vehicle_service_plan_events (
  company_id uuid not null,
  plan_id uuid not null,
  version integer not null check (version > 0),
  actor_id uuid not null references user_profiles(id) on delete restrict,
  workorder_id uuid not null,
  action text not null check (action in ('create','link','defer','resolve','cancel','reopen')),
  reason text check (reason is null or char_length(btrim(reason)) between 2 and 2000),
  idempotency_key text not null check (char_length(idempotency_key) between 8 and 120),
  request_sha256 text not null check (request_sha256 ~ '^[0-9a-f]{64}$'),
  plan_snapshot jsonb not null check (jsonb_typeof(plan_snapshot) = 'object'),
  created_at timestamptz not null default now(),
  primary key (company_id,plan_id,version),
  unique (company_id,actor_id,idempotency_key),
  foreign key (company_id,plan_id) references vehicle_service_plans(company_id,id) on delete restrict,
  foreign key (company_id,workorder_id) references operational_workorders(company_id,id) on delete restrict
);
