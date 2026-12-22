import { authorizeWorkorderFillReportAccess } from '../inventory/inventory-bulk-fills.service.js';
import { aggregateAskRows, orderAskRows, presentAskReport, useAskRowBudget } from './ask-presentation.service.js';
import { askAssetTypeFilter, askCalendarActionPeriod, askCalendarDimensions, askFamilyScopeNotice, calendarGrains, isAskPeriod } from './ask-report-operators.js';
import { partFamilySql, resolveAskPartFamilyParts } from './ask-product-families.js';

export const ASK_FILL_CAPABILITIES = Object.freeze({
  fill_events: { label: 'Recorded physical fills', source: 'Explicit bulk liquid fill events', dimensions: ['yard', 'part', 'partFamily', ...calendarGrains, 'vehicle'] },
  fill_quantity: { label: 'Recorded fill quantity', source: 'Explicit bulk liquid fill events', dimensions: ['yard', 'part', 'partFamily', ...calendarGrains, 'vehicle'] },
});
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const unavailable = text => ({ type: 'unavailable', text, sources: [] });
const familyDimension = partFamilySql('family.family_code');
const fillDimensions = {
  ...askCalendarDimensions('e.occurred_at'),
  part: ['e.catalog_part_id::text', 'p.part_number'],
  partFamily: [familyDimension.id, familyDimension.label],
  vehicle: ['e.asset_id::text', "coalesce(nullif(a.unit_no,''),e.asset_id::text)"],
};
function fillSource(plan, extraJoins = '', normalized = false) {
  return `from ${normalized ? 'inventory_confirmed_bulk_fill_events' : 'inventory_bulk_fill_events'} e
    ${normalized ? '' : "join inventory_stock_movements m on m.company_id=e.company_id and m.fill_event_id=e.id and m.movement_type='issue' and m.quantity_delta=-e.quantity"}
    join parts_catalog p on p.company_id=e.company_id and p.id=e.catalog_part_id
    join assets a on a.company_id=e.company_id and a.id=e.asset_id
    ${plan.groupBy.includes('partFamily') ? 'left join parts_catalog_reporting_families family on family.company_id=p.company_id and family.catalog_part_id=p.id' : ''}
    ${extraJoins}
    where e.company_id=$1 and e.location_id=$2
      and e.occurred_at>=($3::date::timestamp at time zone $5) and e.occurred_at<(($4::date+1)::timestamp at time zone $5)
      and ($6::uuid is null or e.catalog_part_id=$6) and ($7::uuid is null or e.asset_id=$7)
      and ($8::uuid[] is null or e.catalog_part_id=any($8)) and ${askAssetTypeFilter('a','$9')}
      ${normalized ? '' : 'and not exists(select 1 from inventory_bulk_fill_voids v where v.company_id=e.company_id and v.fill_event_id=e.id)'}`;
}

export async function authorizeAskFillAccess(scope, context, dependencies = {}) {
  return (dependencies.authorizeFillAccess || authorizeWorkorderFillReportAccess)(scope, context, dependencies);
}

// Called only after the parent consumption plan has validated and authorized its
// scope. A standalone fill is actual consumption, but it is never a workorder.
export async function readAskFillConsumptionRows(plan, companyId, locationId, client, partIds) {
  const money = plan.metric === 'consumed_known_cost';
  const groups = plan.groupBy.filter(key => key !== 'yard');
  const selections = groups.flatMap(key => [`${fillDimensions[key][0]} as "${key}_id"`, `${fillDimensions[key][1]} as "group_${key}"`]);
  const grouping = [...groups.flatMap(key => fillDimensions[key]), ...(money ? [] : ['e.uom_code'])];
  const costs = money ? `left join lateral (
    select sum(c.quantity) as allocated_quantity,
      sum(c.quantity*c.unit_cost) filter(where c.currency=$10) as selected_cost,
      bool_or(c.unit_cost is null or c.currency is null or c.currency<>$10) as incomplete
    from inventory_bulk_fill_cost_allocations c where c.company_id=e.company_id and c.fill_event_id=e.id
  ) cost on true` : '';
  const fields = money ? ["$10::text as unit", 'sum(cost.selected_cost)::text as value', 'count(*) filter(where coalesce(cost.allocated_quantity,0)<>e.quantity or coalesce(cost.incomplete,true))::text as unknown_count'] : ['e.uom_code as unit', 'sum(e.quantity)::text as value', "'0'::text as unknown_count"];
  fields.push('count(distinct e.id)::text as standalone_records',
    "(array_agg(distinct jsonb_build_object('fillId',e.id,'part',p.part_number,'quantity',e.quantity::text,'unit',e.uom_code)))[1:5001] as record_refs");
  const sql = `/* ask standalone fill consumption */ select ${[...selections, ...fields].join(', ')} ${fillSource(plan,costs)}
    ${grouping.length ? `group by ${grouping.join(', ')}` : ''} having count(e.id)>0
    order by ${groups.length ? groups.map(key => `"${key}_id"`).join(', ') + ', ' : ''}unit limit 5001`;
  return client.query(sql, [companyId, locationId, plan.period.from, plan.period.to, plan.timezone, plan.filters?.partId || null, plan.filters?.vehicleId || null, partIds || null, plan.filters?.assetType || null, ...(money ? [plan.currency] : [])]);
}

export function askFillSourceHref(plan, row = {}) {
  if (!row.yardId) return undefined;
  if ((plan.filters?.partFamilyId || row.partFamilyId) && !(row.partId || plan.filters?.partId)) return undefined;
  if (plan.filters?.assetType && !(row.vehicleId || plan.filters?.vehicleId)) return undefined;
  const params = new URLSearchParams({ view: 'inventory', adminView: 'inventory', inventorySection: 'stock' });
  if (row.yardId) params.set('fillLocation', row.yardId);
  if (row.partId || plan.filters?.partId) params.set('fillPart', row.partId || plan.filters.partId);
  if (row.vehicleId || plan.filters?.vehicleId) params.set('fillVehicle', row.vehicleId || plan.filters.vehicleId);
  if (plan.metric === 'fill_quantity' && row.unit) params.set('fillUom', row.unit);
  const grain=calendarGrains.find(key=>row[key]);
  const period=(grain && askCalendarActionPeriod(grain,row[grain],plan.period)) || plan.period;
  params.set('fillFrom', period.from);
  params.set('fillTo', period.to);
  params.set('fillTimezone', plan.timezone);
  return `/?${params}`;
}

export async function executeAskFillPlan(plan, scope, context, dependencies = {}) {
  const capability = ASK_FILL_CAPABILITIES[plan?.metric];
  if (!capability) return unavailable('That fill measure is unavailable.');
  if (!Array.isArray(plan.groupBy) || new Set(plan.groupBy).size !== plan.groupBy.length || plan.groupBy.some(key => !capability.dimensions.includes(key)) || plan.groupBy.filter(key=>calendarGrains.includes(key)).length>1) return unavailable('Choose a supported fill grouping.');
  if (!isAskPeriod(plan.period)) return unavailable('Choose a valid date range.');
  try { if (!plan.timezone) throw Error(); new Intl.DateTimeFormat('en-US', { timeZone: plan.timezone }); } catch { return unavailable('Choose a valid time zone.'); }
  const filters = plan.filters || {};
  if (typeof filters !== 'object' || Array.isArray(filters) || Object.entries(filters).some(([key,value]) => key==='assetType' ? !['Truck','Trailer','Other'].includes(value) : !['partId','partFamilyId','vehicleId'].includes(key) || typeof value!=='string' || !uuid.test(value))) return unavailable('Choose valid part and vehicle filters.');
  if (plan.order && !['value_desc','value_asc'].includes(plan.order)) return unavailable('That ordering is unavailable.');
  const client = dependencies.client;
  if (!client?.query) throw new TypeError('A read transaction client is required');
  const authorized = await authorizeAskFillAccess(scope, context, dependencies);
  let familyMatch;
  if (filters.partFamilyId) {
    try { familyMatch=await resolveAskPartFamilyParts(filters.partFamilyId,authorized.companyId,{client}); }
    catch(error) {
      if (error.code==='ASK_PART_FAMILY_UNAVAILABLE') return unavailable(error.message);
      throw error;
    }
  }
  const groups = plan.groupBy.filter(key => key !== 'yard');
  const selections = groups.flatMap(key => [`${fillDimensions[key][0]} as "${key}_id"`, `${fillDimensions[key][1]} as "group_${key}"`]);
  const groupExpressions = groups.flatMap(key => fillDimensions[key]);
  const quantity = plan.metric === 'fill_quantity';
  const select = [...selections, "to_char(max(e.occurred_at) at time zone $5,'YYYY-MM-DD') as last_fill", "count(distinct (e.source_kind,e.id))::text as events", `${quantity ? 'e.uom_code' : "'fills'::text"} as unit`, `${quantity ? 'sum(e.quantity)' : 'count(distinct (e.source_kind,e.id))'}::text as value`];
  select.push(`(array_agg(jsonb_build_object('fillId',e.id,'source',e.source_kind,'part',p.part_number,
    'vehicle',a.unit_no,'quantity',e.quantity::text,'unit',e.uom_code) order by e.occurred_at desc,e.id))[1:5001] as record_refs`);
  const grouping = [...groupExpressions, ...(quantity ? ['e.uom_code'] : [])];
  const sql = `select ${select.join(', ')} ${fillSource(plan,'',true)}
    ${grouping.length ? `group by ${grouping.join(', ')}` : ''}
    order by ${groups.length ? groups.map(key => `"${key}_id"`).join(', ') + ', ' : ''}unit limit 5001`;
  let rows = [];
  let moreRecords=false;
  const recordLinks=[];
  let needsReview = false, lastFill;
  let eventCount = 0n;
  for (const location of authorized.locations) {
    const parameters=[authorized.companyId, location.id, plan.period.from, plan.period.to, plan.timezone, filters.partId || null, filters.vehicleId || null, familyMatch?.partIds || null, filters.assetType || null];
    const result = await client.query(sql, parameters);
    if (!useAskRowBudget(dependencies, result.rows.length)) return unavailable('This report exceeds the 5,000-row result limit. Narrow the period or filters.');
    for (const row of result.rows) {
      for(const event of row.record_refs || []) {
        if(recordLinks.length>=5000) { moreRecords=true; break; }
        const params=new URLSearchParams({view:'inventory',adminView:'inventory',inventorySection:'stock',
          companyId:authorized.companyId,fillLocation:location.id,fillEvent:event.fillId,fillSource:event.source});
        recordLinks.push({label:[event.part,event.vehicle,event.quantity+' '+event.unit].filter(Boolean).join(' · '),href:'/?'+params});
      }
      if (row.last_fill && (!lastFill || row.last_fill>lastFill)) lastFill=row.last_fill;
      if (row.events!=null) eventCount+=BigInt(row.events);
    }
    rows.push(...result.rows.map((row, index) => ({ id: `${location.id}:${index}`, yard: location.name, yardId: location.id, ...Object.fromEntries(groups.flatMap(key => [[key, row[`group_${key}`]], [`${key}Id`, row[`${key}_id`]]])), unit: row.unit, value: row.value == null ? null : String(row.value), unknownCount: '0' })));
    const review = await client.query(`select exists(select 1 from inventory_bulk_fill_evidence e join assets a on a.company_id=e.company_id and a.id=e.asset_id
      where e.company_id=$1 and e.location_id=$2 and e.evidence_status='needs_review'
        and e.occurred_at>=($3::date::timestamp at time zone $5) and e.occurred_at<(($4::date+1)::timestamp at time zone $5)
        and ($6::uuid is null or e.catalog_part_id=$6) and ($7::uuid is null or e.asset_id=$7)
        and ($8::uuid[] is null or e.catalog_part_id=any($8)) and ${askAssetTypeFilter('a','$9')}) as needs_review`, parameters);
    needsReview ||= review.rows[0]?.needs_review === true;
  }
  rows = aggregateAskRows(rows, plan.groupBy, plan.metric);
  for (const row of rows) row.href = askFillSourceHref(plan, row);
  const overview = [];
  if (lastFill) {
    overview.push({label:'Latest fill',name:lastFill});
    if (quantity) overview.push({label:'Recorded fills',name:String(eventCount)});
  }
  if (needsReview) overview.push({label:'Excluded fills',name:'Review needed'});
  return {
    title: capability.label, recordLinks, ...(moreRecords ? {moreRecords} : {}),
    ...(needsReview ? {comparisonCoverage:'partial'} : {}),
    scope: { companyId: authorized.companyId, companyName: authorized.company.name, locations: authorized.locations, period: plan.period, timezone: plan.timezone, assetType:filters.assetType, family:familyMatch?.family.label },
    ...presentAskReport({ metric: plan.metric, label: capability.label, rows, groupBy: plan.groupBy, order: plan.order, period:plan.period }),
    tables: [{ id: plan.metric, title: capability.label, overview, columns: [{ id: 'yard', label: 'Yard' }, ...groups.map(key => ({ id: key, label: key==='partFamily'?'Part family':key[0].toUpperCase() + key.slice(1) })), { id: 'value', label: capability.label, format: 'quantity' }, { id: 'unit', label: 'Unit' }], rows: orderAskRows(rows, plan.order) }],
    notices: [...(needsReview ? ['Some fill entries need review after their workorder source changed. They are excluded from these confirmed totals; open Fill history to reconcile them.'] : []), 'Only explicitly recorded physical fills are included, either posted standalone fills or verified annotations of existing workorder consumption. Corrections are excluded.', 'Existing workorder usage, purchases and stock movements are not inferred as individual fills. No recorded fills does not establish that no historical fills occurred.', 'Fills use the recorded occurrence date and event yard. Different quantity units remain separate; no conversion is assumed.',
      ...(filters.assetType ? [`Vehicle type: ${filters.assetType}.`] : []),
      ...(familyMatch ? [askFamilyScopeNotice(familyMatch, filters.partId)] : []),
    ],
    sources: authorized.locations.map(location => ({ label: `${capability.source} · ${location.name}`, href: askFillSourceHref(plan, { yardId: location.id }) })),
    definition: plan, asOf: new Date().toISOString(),
  };
}
