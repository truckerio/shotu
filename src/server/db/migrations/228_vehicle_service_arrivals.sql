set local lock_timeout = '5s';
set local statement_timeout = '60s';

create table if not exists service_arrival_settings (
  company_id uuid not null references companies(id),
  location_id uuid not null,
  enabled boolean not null default false,
  latitude double precision,
  longitude double precision,
  radius_meters integer not null default 150 check (radius_meters between 30 and 2000),
  dwell_seconds integer not null default 300 check (dwell_seconds between 60 and 3600),
  freshness_seconds integer not null default 3600 check (freshness_seconds between 300 and 7200),
  updated_by uuid not null references user_profiles(id),
  updated_at timestamptz not null default now(),
  primary key (company_id,location_id),
  foreign key (company_id,location_id) references locations(company_id,id),
  check (not enabled or (latitude is not null and longitude is not null and latitude between -90 and 90 and longitude between -180 and 180))
);
create table if not exists service_arrival_setting_events (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null,
  location_id uuid not null,
  actor_id uuid not null references user_profiles(id),
  settings jsonb not null,
  created_at timestamptz not null default now(),
  foreign key (company_id,location_id) references service_arrival_settings(company_id,location_id)
);
create table if not exists service_arrival_states (
  company_id uuid not null,
  asset_id uuid not null,
  state jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (company_id,asset_id),
  foreign key (company_id,asset_id) references assets(company_id,id)
);
create table if not exists service_arrival_alerts (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null,
  asset_id uuid not null,
  location_id uuid not null,
  plan_id uuid not null,
  visit_started_at timestamptz not null,
  confirmed_at timestamptz not null,
  kind text not null check (kind in ('arrival','presence')),
  acknowledged_at timestamptz,
  acknowledged_by uuid references user_profiles(id),
  created_at timestamptz not null default now(),
  unique (company_id,asset_id,location_id,plan_id,visit_started_at),
  foreign key (company_id,asset_id) references assets(company_id,id),
  foreign key (company_id,plan_id) references vehicle_service_plans(company_id,id),
  foreign key (company_id,location_id) references service_arrival_settings(company_id,location_id)
);
