import { migrate } from '../../db/migrate.js';
import { query } from '../../db/pool.js';
import { refreshAutomaticLocationTax } from '../../db/repositories/location-tax.repo.js';
let timer=null,running=false;

// Only a server task selects the previously configured Admin principal. No
// document request or user-supplied address can invoke this privileged sweep.
export async function runLocationTaxRefresh(dependencies={}) {
  if (running || !(dependencies.env || process.env).OPENTAXRATE_URL) return 0;
  running=true;
  try {
    await (dependencies.migrate || migrate)();
    const rows=await (dependencies.query || query)(`select s.company_id,s.location_id,principal.actor_id
      from location_tax_setups s join locations l on l.company_id=s.company_id and l.id=s.location_id
      join lateral (
        select a.actor_id from location_tax_setup_audit a
        join user_company_memberships m on m.user_id::text=a.actor_id and m.company_id=s.company_id and m.active and m.role='admin'
        join user_profiles u on u.id=m.user_id and u.active and u.deleted_at is null
        where a.location_id=s.location_id order by a.id desc limit 1
      ) principal on true
      where s.tax_mode='automatic' and l.active
        and (s.lookup_error is null or s.updated_at < now()-interval '15 minutes')
        and (s.provider is null or (s.automatic_evidence->'rules' is not null and s.automatic_evidence->'rules' <> 'null'::jsonb
          and s.automatic_evidence->'evidence'->>'effectiveDate' <> to_char(now() at time zone 'UTC','YYYY-MM-DD')))
      order by s.updated_at limit 100`);
    for (const row of rows.rows) await (dependencies.refresh || refreshAutomaticLocationTax)({companyId:row.company_id,locationId:row.location_id,actorId:row.actor_id});
    return rows.rows.length;
  } finally {running=false;}
}
export function startLocationTaxRefresh() {
  if (timer || !process.env.OPENTAXRATE_URL) return;
  timer=setInterval(()=>runLocationTaxRefresh().catch(()=>console.warn('Automatic location tax refresh is temporarily unavailable.')),60_000);
  timer.unref?.();
}
export function stopLocationTaxRefresh(){if(timer)clearInterval(timer);timer=null;}
