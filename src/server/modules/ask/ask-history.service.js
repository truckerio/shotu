import { AuthError } from '../../auth/errors.js';
import { serviceHistoryFreshness } from '../workorders/unit-service-history.service.js';
import { orderAskRows, presentAskReport, useAskRowBudget } from './ask-presentation.service.js';

const CATALOG_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const SOURCE = 'Saved company-wide Odoo service-order archive with no historical shop attribution';
export const ASK_HISTORY_CAPABILITIES = Object.freeze({
  odoo_service_order_count: {label:'Saved Odoo service orders',source:SOURCE,dimensions:['day','vehicle']},
  odoo_listed_part_quantity: {label:'Parts quantities listed on Odoo service orders',source:SOURCE,dimensions:['day','vehicle','part']},
});

export async function authorizeAskHistoryAccess(plan, authorized, context, { client }) {
  if (authorized.role !== 'admin') {
    throw new AuthError(403, 'ASK_HISTORY_FORBIDDEN', 'Only company admins can view the company-wide Odoo archive.');
  }
  const { rows: [row] } = await client.query(
    'select count(*)::integer as count from locations where company_id=$1 and active=true',
    [authorized.companyId],
  );
  if (row?.count !== authorized.locations.length) {
    throw new AuthError(403, 'ASK_HISTORY_SCOPE_REQUIRED', 'Select all active company yards to view the Odoo archive. Historical yard attribution is unavailable.');
  }
}

const HISTORY = `with history as (
  select h.id, h.company_id, h.reference, h.status, a.id as asset_id,
         coalesce(nullif(a.unit_no,''), a.id::text, 'Unassigned') as vehicle,
         case when h.completion_date_kind='verified_completed' then h.completed_at end as completed_at,
         coalesce(case when h.completion_date_kind='verified_completed' then h.completed_at end,h.recorded_at) as history_date
  from service_history_orders h
  left join assets a on a.company_id=h.company_id and a.id=h.asset_id
  where h.company_id=$1 and h.source_provider='odoo' and h.status in ('sale','done')
    and not exists (
      select 1 from odoo_entry_status e
      join operational_workorders w on w.id=e.workorder_id and w.company_id=h.company_id
      where (nullif(e.external_id,'') is not null and e.external_id=h.external_id)
         or (nullif(e.external_id,'') is null and nullif(e.odoo_service_order_no,'') is not null and e.odoo_service_order_no=h.reference)
    )
)`;

export async function executeAskHistoryPlan(plan, authorized, context, dependencies) {
  const { client } = dependencies;
  await authorizeAskHistoryAccess(plan, authorized, context, dependencies);
  const label = ASK_HISTORY_CAPABILITIES[plan.metric]?.label;
  const quantities = plan.metric === 'odoo_listed_part_quantity';
  const dimensions = {
    day: ["to_char(h.history_date at time zone $4,'YYYY-MM-DD')", "to_char(h.history_date at time zone $4,'YYYY-MM-DD')"],
    vehicle: ['h.asset_id::text', 'h.vehicle'],
    part: ["coalesce(l.catalog_part_id::text, 'odoo:'||nullif(l.product_external_id,''), 'line:'||l.id::text)", "coalesce(nullif(p.part_number,''),nullif(l.part_number,''),'Unresolved part')"],
  };
  const fail = text => ({ type: 'unavailable', text, sources: [] });
  if (!label || !Array.isArray(plan.groupBy) || new Set(plan.groupBy).size !== plan.groupBy.length
      || plan.groupBy.some(key => !Object.hasOwn(dimensions,key) || (key === 'part' && !quantities))
      || Object.keys(plan.filters || {}).some(key => key !== 'vehicleId' && !(quantities && key === 'partId'))) {
    return fail('Choose a supported archive grouping or filter. Historical shop and currency filters are unavailable.');
  }
  const groupFields = plan.groupBy.map(key => dimensions[key][0]);
  const selection = plan.groupBy.flatMap(key => [
    `${dimensions[key][0]} as ${key}_id`,
    `max(${dimensions[key][1]}) as ${key}`,
  ]);
  const unit = quantities ? "coalesce(nullif(l.uom,''),'Unknown unit')" : "'orders'::text";
  const value = quantities ? "sum(l.quantity) filter(where nullif(btrim(l.uom),'') is not null)" : 'count(*)';
  const join = quantities ? `join service_history_lines l on l.company_id=h.company_id and l.service_order_id=h.id and l.line_kind='goods'
    left join parts_catalog p on p.company_id=l.company_id and p.id=l.catalog_part_id` : '';
  const filter = quantities ? 'and ($6::uuid is null or l.catalog_part_id=$6)' : 'and $6::uuid is null';
  const group = [...new Set([...groupFields, unit])];
  const params=[authorized.companyId, plan.period.from, plan.period.to, plan.timezone, plan.filters?.vehicleId || null, plan.filters?.partId || null];
  const matched=`from history h ${join}
    where h.history_date >= ($2::date::timestamp at time zone $4)
      and h.history_date < (($3::date+1)::timestamp at time zone $4)
      and ($5::uuid is null or h.asset_id=$5) ${filter}`;
  const records = (await client.query(`${HISTORY}
    select ${[...selection, `${unit} as unit`, `${value}::text as value`].join(',')},
           count(distinct h.id) filter(where h.completed_at is not null)::text as completed_count,
           count(distinct h.id) filter(where h.completed_at is null)::text as recorded_count,
           ${quantities ? "count(*) filter(where l.quantity is null or nullif(btrim(l.uom),'') is null)::text" : "'0'::text"} as unknown_count
    ${matched}
    group by ${group.join(',')} order by ${group.join(',')} limit 5001`,
  params)).rows;
  if (!useAskRowBudget(dependencies,records.length)) return fail('The archive result is too broad. Narrow the period or filter.');
  // Deduplicate before fetching evidence, even when a part occurs on several lines.
  const orders=records.length ? (await client.query(`${HISTORY}, matching_orders as (
    select distinct h.id,h.reference,h.status,h.asset_id,h.history_date,h.completed_at
    ${matched} order by h.history_date,h.id limit 5001
  )
  select o.*,to_char(o.history_date at time zone $4,'YYYY-MM-DD') as day,
    array(select case when line.line_kind='goods' then
          concat_ws(' ',left(coalesce(nullif(line.part_number,''),nullif(line.product_name,''),'Part'),160),
                    '·',coalesce(trim_scale(line.quantity)::text,'Unknown'),nullif(left(line.uom,40),''))
        else left(line.description,240) end
      from service_history_lines line
      where line.company_id=$1 and line.service_order_id=o.id
        and (line.line_kind='goods' or (line.line_kind='service' and btrim(line.description)<>''))
      order by (line.catalog_part_id=$6) desc nulls last,line.sequence,line.line_index,line.id limit 101) as service_lines
  from matching_orders o order by o.history_date,o.id`,params)).rows : [];
  const recordLinks=orders.slice(0,5000).map(order=>{
    const record=order.reference || 'Service order '+order.id;
    return {label:record,target:{kind:'odoo_service_order',archive:true,id:order.id,companyId:authorized.companyId,
      assetId:order.asset_id,record,status:order.status,date:order.day,
      dateEvidence:order.completed_at ? 'Completed' : 'Recorded',serviceLines:order.service_lines.slice(0,100),moreLines:order.service_lines.length>100}};
  });
  const { rows: [sync] } = await client.query(`select last_attempted_at, last_succeeded_at,last_error_at
    from service_history_sync_state where company_id=$1 and source_provider='odoo'`, [authorized.companyId]);
  const freshness = serviceHistoryFreshness({
    lastAttemptedAt: sync?.last_attempted_at,
    lastSucceededAt: sync?.last_succeeded_at,
    lastErrorAt: sync?.last_error_at,
  });
  const rows = records.map((row,index) => ({
    id: `odoo:${index}`,
    ...Object.fromEntries(plan.groupBy.flatMap(key => [[key,row[key]], [`${key}Id`,row[`${key}_id`]]])),
    ...(plan.groupBy.includes('part') && !CATALOG_ID.test(row.part_id || '') ? {partId:null} : {}),
    unit: row.unit, value: row.value, unknownCount: row.unknown_count,
    completedCount: row.completed_count, recordedCount: row.recorded_count,
  }));
  const columns = [...plan.groupBy.map(id => ({id,label:id[0].toUpperCase()+id.slice(1)})),
    {id:'value',label,format:'quantity'}, {id:'unit',label:'Unit'},
    {id:'completedCount',label:'Orders with verified completion'}, {id:'recordedCount',label:'Recorded-only orders'},
    ...(quantities ? [{id:'unknownCount',label:'Lines missing quantity or unit'}] : [])];
  return {
    title: label,recordLinks,...(orders.length>5000 ? {moreRecords:true} : {}),
    scope: {companyId:authorized.companyId, companyName:authorized.company.name, locations:[], period:plan.period, timezone:plan.timezone},
    ...presentAskReport({metric:plan.metric,label,rows,groupBy:plan.groupBy,order:plan.order}),
    tables:[{id:plan.metric,title:label,columns,rows:orderAskRows(rows,plan.order)}],
    notices:[
      ...(orders.length>5000 ? ['Only the first 5,000 service order links are shown. Narrow the period to see the others.'] : []),
      'Company-wide Odoo archive. Historical shop attribution is unavailable. Exact links to native workorders are excluded.',
      'Verified completion dates are used when available. Recorded-only orders use their recorded dates. Orders without either date are excluded.',
      ...(quantities ? ['Listed order quantities are separate by unit and may include corrections. They do not establish part installation, consumption, or cost.'] : []),
      freshness.lastSucceededAt ? `Last successful Odoo history sync: ${freshness.lastSucceededAt}.` : 'No successful Odoo history sync is recorded.',
      ...(freshness.state === 'stale' || freshness.state === 'unavailable' ? [freshness.warning || 'Odoo history freshness is unavailable.'] : []),
    ],
    sources:[{label:'Saved Odoo service-order archive',href:'/?view=units&adminView=units'}],
    definition:plan, asOf:new Date().toISOString(),
  };
}
