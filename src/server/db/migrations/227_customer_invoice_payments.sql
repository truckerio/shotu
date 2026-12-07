-- Each money entry allocates its full amount to the one permanent invoice
-- identity. Negative allocations reference their original positive receipt.
-- Revision IDs record evidence; they are never a second receivable.
create table customer_invoice_payment_events (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null,
  location_id uuid not null,
  document_id uuid not null,
  revision_id uuid not null,
  customer_key text not null,
  currency varchar(3) not null check (currency ~ '^[A-Z]{3}$'),
  version integer not null check (version > 0),
  kind text not null check (kind in ('tracking_started', 'opening_confirmed', 'receipt', 'refund', 'reversal')),
  amount numeric not null default 0
    check (amount >= 0 and amount < 100000000000000 and scale(amount) <= 4),
  receipt_id uuid,
  payer varchar(240),
  method text check (method in ('cash', 'card', 'bank_transfer', 'check', 'other')),
  occurred_on date,
  reference varchar(120),
  reason varchar(500),
  actor_id uuid not null references user_profiles(id) on delete restrict,
  recorded_at timestamptz not null default clock_timestamp(),
  idempotency_key varchar(160) not null,
  request_hash char(64) not null check (request_hash ~ '^[0-9a-f]{64}$'),
  foreign key (company_id, location_id, document_id, revision_id)
    references customer_document_revisions(company_id, location_id, document_id, id) on delete restrict,
  unique (company_id, document_id, id),
  foreign key (company_id, document_id, receipt_id)
    references customer_invoice_payment_events(company_id, document_id, id) on delete restrict,
  unique (company_id, document_id, version),
  unique (company_id, document_id, idempotency_key),
  check (
    (kind = 'receipt' and amount > 0 and receipt_id is null and payer is not null
      and method is not null and occurred_on is not null and reason is null)
    or (kind in ('refund', 'reversal') and amount > 0 and receipt_id is not null
      and payer is null and method is not null and occurred_on is not null and reason is not null)
    or (kind in ('tracking_started', 'opening_confirmed') and amount = 0 and receipt_id is null
      and payer is null and method is null and occurred_on is null and reference is null and reason is not null)
  )
);

create unique index customer_invoice_payment_opening_uidx
  on customer_invoice_payment_events(company_id, document_id)
  where kind in ('tracking_started', 'opening_confirmed');

create index customer_invoice_payment_adjustment_idx
  on customer_invoice_payment_events(company_id, document_id, receipt_id)
  where receipt_id is not null;

-- Older manually entered recipients may have no directory ID. Preserve their
-- immutable, invoice-local billed identity without guessing a directory match.
create function customer_invoice_payment_customer_key(recipient jsonb)
returns text language sql immutable as $$
  select case
    when nullif(recipient->>'customerId', '') is not null then 'directory:' || (recipient->>'customerId')
    when nullif(btrim(coalesce(recipient->>'company', '')), '') is not null then
      jsonb_build_array('company', btrim(recipient->>'company'), recipient->>'address')::text
    when nullif(btrim(coalesce(recipient->>'name', '')), '') is not null then
      jsonb_build_array('person', btrim(recipient->>'name'), recipient->>'address',
                        recipient->>'email', recipient->>'phone')::text
    else null
  end;
$$;

create function guard_customer_invoice_payment_insert()
returns trigger language plpgsql as $$
declare
  doc customer_documents%rowtype;
  revision customer_document_revisions%rowtype;
  original customer_invoice_payment_events%rowtype;
  last_version integer;
  adjusted numeric;
begin
  select * into doc from customer_documents
    where company_id=new.company_id and location_id=new.location_id and id=new.document_id
    for update;
  select * into revision from customer_document_revisions
    where company_id=new.company_id and document_id=new.document_id
    order by revision_number desc limit 1;
  if doc.document_type is distinct from 'invoice' or revision.id is distinct from new.revision_id
      or exists (select 1 from customer_document_events
        where company_id=new.company_id and revision_id=new.revision_id and event_type in ('voided', 'superseded')) then
    raise exception 'An active invoice revision is required.' using errcode='23514', constraint='customer_payment_active_invoice';
  end if;
  if revision.currency is distinct from new.currency
      or customer_invoice_payment_customer_key(revision.recipient_snapshot) is distinct from new.customer_key then
    raise exception 'The billed customer and currency must match the invoice.' using errcode='23514', constraint='customer_payment_invoice_identity';
  end if;
  select coalesce(max(version), 0) into last_version from customer_invoice_payment_events
    where company_id=new.company_id and document_id=new.document_id;
  if new.version <> last_version + 1 then
    raise exception 'The payment history has changed.' using errcode='23514', constraint='customer_payment_version';
  end if;
  if new.receipt_id is not null then
    select * into original from customer_invoice_payment_events
      where company_id=new.company_id and document_id=new.document_id and id=new.receipt_id and kind='receipt';
    select coalesce(sum(amount), 0) into adjusted from customer_invoice_payment_events
      where company_id=new.company_id and document_id=new.document_id and receipt_id=new.receipt_id;
    if original.id is null or new.amount + adjusted > original.amount
        or new.occurred_on < original.occurred_on
        or (new.kind='reversal' and (adjusted <> 0 or new.amount <> original.amount or new.method <> original.method)) then
      raise exception 'The adjustment exceeds eligible receipt evidence.' using errcode='23514', constraint='customer_payment_adjustment';
    end if;
  end if;
  -- Canonical authorization-version fence also invalidates a repeatable-read
  -- document void or revision transaction that waited on this payment.
  update customer_documents set authorization_event_version=authorization_event_version+1
    where company_id=new.company_id and id=new.document_id;
  return new;
end;
$$;

create trigger customer_invoice_payment_insert_guard
before insert on customer_invoice_payment_events
for each row execute function guard_customer_invoice_payment_insert();

create trigger customer_invoice_payment_immutable
before update or delete on customer_invoice_payment_events
for each row execute function protect_customer_document_revision();

create function prevent_customer_invoice_payment_identity_change()
returns trigger language plpgsql as $$
begin
  if exists (
    select 1 from customer_invoice_payment_events event
      where event.company_id=new.company_id and event.document_id=new.document_id
        and event.version=1
        and (event.currency is distinct from new.currency
          or event.customer_key is distinct from customer_invoice_payment_customer_key(new.recipient_snapshot))
  ) then
    raise exception 'The billed customer and currency are fixed by payment history.'
      using errcode='23514', constraint='customer_payment_revision_identity';
  end if;
  return new;
end;
$$;

-- Prefix sorts after the existing revision insert guard, which locks the same
-- document before this guard checks for payment events.
create trigger customer_document_revision_payment_identity_guard
before insert on customer_document_revisions
for each row execute function prevent_customer_invoice_payment_identity_change();

create function prevent_voided_invoice_with_payments()
returns trigger language plpgsql as $$
begin
  perform 1 from customer_documents where company_id=new.company_id and id=new.document_id for update;
  if (
    select coalesce(sum(case when kind='receipt' then amount else -amount end), 0)
      from customer_invoice_payment_events where company_id=new.company_id and document_id=new.document_id
  ) > 0 then
    raise exception 'Resolve all allocated payments before voiding this invoice.'
      using errcode='23514', constraint='customer_payment_void_with_funds';
  end if;
  return new;
end;
$$;

create trigger customer_document_payment_void_guard
before insert on customer_document_events
for each row when (new.event_type='voided')
execute function prevent_voided_invoice_with_payments();

create function start_new_customer_invoice_payment_history()
returns trigger language plpgsql as $$
begin
  insert into customer_invoice_payment_events (
    company_id,location_id,document_id,revision_id,customer_key,currency,
    version,kind,reason,actor_id,idempotency_key,request_hash
  )
  select new.company_id,new.location_id,new.document_id,new.revision_id,
         customer_invoice_payment_customer_key(revision.recipient_snapshot),revision.currency,
         1,'tracking_started','Payment tracking started with invoice issuance.',
         new.actor_user_id,'invoice-issued:' || new.revision_id,new.request_hash
    from customer_document_revisions revision
    join customer_documents document on document.company_id=revision.company_id and document.id=revision.document_id
   where revision.company_id=new.company_id and revision.id=new.revision_id
     and document.document_type='invoice' and revision.revision_number=1
     and customer_invoice_payment_customer_key(revision.recipient_snapshot) is not null
     and new.actor_user_id is not null;
  return new;
end;
$$;

create trigger customer_document_start_invoice_payment_history
after insert on customer_document_events
for each row when (new.event_type='issued')
execute function start_new_customer_invoice_payment_history();
