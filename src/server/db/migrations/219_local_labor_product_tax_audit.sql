set local lock_timeout = '5s';
set local statement_timeout = '60s';

create table local_labor_product_tax_events (
  id bigserial primary key,
  company_id uuid not null,
  labor_product_id uuid not null,
  actor_id uuid not null references user_profiles(id) on delete restrict,
  version_before bigint not null,
  version_after bigint not null,
  tax_category_code_before text,
  tax_category_code_after text,
  created_at timestamptz not null default now(),
  foreign key (company_id, labor_product_id) references local_labor_products(company_id, id) on delete restrict,
  check (version_after = version_before + 1)
);

create or replace function prevent_local_labor_product_tax_event_mutation()
returns trigger language plpgsql as $$
begin raise exception 'Labor product tax events are immutable'; end $$;
create trigger local_labor_product_tax_events_immutable
before update or delete on local_labor_product_tax_events
for each row execute function prevent_local_labor_product_tax_event_mutation();

comment on table local_labor_product_tax_events is
  'Immutable actor and version evidence for company-owned legacy labor tax classification changes.';
