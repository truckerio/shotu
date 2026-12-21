set local lock_timeout = '5s';
set local statement_timeout = '60s';

alter table ask_conversations add column if not exists pinned_at timestamptz;
create index if not exists ask_conversations_pinned_idx
  on ask_conversations (owner_id, company_id, pinned_at desc, id desc)
  where kind='chat' and pinned_at is not null;
