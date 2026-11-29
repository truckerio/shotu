create table location_tax_setups (
  location_id uuid primary key references locations(id),
  company_id uuid not null references companies(id),
  customer_billing boolean not null,
  company_fallback_allowed boolean not null default false,
  tax_profile_version_id uuid,
  provider text check (provider is null or provider = 'local_fixture'),
  check ((tax_profile_version_id is null) = (provider is null)),
  foreign key (company_id,tax_profile_version_id) references inventory_tax_profile_versions(company_id,id),
  version integer not null check (version > 0),
  address_changed_at timestamptz,
  updated_at timestamptz not null default now(),
  foreign key (company_id, location_id) references locations(company_id, id)
);
create table location_tax_setup_requests (
  location_id uuid not null references locations(id), actor_id text not null,
  idempotency_key text not null, request_hash text not null, result jsonb not null,
  created_at timestamptz not null default now(),
  primary key(location_id, actor_id, idempotency_key)
);
create table location_tax_setup_audit (
  id bigint generated always as identity primary key,
  location_id uuid not null references locations(id), actor_id text,
  setup jsonb not null, created_at timestamptz not null default now()
);
create function location_tax_address_changed() returns trigger language plpgsql as $$
begin
  if new.address is distinct from old.address then
    update location_tax_setups set version=version+1, updated_at=now(), address_changed_at=now(), tax_profile_version_id=null, provider=null where location_id=new.id;
    insert into location_tax_setup_audit(location_id,actor_id,setup)
      select location_id, null, jsonb_build_object('event','address_changed','version',version)
      from location_tax_setups where location_id=new.id;
  end if;
  return new;
end $$;
create trigger location_tax_address_change after update of address on locations
  for each row execute function location_tax_address_changed();

create function prevent_location_tax_setup_audit_mutation() returns trigger language plpgsql as $$
begin raise exception 'Location tax setup audit events are immutable'; end $$;
create trigger location_tax_setup_audit_immutable before update or delete on location_tax_setup_audit
  for each row execute function prevent_location_tax_setup_audit_mutation();

create table location_creation_requests (
  company_id uuid not null references companies(id), actor_id text not null,
  idempotency_key text not null, request_hash text not null,
  location_id uuid not null references locations(id), created_at timestamptz not null default now(),
  primary key(company_id,actor_id,idempotency_key),
  foreign key(company_id,location_id) references locations(company_id,id)
);
