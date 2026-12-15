set local lock_timeout = '5s';
set local statement_timeout = '60s';
alter table ask_conversations add column if not exists kind text not null default 'chat' check (kind in ('chat','pinned_report'));
create table if not exists ask_pinned_reports (
 id uuid primary key default gen_random_uuid(),
 owner_id uuid not null references user_profiles(id),
 company_id uuid not null references companies(id),
 source_run_id uuid not null references ask_runs(id),
 execution_conversation_id uuid not null unique references ask_conversations(id),
 name text not null check (length(btrim(name)) between 1 and 100),
 plan jsonb not null, date_policy jsonb not null,
 created_at timestamptz not null default now(), updated_at timestamptz not null default now(), deleted_at timestamptz
);
create index if not exists ask_pinned_reports_owner_company_idx on ask_pinned_reports(owner_id,company_id,updated_at desc) where deleted_at is null;
