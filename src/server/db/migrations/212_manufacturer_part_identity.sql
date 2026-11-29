set local lock_timeout = '5s';
set local statement_timeout = '60s';

create table part_manufacturers (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  normalized_name text not null unique check (normalized_name <> '')
);

create table manufacturer_part_identities (
  id uuid primary key default gen_random_uuid(),
  manufacturer_id uuid not null references part_manufacturers(id),
  normalized_part_number text not null check (normalized_part_number <> ''),
  unique (manufacturer_id, normalized_part_number)
);

alter table parts_catalog add column manufacturer_part_identity_id uuid
  references manufacturer_part_identities(id);

create function resolve_catalog_manufacturer_part_identity()
returns trigger language plpgsql as $$
declare
  manufacturer_key text := lower(btrim(new.manufacturer));
  part_key text := upper(btrim(new.part_number));
  resolved_manufacturer_id uuid;
begin
  if tg_op = 'UPDATE' then
    if new.manufacturer is not distinct from old.manufacturer
      and new.part_number is not distinct from old.part_number
      and old.manufacturer_part_identity_id is not null then
      new.manufacturer_part_identity_id := old.manufacturer_part_identity_id;
      return new;
    end if;
  end if;

  new.manufacturer_part_identity_id := null;
  if coalesce(manufacturer_key, '') = '' or coalesce(part_key, '') = '' then
    return new;
  end if;

  insert into part_manufacturers (name, normalized_name)
    values (btrim(new.manufacturer), manufacturer_key)
    on conflict (normalized_name) do update set normalized_name = excluded.normalized_name
    returning id into resolved_manufacturer_id;

  insert into manufacturer_part_identities (manufacturer_id, normalized_part_number)
    values (resolved_manufacturer_id, part_key)
    on conflict (manufacturer_id, normalized_part_number) do update
      set normalized_part_number = excluded.normalized_part_number
    returning id into new.manufacturer_part_identity_id;

  return new;
end;
$$;

create trigger parts_catalog_resolve_manufacturer_identity
before insert or update of manufacturer, part_number, manufacturer_part_identity_id
on parts_catalog
for each row execute function resolve_catalog_manufacturer_part_identity();

update parts_catalog
set manufacturer_part_identity_id = null
where btrim(manufacturer) <> '' and btrim(part_number) <> '';

create index parts_catalog_manufacturer_part_identity_idx
  on parts_catalog (manufacturer_part_identity_id)
  where manufacturer_part_identity_id is not null;
