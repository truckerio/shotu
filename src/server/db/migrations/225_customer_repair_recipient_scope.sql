set local lock_timeout = '5s';
set local statement_timeout = '60s';

alter table customer_repair_access_grants
  add column if not exists recipient_scope_recorded boolean not null default false,
  add column if not exists recipient_customer_account_id uuid;

do $$ begin
  if not exists (
    select 1 from pg_constraint
    where conrelid='customer_repair_access_grants'::regclass
      and conname='customer_repair_recipient_account_fk'
  ) then
    alter table customer_repair_access_grants add constraint customer_repair_recipient_account_fk
      foreign key (company_id,recipient_customer_account_id)
      references customer_directory_customers(company_id,id) on delete restrict;
  end if;
  if not exists (
    select 1 from pg_constraint
    where conrelid='customer_repair_access_grants'::regclass
      and conname='customer_repair_recipient_scope_shape'
  ) then
    alter table customer_repair_access_grants add constraint customer_repair_recipient_scope_shape
      check (recipient_scope_recorded or recipient_customer_account_id is null);
  end if;
end $$;

comment on column customer_repair_access_grants.recipient_scope_recorded is
  'Distinguishes old capabilities without recorded recipient scope from new capabilities intentionally issued without a directory customer.';
comment on column customer_repair_access_grants.recipient_customer_account_id is
  'Canonical customer at repair link issuance. Recipient scope follows the existing immutable grant ledger.';
