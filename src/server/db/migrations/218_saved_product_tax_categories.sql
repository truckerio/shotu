set local lock_timeout = '5s';
set local statement_timeout = '60s';

alter table parts_catalog
  add column tax_category_code text,
  add constraint parts_catalog_tax_category_code_check check (
    tax_category_code is null or tax_category_code in (
      'replacement_part', 'ordinary_repair_labor', 'fabrication_labor',
      'core_charge', 'shop_supply', 'fee', 'other_review'
    )
  ),
  add constraint parts_catalog_labor_tax_category_tracking_check check (
    tax_category_code not in ('ordinary_repair_labor', 'fabrication_labor')
    or tracking_mode = 'no_stock'
  );

alter table local_labor_products
  add column tax_category_code text,
  add column version bigint not null default 1 check (version > 0),
  add constraint local_labor_products_tax_category_code_check check (
    tax_category_code is null or tax_category_code in (
      'ordinary_repair_labor', 'fabrication_labor', 'other_review'
    )
  );

alter table location_tax_setups
  add column default_transaction_context text not null default 'review_required',
  add constraint location_tax_setups_default_transaction_context_check check (
    default_transaction_context in ('ordinary_retail_repair', 'review_required')
  );

comment on column parts_catalog.tax_category_code is
  'Company-reviewed product tax category. Null requires review; it is never inferred from inventory tracking or generic category.';
comment on column local_labor_products.tax_category_code is
  'Company-reviewed legacy labor tax category. Null requires review.';
comment on column location_tax_setups.default_transaction_context is
  'Saved normal transaction context for this repair location. Existing locations remain review_required until explicitly configured.';
