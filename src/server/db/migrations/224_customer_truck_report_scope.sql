set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- Truck-report access is an explicit immutable extension of a repair grant.
-- Existing and newly-created default grants remain scoped to one Workorder.
alter table customer_repair_access_grants
  add column if not exists includes_truck_report boolean not null default false,
  add column if not exists report_asset_id uuid,
  add column if not exists report_customer_account_id uuid;

do $$ begin
  if not exists (select 1 from pg_constraint where conname='customer_repair_report_asset_fk') then
    alter table customer_repair_access_grants add constraint customer_repair_report_asset_fk
      foreign key(company_id,report_asset_id) references assets(company_id,id) on delete restrict;
  end if;
  if not exists (select 1 from pg_constraint where conname='customer_repair_report_customer_fk') then
    alter table customer_repair_access_grants add constraint customer_repair_report_customer_fk
      foreign key(company_id,report_customer_account_id)
      references customer_directory_customers(company_id,id) on delete restrict;
  end if;
  if not exists (select 1 from pg_constraint where conname='customer_repair_report_scope_shape') then
    alter table customer_repair_access_grants add constraint customer_repair_report_scope_shape check (
      (includes_truck_report and report_asset_id is not null and report_customer_account_id is not null)
      or (not includes_truck_report and report_asset_id is null and report_customer_account_id is null)
    );
  end if;
end $$;

create index if not exists customer_repair_report_scope_idx
  on customer_repair_access_grants(company_id,location_id,report_asset_id,report_customer_account_id)
  where includes_truck_report and revoked_at is null;

comment on column customer_repair_access_grants.includes_truck_report is
  'Explicit staff sharing decision. False preserves legacy job-only authority; true is bound immutably to one canonical asset and exact customer-directory account.';
