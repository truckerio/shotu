set local lock_timeout = '5s';
set local statement_timeout = '60s';
alter table ask_conversations add column if not exists initial_filters jsonb not null default '{}'::jsonb;
alter table ask_runs add column if not exists input_context jsonb;
