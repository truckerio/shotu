import { COST_CTES } from '../inventory/inventory-usage-analytics.service.js';
import { currencyMinorDigits, formatMinorUnits, isSupportedFinancialCurrency } from '../customer-documents/financial-money.js';
import { decimalMinorUnits } from '../customer-payments/customer-payment-summary.js';
import { orderAskRows, presentAskReport, useAskRowBudget } from './ask-presentation.service.js';
import { askAssetTypeFilter, askCalendarBucket, calendarGrains } from './ask-report-operators.js';

const dimensions = Object.freeze(['yard',...calendarGrains,'vehicle']);
const source = 'Closed workorders, actual part allocations, work-log time and reviewed repair cost evidence';
export const ASK_REPAIR_CAPABILITIES = Object.freeze({
  repair_cost_coverage: {label:'Repair cost and coverage',source,dimensions},
  repair_total_cost: {label:'Complete actual repair cost',source,dimensions},
  repair_known_parts_cost: {label:'Known actual repair parts cost',source,dimensions},
  repair_known_labor_cost: {label:'Known actual internal labor cost',source,dimensions},
  repair_known_vendor_cost: {label:'Known net outside repair cost',source,dimensions},
  actual_labor_minutes: {label:'Recorded actual labor time',source:'Current work-log entries and their work dates',dimensions},
});

const COMPONENTS = ['parts','labor','vendor'];
const selectedComponent = {
  repair_known_parts_cost:'parts', repair_known_labor_cost:'labor', repair_known_vendor_cost:'vendor',
};
const unavailable = text => ({type:'unavailable',text,sources:[]});

const REPAIR_SQL = `with ${COST_CTES}, jobs as (
  select w.id,w.company_id,w.location_id,w.asset_id,w.serial,
         coalesce(nullif(a.unit_no,''), w.asset_id::text, 'Unassigned') vehicle,
         to_char(w.closed_at at time zone $5,'YYYY-MM-DD') as day
  from operational_workorders w
  left join assets a on a.company_id=w.company_id and a.id=w.asset_id
  where w.company_id=$1 and w.location_id=$2 and w.status in ('closed','odoo_entered')
    and w.closed_at>=($7::date::timestamp at time zone $5) and w.closed_at<(($8::date+1)::timestamp at time zone $5)
    and ($9::uuid is null or w.asset_id=$9) and ${askAssetTypeFilter('a','$11')}
  order by w.closed_at,w.id limit 5001
), part_amounts as (
  select a.workorder_id, round(sum(c.selected_cost),$10::integer) as amount,
    bool_or(coalesce(c.has_unknown_cost,true) or coalesce(c.has_other_currency,false) or not coalesce(c.has_selected_cost,false)) as incomplete
  from actual_usage a join jobs w on w.id=a.workorder_id
  join cost_by_usage c on c.usage_key=a.usage_key group by a.workorder_id
)
select w.id,w.asset_id,w.vehicle,w.day,w.serial,review.coverage,
       p.amount::text as parts_amount,
       (coalesce(p.incomplete,false)
        or exists (select 1 from workorder_aggregate_part_usages other
          where other.company_id=w.company_id and other.workorder_id=w.id and other.location_id<>w.location_id
          and other.status='consumed' and other.quantity+other.adjustment_total>0)
        or exists (select 1 from workorder_serialized_part_usages other
          where other.company_id=w.company_id and other.workorder_id=w.id and other.location_id<>w.location_id
          and other.status in ('installed','removed'))
        or exists (select 1 from workorder_manual_part_evidence manual
          left join lateral (
            select amendment.action from workorder_manual_part_amendments amendment
            where amendment.company_id=manual.company_id and amendment.workorder_id=manual.workorder_id
              and amendment.evidence_id=manual.evidence_id
            order by amendment.created_at desc,amendment.id desc limit 1
          ) correction on true
          where manual.company_id=w.company_id and manual.workorder_id=w.id
            and correction.action is distinct from 'voided')
       ) as parts_incomplete,
       labor.amount::text as labor_amount, labor.minutes::text as labor_minutes,
       (coalesce(labor.incomplete,false) or exists (select 1 from workorder_repair_cost_events other
         where other.company_id=w.company_id and other.workorder_id=w.id and other.location_id<>w.location_id and other.kind='labor')) as labor_incomplete,
       vendor.amount::text as vendor_amount, (coalesce(vendor.incomplete,false) or exists (select 1 from workorder_repair_cost_events other
         where other.company_id=w.company_id and other.workorder_id=w.id and other.location_id<>w.location_id and other.kind='vendor_bill')) as vendor_incomplete
from jobs w left join part_amounts p on p.workorder_id=w.id
left join lateral (
  select case when e.kind='review' and e.source_fingerprint=workorder_repair_cost_fingerprint(w.company_id,w.location_id,w.id)
    then e.coverage end as coverage from workorder_repair_cost_events e
  where e.company_id=w.company_id and e.location_id=w.location_id and e.workorder_id=w.id
  order by e.sequence desc limit 1
) review on true
left join lateral (
  select sum(entry.minutes) as minutes,
    sum(cost.amount) filter(where cost.currency=$6) as amount,
    bool_or(entry.minutes>0 and (cost.id is null or cost.currency<>$6)) as incomplete
  from workorder_labor_entries entry
  join workorder_labor_entry_revisions revision on revision.company_id=entry.company_id
    and revision.workorder_id=entry.workorder_id and revision.entry_id=entry.id and revision.version=entry.version
  left join lateral (
    select e.id,e.amount,e.currency from workorder_repair_cost_events e
    where e.company_id=w.company_id and e.location_id=w.location_id and e.workorder_id=w.id
      and e.kind='labor' and e.labor_revision_id=revision.id
    order by e.sequence desc limit 1
  ) cost on true
  where entry.company_id=w.company_id and entry.workorder_id=w.id
) labor on true
left join lateral (
  select sum(case when reversal.id is null then coalesce(correction.amount,bill.amount) else 0 end)
      filter(where coalesce(correction.currency,bill.currency)=$6 and (reversal.id is not null or not stock.duplicate)) as amount,
    bool_or(reversal.id is null and (coalesce(correction.currency,bill.currency)<>$6 or stock.duplicate)) as incomplete
  from workorder_repair_cost_events bill
  left join workorder_repair_cost_events reversal
    on reversal.company_id=bill.company_id and reversal.workorder_id=bill.workorder_id
    and reversal.kind='vendor_reversal' and reversal.reverses_id=bill.id
  left join lateral (
    select e.amount,e.currency from workorder_repair_cost_events e
    where e.company_id=bill.company_id and e.workorder_id=bill.workorder_id
      and e.kind='vendor_correction' and e.corrects_id=bill.id
    order by e.sequence desc limit 1
  ) correction on true
  cross join lateral (select workorder_repair_cost_stock_bill_match(bill.company_id,bill.vendor_name,bill.bill_reference) as duplicate) stock
  where bill.company_id=w.company_id and bill.location_id=w.location_id and bill.workorder_id=w.id and bill.kind='vendor_bill'
) vendor on true order by w.day,w.id`;

const TIME_SQL = `select w.id,w.asset_id,w.serial,
  coalesce(nullif(a.unit_no,''),w.asset_id::text,'Unassigned') as vehicle,
  e.work_date::text as day,e.minutes::text as labor_minutes
from workorder_labor_entries e
join operational_workorders w on w.company_id=e.company_id and w.id=e.workorder_id
left join assets a on a.company_id=w.company_id and a.id=w.asset_id
where e.company_id=$1 and w.location_id=$2 and e.work_date between $3::date and $4::date
 and ($5::uuid is null or w.asset_id=$5) and ${askAssetTypeFilter('a','$6')} and w.status<>'cancelled'
order by e.work_date,w.id,e.id limit 5001`;

function reportRows(records, plan, digits) {
  const groups = new Map();
  const timed = plan.metric==='actual_labor_minutes';
  for (const row of records) {
    const dates=Object.fromEntries(calendarGrains.map(grain=>[grain,askCalendarBucket(row.day,grain)]));
    const ids = {yard:row.yardId,...dates,vehicle:row.asset_id};
    const labels = {yard:row.yard,...dates,vehicle:row.vehicle};
    const key = JSON.stringify(plan.groupBy.map(dim=>ids[dim]));
    const group = groups.get(key) || {
      id:key,dimensions:Object.fromEntries(plan.groupBy.flatMap(dim=>[[dim,labels[dim]],[`${dim}Id`,ids[dim]]])),
      workorderId:row.id, amounts:{parts:null,labor:null,vendor:null}, unresolved:{parts:0,labor:0,vendor:0}, complete:0,jobs:0,minutes:null,
    };
    if (group.workorderId!==row.id) group.workorderId=null;
    if (row.labor_minutes!=null) group.minutes=(group.minutes ?? 0n)+BigInt(row.labor_minutes);
    else if (row.coverage?.labor && !row.labor_incomplete) group.minutes ??= 0n;
    if (!timed) {
      let allComplete = true;
      group.jobs += 1;
      for (const component of COMPONENTS) {
        const complete = row.coverage?.[component]===true && !row[`${component}_incomplete`];
        const amount = row[`${component}_amount`];
        if (amount != null || complete) {
          group.amounts[component]=(group.amounts[component] ?? 0n)+(amount==null ? 0n : decimalMinorUnits(amount,digits));
        }
        if (!complete) {
          allComplete = false;
          group.unresolved[component] += 1;
        }
      }
      if (allComplete) group.complete += 1;
    }
    groups.set(key,group);
  }
  return [...groups.values()].map(group => {
    const href = group.workorderId ? workorderEvidenceHref(group.workorderId, timed && group.dimensions.day) : undefined;
    if (timed) return {id:group.id,...group.dimensions,href,value:group.minutes.toString(),unit:'min',unknownCount:'0'};
    const format = amount => amount===null ? null : formatMinorUnits(amount,digits);
    const component = selectedComponent[plan.metric];
    const known = Object.values(group.amounts).filter(amount=>amount!=null);
    const subtotal = known.length ? known.reduce((sum,amount)=>sum+amount,0n) : null;
    return {
      id:group.id,...group.dimensions,href,currency:plan.currency,unit:plan.currency,
      value:format(component ? group.amounts[component] : group.complete===group.jobs ? subtotal : null),
      unknownCount:String(component ? group.unresolved[component] : group.jobs-group.complete),
      knownSubtotal:format(subtotal), jobs:String(group.jobs),completeJobs:String(group.complete),
      laborMinutes:group.minutes?.toString() ?? null,
      ...Object.fromEntries(COMPONENTS.flatMap(name=>[
        [`${name}Amount`,format(group.amounts[name])],[`${name}Unknown`,String(group.unresolved[name])],
      ])),
    };
  });
}

function workorderEvidenceHref(id, day) {
  const target = `/?workorder=${encodeURIComponent(id)}&section=parts`;
  return day ? `${target}&laborDate=${encodeURIComponent(day)}` : target;
}

export async function executeAskRepairCostPlan(plan, authorized, context, dependencies) {
  const capability = ASK_REPAIR_CAPABILITIES[plan.metric];
  const timed = plan.metric==='actual_labor_minutes';
  const assetType = plan.filters?.assetType ?? null;
  const vehicleId = plan.filters?.vehicleId || null;
  if (!capability) return unavailable('That repair cost measure is unavailable.');
  if (!timed && !plan.currency) return {...unavailable('Choose a currency for the repair costs.'),requiredField:'currency'};
  if (!timed && !isSupportedFinancialCurrency(plan.currency)) return unavailable('Choose a supported currency for the repair costs.');
  if (!Array.isArray(plan.groupBy) || new Set(plan.groupBy).size!==plan.groupBy.length
      || plan.groupBy.some(key=>!dimensions.includes(key))
      || plan.groupBy.filter(key=>calendarGrains.includes(key)).length>1
      || Object.keys(plan.filters || {}).some(key=>!['assetType','vehicleId'].includes(key))
      || (assetType!==null && !['Truck','Trailer','Other'].includes(assetType))) {
    return unavailable('Choose a supported repair grouping or vehicle filter.');
  }
  const digits = timed ? 0 : currencyMinorDigits(plan.currency);
  const records = [];
  for (const location of authorized.locations) {
    const {companyId} = authorized, {from,to} = plan.period;
    const params = timed ? [companyId,location.id,from,to,vehicleId,assetType]
      : [companyId,location.id,'0001-01-01','9999-12-31',plan.timezone,plan.currency,from,to,vehicleId,digits,assetType];
    const rows = (await dependencies.client.query(timed ? TIME_SQL : REPAIR_SQL,params)).rows;
    if (!useAskRowBudget(dependencies,rows.length)) return unavailable('Narrow the period or vehicle filter for this report.');
    records.push(...rows.map(row=>({...row,yard:location.name,yardId:location.id})));
  }
  const rows = reportRows(records,plan,digits);
  const evidenceLimit = 12;
  const workorders = new Map(records.filter(record=>record.id).map(record=>[record.id,record.serial]));
  const daily = timed && plan.groupBy.includes('day');
  const evidence = new Map();
  for (const {id,serial,day} of records) {
    if (!id) continue;
    const href = workorderEvidenceHref(id, daily && day);
    const label = serial ? `Workorder ${serial}` : 'Workorder cost evidence';
    evidence.set(href, {label:daily ? `${label} · ${day}` : label, href});
  }
  const recordLinks = [...evidence.values()];
  const columns = [...plan.groupBy.map(id=>({id,label:id[0].toUpperCase()+id.slice(1)})),
    {id:'value',label:capability.label,format:timed?'quantity':'money'},
    ...(timed ? [{id:'unit',label:'Unit'}] : [
      {id:'currency',label:'Currency'},
      {id:'knownSubtotal',label:'Known subtotal',format:'money'},
      {id:'partsAmount',label:'Known parts',format:'money'},
      {id:'laborAmount',label:'Known internal labor',format:'money'},
      {id:'vendorAmount',label:'Known outside repairs',format:'money'},
      {id:'laborMinutes',label:'Recorded labor minutes'},
      {id:'jobs',label:'Closed workorders'}, {id:'completeJobs',label:'Complete workorders'},
      {id:'partsUnknown',label:'Incomplete parts'},
      {id:'laborUnknown',label:'Incomplete labor'},
      {id:'vendorUnknown',label:'Incomplete outside repairs'},
    ]),
  ];
  return {
    title:capability.label,
    scope:{companyId:authorized.companyId,companyName:authorized.company.name,locations:authorized.locations,period:plan.period,timezone:plan.timezone,
      ...(timed?{}:{currency:plan.currency}),...(assetType?{assetType}:{})},
    ...presentAskReport({metric:plan.metric,label:capability.label,rows,groupBy:plan.groupBy,money:!timed,order:plan.order,period:plan.period}),
    tables:[{id:plan.metric,title:capability.label,columns,rows:orderAskRows(rows,plan.order),
      ...(timed ? {overview:[{label:'Workorders with labor',name:String(workorders.size)},{label:'Time entries',name:String(records.length)}]} : {})}],
    notices:[...(assetType ? [`Vehicle type: ${assetType}. Results use the registered vehicle type.`] : []),
      ...(recordLinks.length>evidenceLimit ? [`Showing evidence links for ${evidenceLimit} of ${recordLinks.length} ${daily ? 'workorder dates' : 'contributing workorders'}.`] : []),...(timed ? ['Current time entries use their work-log dates and the current workorder yard. Open jobs can have recorded time. Missing time entries remain outside this report.'] : [
      'Workorders are selected by close date. Parts use recorded net usage from the workorder yard and current cost evidence for that usage.',
      'The known subtotal combines recorded amounts in the selected currency. Missing costs, other currencies, unresolved legacy manual use and out-of-scope inventory use remain incomplete. Currencies are never converted.',
      'A complete total requires a current review and evidence for parts, internal labor, and outside repairs. An explicitly verified absence contributes zero. Incomplete totals are blank.',
      'Outside repair amounts are verified net service lines, excluding tax, stock purchases, and reversed bills. Customer charges and payments are separate.',
    ])],
    recordLinks, sources:recordLinks.slice(0,evidenceLimit),
    definition:plan,asOf:new Date().toISOString(),
  };
}
