set local lock_timeout = '5s';
set local statement_timeout = '60s';

create table if not exists ask_shared_reports (
 id uuid primary key default gen_random_uuid(),
 owner_id uuid not null references user_profiles(id),
 company_id uuid not null references companies(id),
 source_id uuid not null,
 name text not null,
 location_ids uuid[] not null,
 version integer not null default 1 check (version > 0),
 created_at timestamptz not null default now(),
 unique (owner_id, source_id)
);

create table if not exists ask_shared_report_members (
 report_id uuid not null references ask_shared_reports(id) on delete cascade,
 user_id uuid not null references user_profiles(id),
 role text not null check (role in ('view','edit')),
 changed_at timestamptz not null default now(),
 revoked_at timestamptz,
 primary key (report_id, user_id)
);
create index if not exists ask_shared_report_members_user_idx
 on ask_shared_report_members(user_id, report_id) where revoked_at is null;

create table if not exists ask_shared_report_revisions (
 report_id uuid not null references ask_shared_reports(id) on delete cascade,
 version integer not null check (version > 0),
 actor_id uuid not null references user_profiles(id),
 plan jsonb not null,
 date_policy jsonb not null,
 created_at timestamptz not null default now(),
 primary key (report_id, version)
);

-- A preview is visible only to its author and can be applied only to its starting version.
create table if not exists ask_shared_report_previews (
 id uuid not null default gen_random_uuid() unique,
 report_id uuid not null references ask_shared_reports(id) on delete cascade,
 actor_id uuid not null references user_profiles(id),
 version integer not null,
 plan jsonb not null,
 date_policy jsonb not null,
 created_at timestamptz not null default now(),
 primary key (report_id, actor_id)
);
