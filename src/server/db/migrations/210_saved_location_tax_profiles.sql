set local lock_timeout = '5s';
set local statement_timeout = '60s';

alter table location_tax_setups add column binding_address text;
alter table location_tax_setups drop constraint if exists location_tax_setups_check;
alter table location_tax_setups add constraint location_tax_setups_binding_check check (
  (tax_mode='manual' and provider is null and automatic_evidence is null)
  or (tax_mode='automatic' and ((tax_profile_version_id is null and provider is null) or provider in ('local_fixture','opentaxrate')))
);
-- Earlier address triggers erased the selected automatic version. Recover its last
-- audited immutable version for display while retaining address_changed_at so billing stays blocked.
with previous as (
 select distinct on (s.location_id) s.location_id,a.setup
 from location_tax_setups s join location_tax_setup_audit a on a.location_id=s.location_id
 where s.tax_profile_version_id is null and s.address_changed_at is not null
   and coalesce(a.setup->>'tax_profile_version_id',a.setup->>'taxProfileVersionId') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
   and a.setup->>'provider' in ('opentaxrate','local_fixture')
 order by s.location_id,a.id desc
)
update location_tax_setups s set tax_profile_version_id=coalesce(previous.setup->>'tax_profile_version_id',previous.setup->>'taxProfileVersionId')::uuid,
 provider=previous.setup->>'provider',automatic_evidence=coalesce(previous.setup->'automatic_evidence',previous.setup->'automaticEvidence'),
 binding_address=coalesce(coalesce(previous.setup->'automatic_evidence',previous.setup->'automaticEvidence')->'evidence'->>'inputAddress',previous.setup->>'address')
from previous where previous.location_id=s.location_id;
update location_tax_setups s set binding_address=l.address from locations l
 where l.id=s.location_id and s.tax_profile_version_id is not null and s.address_changed_at is null;

create or replace function location_tax_address_changed() returns trigger language plpgsql as $$
begin
 if new.address is distinct from old.address then
  update location_tax_setups set version=version+1,updated_at=now(),address_changed_at=now(),lookup_error='address_needs_confirmation'
    where location_id=new.id;
  insert into location_tax_setup_audit(location_id,actor_id,setup)
    select location_id,null,jsonb_build_object('event','address_changed','version',version,'taxProfileVersionId',tax_profile_version_id)
      from location_tax_setups where location_id=new.id;
 end if;
 return new;
end $$;
