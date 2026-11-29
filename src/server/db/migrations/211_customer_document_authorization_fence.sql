-- Financial source reads use REPEATABLE READ. Append-only response events alone
-- do not change the locked document tuple, so a transaction waiting for a void
-- could otherwise use a response snapshot from before that void committed.
-- This concurrency fence changes no issued financial snapshot or event history.
alter table customer_documents
  add column authorization_event_version bigint not null default 0
    check (authorization_event_version >= 0);

create or replace function guard_customer_document_identity()
returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Customer documents cannot be deleted.' using errcode = '55000';
  end if;
  if new.authorization_event_version = old.authorization_event_version + 1
    and (to_jsonb(new) - 'authorization_event_version') = (to_jsonb(old) - 'authorization_event_version') then
    return new;
  end if;
  if old.workorder_id is null and new.workorder_id is not null
    and (to_jsonb(new) - 'workorder_id') = (to_jsonb(old) - 'workorder_id') then
    return new;
  end if;
  if new is not distinct from old then return new; end if;
  raise exception 'Customer document identity is immutable except for one-way Workorder binding.' using errcode = '55000';
end;
$$;

create function customer_document_advance_authorization_version()
returns trigger language plpgsql as $$
begin
  update customer_documents
     set authorization_event_version = authorization_event_version + 1
   where company_id = new.company_id and id = new.document_id;
  return new;
end;
$$;

create trigger customer_document_authorization_event_fence
after insert on customer_document_events
for each row
when (new.event_type in ('accepted','declined','changes_requested','voided','superseded'))
execute function customer_document_advance_authorization_version();
