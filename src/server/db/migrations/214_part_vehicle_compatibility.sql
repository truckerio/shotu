-- Project configurations from the fleet, including existing Samsara assets.
-- Exclude asset identifiers and empty or unsupported profiles from fitment keys.
create view fleet_part_configurations as
select asset.id as asset_id, asset.company_id, asset.location_id,
       md5(profile.configuration::text) as configuration_key,
       profile.configuration,
       concat_ws(' · ', initcap(profile.configuration->>'type'), asset.year,
         btrim(asset.make), btrim(asset.model),
         engine.name,
         nullif(btrim(asset.raw_provider_data->>'axleModel'), ''),
         nullif(btrim(asset.raw_provider_data->>'brakeType'), ''),
         nullif(btrim(asset.raw_provider_data->>'transmissionModel'), '')) as label
from assets asset
cross join lateral (
  select coalesce(
    nullif(btrim(asset.raw_provider_data->>'engineName'), ''),
    nullif(btrim(asset.raw_provider_data->>'engineModel'), ''),
    case left(regexp_replace(coalesce(asset.raw_provider_data->>'esn', ''), '[^A-Za-z0-9]', '', 'g'), 3)
      when '471' then 'Detroit DD13'
      when '472' then 'Detroit DD15'
      when '473' then 'Detroit DD16'
    end
  ) as name
) engine
cross join lateral (
  select jsonb_strip_nulls(jsonb_build_object(
    'type', lower(btrim(asset.unit_type)),
    'make', lower(btrim(asset.make)),
    'model', lower(btrim(asset.model)),
    'year', asset.year,
    'engine', case
      when lower(engine.name) ~ '^(detroit )?dd1[356]$' then right(lower(engine.name), 4)
      else lower(engine.name) end,
    'axle', nullif(lower(btrim(asset.raw_provider_data->>'axleModel')), ''),
    'brakes', nullif(lower(btrim(asset.raw_provider_data->>'brakeType')), ''),
    'transmission', nullif(lower(btrim(asset.raw_provider_data->>'transmissionModel')), '')
  )) as configuration
) profile
where lower(btrim(asset.unit_type)) in ('truck', 'trailer')
  and btrim(asset.make) <> '' and btrim(asset.model) <> ''
  and asset.year > 0;

create table part_vehicle_compatibility (
  company_id uuid not null references companies(id) on delete cascade,
  manufacturer_part_identity_id uuid not null references manufacturer_part_identities(id),
  configuration_key text not null,
  configuration jsonb not null,
  label text not null,
  confirmed_by uuid references user_profiles(id) on delete set null,
  confirmed_at timestamptz not null default now(),
  primary key (company_id, manufacturer_part_identity_id, configuration_key),
  check (configuration_key = md5(configuration::text))
);
