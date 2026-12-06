set local lock_timeout = '5s';
set local statement_timeout = '60s';

alter table assets add column if not exists customer_account_id uuid;
alter table assets drop constraint if exists assets_customer_account_fk;
alter table assets add constraint assets_customer_account_fk
  foreign key (company_id,customer_account_id)
  references customer_directory_customers(company_id,id) on delete restrict;

create unique index if not exists assets_customer_unit_identity_uidx
  on assets(company_id,customer_account_id,lower(unit_type),regexp_replace(lower(unit_no),'[^a-z0-9]','','g'))
  where customer_account_id is not null and unit_type is not null and unit_no is not null
    and btrim(unit_type) <> '' and btrim(unit_no) <> '';
