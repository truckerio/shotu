-- Each save is also the audit entry. A retry references the original version.
create table business_billing_preferences (
  company_id uuid not null references companies(id),
  version integer not null check (version > 0),
  actor_id uuid not null references user_profiles(id),
  idempotency_key text not null,
  request_hash text not null,
  preferences jsonb not null check (jsonb_typeof(preferences)='object'),
  applied jsonb not null check (jsonb_typeof(applied)='object'),
  created_at timestamptz not null default now(),
  primary key(company_id,version),
  unique(company_id,actor_id,idempotency_key)
);
create trigger business_billing_preferences_immutable before update or delete on business_billing_preferences
  for each row execute function prevent_business_setup_audit_mutation();
