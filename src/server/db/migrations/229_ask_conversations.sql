set local lock_timeout = '5s';
set local statement_timeout = '60s';

create table if not exists ask_conversations (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references user_profiles(id),
  company_id uuid not null references companies(id),
  location_ids uuid[] not null,
  title text not null default 'New conversation',
  context jsonb, timezone text, period jsonb, currency text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists ask_conversations_owner_company_idx on ask_conversations(owner_id,company_id,updated_at desc);
create table if not exists ask_messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references ask_conversations(id),
  role text not null check (role in ('user','assistant')),
  body text not null,
  client_message_id uuid,
  choice_id text,
  run_id uuid,
  result jsonb,
  created_at timestamptz not null default now(),
  unique (conversation_id,client_message_id)
);
create index if not exists ask_messages_conversation_idx on ask_messages(conversation_id,created_at,id);
create table if not exists ask_runs (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references ask_conversations(id),
  message_id uuid not null references ask_messages(id),
  status text not null check (status in ('queued','working','needs_clarification','complete','partially_complete','failed','cancelled')),
  progress text not null default 'Queued',
  result jsonb, error jsonb,
  lease_token uuid, lease_until timestamptz,
  attempts integer not null default 0,
  created_at timestamptz not null default now(),
  completed_at timestamptz
);
create index if not exists ask_runs_claim_idx on ask_runs(status,lease_until,created_at);
create index if not exists ask_runs_conversation_idx on ask_runs(conversation_id,created_at,id);
