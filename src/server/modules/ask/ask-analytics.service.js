import { presentAskReport, useAskRowBudget, askSourceHref, orderAskRows, aggregateAskRows } from './ask-presentation.service.js';
import { currencyMinorDigits, isSupportedFinancialCurrency } from '../customer-documents/financial-money.js';
import { ASK_PURCHASE_PRICING_CAPABILITIES, executeAskPurchasePricingPlan } from './ask-purchase-pricing.service.js';
import { executeAskFinancialPlan } from './ask-financial.service.js';
import { ASK_FILL_CAPABILITIES, askFillSourceHref, authorizeAskFillAccess, executeAskFillPlan, readAskFillConsumptionRows } from './ask-fills.service.js';
import { ASK_REPAIR_CAPABILITIES, executeAskRepairCostPlan } from './ask-repair-costs.service.js';
import { authorizeAskRepairCostAccess } from '../workorders/workorder-repair-costs.service.js';
import { ASK_HISTORY_CAPABILITIES, authorizeAskHistoryAccess, executeAskHistoryPlan } from './ask-history.service.js';
import { authorizeProductModule } from '../access/product-module-access.service.js';
import { listProductModuleAccessRules } from '../../db/repositories/product-module-access.repo.js';
import { authorizeReportScope } from '../reports/reports-scope.js';
import { resolveReportEntities } from '../reports/purchase-receipts.repo.js';
import { ACTUAL_USAGE_CTE, COST_CTES } from '../inventory/inventory-usage-analytics.service.js';
import { askAssetTypeFilter, askCalendarDimensions, askFamilyScopeNotice, calendarGrains, compareAskReports, isAskPeriod, validateComparisonPeriod } from './ask-report-operators.js';
import { partFamilySql, resolveAskPartFamilyEntities, resolveAskPartFamilyParts } from './ask-product-families.js';

// Each metric is a fixed query over the canonical source; model text never becomes SQL.
export const ASK_CAPABILITIES = Object.freeze({
  invoice_charges: { label: 'Issued invoice charges', source: 'Customer documents', dimensions: ['yard','customer',...calendarGrains,'vehicle'] },
  payment_collected: { label: 'Payments collected', source: 'Customer payment events', dimensions: ['yard','customer',...calendarGrains,'vehicle'] },
  outstanding_balance: { label: 'Outstanding invoice balance', source: 'Customer documents and payment events', dimensions: ['yard','customer',...calendarGrains,'vehicle'] },
  received_quantity: { label: 'Received purchase quantity', source: 'Posted purchase-order deliveries', dimensions: ['yard','part','partFamily',...calendarGrains,'supplier'] },
  received_value: { label: 'Known received purchase value', source: 'Posted purchase-order deliveries', dimensions: ['yard','part','partFamily',...calendarGrains,'supplier'] },
  stock_on_hand: { label: 'Current usable stock', source: 'Local inventory stock snapshot', dimensions: ['yard','part','partFamily'] },
  stock_available: { label: 'Current available stock', source: 'Local inventory stock snapshot', dimensions: ['yard','part','partFamily'] },
  service_plan_count: { label: 'Planned services created', source: 'Vehicle service plans', dimensions: ['yard',...calendarGrains,'vehicle','status'] },
  workorder_count: { label: 'Workorders created', source: 'Workorder lifecycle records', dimensions: ['yard',...calendarGrains,'vehicle','status'] },
  workorder_turnaround_hours: { label: 'Average workorder turnaround hours', source: 'Workorder lifecycle records', dimensions: ['yard',...calendarGrains,'vehicle','status'] },
  inspection_due_count: { label: 'Inspections currently due', source: 'Inspection records', dimensions: ['yard',...calendarGrains,'vehicle','status'] },
  inspection_count: { label: 'Inspections requested', source: 'Inspection records', dimensions: ['yard',...calendarGrains,'vehicle','status'] },
  consumed_quantity: { label: 'Actual consumed quantity', source: 'Recorded workorder usage and standalone physical fills', dimensions: ['yard','part','partFamily',...calendarGrains,'vehicle'] },
  consumed_jobs: { label: 'Jobs with actual part usage', source: 'Recorded actual part usage', dimensions: ['yard','part','partFamily',...calendarGrains,'vehicle'] },
  consumed_known_cost: { label: 'Known actual part cost', source: 'Recorded workorder usage and standalone fill cost allocations', dimensions: ['yard','part','partFamily',...calendarGrains,'vehicle'] },
  ...ASK_PURCHASE_PRICING_CAPABILITIES,
  ...ASK_FILL_CAPABILITIES,
  ...ASK_REPAIR_CAPABILITIES,
  ...ASK_HISTORY_CAPABILITIES,
});
const currencyCodes=[]; const currencyDigits=[];
for (let a=65;a<=90;a++) for (let b=65;b<=90;b++) for (let c=65;c<=90;c++) {
  const code=String.fromCharCode(a,b,c); if (isSupportedFinancialCurrency(code)) { currencyCodes.push(code); currencyDigits.push(currencyMinorDigits(code)); }
}
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const unavailable=(text)=>({type:'unavailable',text,sources:[]});
const snapshotMetrics=new Set(['stock_on_hand','stock_available','inspection_due_count','outstanding_balance']);
const nativeAssetMetric=metric=>metric.startsWith('consumed_') || metric.startsWith('workorder_') || metric.startsWith('inspection_') ||
  metric==='service_plan_count' || Object.hasOwn(ASK_FILL_CAPABILITIES,metric) || Object.hasOwn(ASK_REPAIR_CAPABILITIES,metric);

// Rebind the location parameter in the canonical per-yard evidence query. The
// surrounding query can then count a workorder once across all selected yards.
const allYardUsage=`actual_usage as (
  select usage.* from unnest($2::uuid[]) as selected_location(id)
  cross join lateral (
    with ${ACTUAL_USAGE_CTE.replaceAll(/\$2\b/g,'selected_location.id')}
    select * from actual_usage
  ) usage
)`;

function validateOperators(plan,metric) {
  const capability=ASK_CAPABILITIES[metric];
  if (Object.hasOwn(plan,'period') && !isAskPeriod(plan.period)) return 'Choose a valid date range.';
  const error=validateComparisonPeriod(plan);
  if (error) return error;
  if (plan.comparisonPeriod && snapshotMetrics.has(metric)) return 'This measure shows a current snapshot. Choose a dated measure for period comparisons.';
  if (Array.isArray(plan.groupBy)) {
    if (plan.groupBy.filter(key=>calendarGrains.includes(key)).length>1) return 'Choose one date grouping: day, week, or month.';
    if (plan.groupBy.some(key=>['week','month','partFamily'].includes(key) && !capability.dimensions.includes(key))) return 'That grouping is not available for this measure.';
  }
  const {assetType,partFamilyId}=plan.filters || {};
  if (assetType != null && (!['Truck','Trailer','Other'].includes(assetType) || !nativeAssetMetric(metric))) return 'This measure does not support that vehicle type filter.';
  if (partFamilyId != null && (typeof partFamilyId!=='string' || !uuid.test(partFamilyId) || !capability.dimensions.includes('partFamily'))) return 'This measure does not support that product family filter.';
  return null;
}

function validate(plan) {
  const capability=Object.hasOwn(ASK_CAPABILITIES,plan?.metric) ? ASK_CAPABILITIES[plan.metric] : null;
  if (!capability) return 'That measure is not available from a verified source. Ask about recorded purchases, usage, fills, repairs, invoices or inspections.';
  if (plan.order && !['value_desc','value_asc'].includes(plan.order)) return 'That ordering is not supported.';
  if (!Array.isArray(plan.groupBy) || new Set(plan.groupBy).size!==plan.groupBy.length || plan.groupBy.some(x=>!capability.dimensions.includes(x))) return 'That grouping is not supported for this metric.';
  if (!isAskPeriod(plan.period)) return 'Choose a valid date range.';
  try { if (typeof plan.timezone !== 'string' || !plan.timezone) throw new Error('missing'); new Intl.DateTimeFormat('en-US',{timeZone:plan.timezone}); } catch { return 'Choose a valid time zone.'; }
  const filters=plan.filters || {};
  if (typeof filters !== 'object' || Array.isArray(filters)) return 'Choose valid supported filters.';
  if (Object.entries(filters).some(([key,value])=>!['assetType','partFamilyId'].includes(key) && (!['partId','supplierId','vehicleId'].includes(key) || typeof value!=='string' || !uuid.test(value)))) return 'Choose valid supported filters.';
  if ((plan.metric.startsWith('received_') && filters.vehicleId) || (!plan.metric.startsWith('received_') && filters.supplierId) || (!plan.metric.startsWith('consumed_') && !plan.metric.startsWith('received_') && filters.partId && !plan.metric.startsWith('stock_')) || (plan.metric.startsWith('stock_') && filters.vehicleId)) return 'That filter is not supported for this metric.';
  if ((plan.currency && !/^[A-Z]{3}$/.test(plan.currency)) || (plan.metric==='consumed_known_cost' && !/^[A-Z]{3}$/.test(plan.currency || ''))) return 'Choose a currency for known cost.';
  return null;
}
export async function authorizeAskScope(input,context,dependencies={}) {
  if (!Array.isArray(input?.locationIds)||!input.locationIds.length || new Set(input.locationIds).size!==input.locationIds.length || !uuid.test(input.companyId || '') || input.locationIds.some(id=>!uuid.test(id))) throw new TypeError('Valid company and locations required');
  return authorizeReportScope(input,context,dependencies);
}
export async function resolveAskEntities(searches,scope,dependencies={}) {
  if (!dependencies.client?.query) throw new TypeError('A read transaction client is required');
  scope=await authorizeAskScope({companyId:scope.companyId,locationIds:scope.locationIds},dependencies.context,dependencies);
  if (searches.some(search=>search.kind==='truck'||search.kind==='vehicle'||search.kind==='customer')) await authorizeAskPlanAccess({metric:'workorder_count'},scope,dependencies.context,dependencies);
  const results=[];
  for (const search of searches) {
    if (search.kind === 'partFamily') {
      results.push(...await resolveAskPartFamilyEntities([search],scope,dependencies));
      continue;
    }
    if (search.kind === 'customer') {
      if (typeof search.text !== 'string' || !search.text.trim() || search.text.length>120) { results.push({...search,choices:[],overflow:false}); continue; }
      const rows=(await dependencies.client.query(`select id,name from customer_directory_customers where company_id=$1 and name ilike '%'||$2||'%' order by (lower(name)=lower($2)) desc,name,id limit 11`,[scope.companyId,search.text.trim()])).rows;
      results.push({...search,choices:rows.slice(0,10).map(row=>({id:row.id,label:row.name})),overflow:rows.length>10});
      continue;
    }
    if (search.kind !== 'vehicle' && search.kind !== 'truck') {
      results.push(...await resolveReportEntities(dependencies.client,[search],scope));
      continue;
    }
    if (typeof search.text !== 'string' || !search.text.trim() || search.text.length>120) {
      results.push({...search,choices:[],overflow:false}); continue;
    }
    const rows=(await dependencies.client.query(`select a.id,a.unit_no,a.vin,a.name from assets a
      where a.company_id=$1 and (a.location_id=any($2::uuid[]) or exists (
        select 1 from operational_workorders w where w.company_id=a.company_id and w.asset_id=a.id and w.location_id=any($2::uuid[])
      )) and (not $4::boolean or a.unit_type='Truck')
      and (a.unit_no ilike '%'||$3||'%' or a.vin ilike '%'||$3||'%' or a.name ilike '%'||$3||'%')
      order by (lower(a.unit_no)=lower($3)) desc nulls last,a.unit_no,a.id limit 11`,[scope.companyId,scope.locationIds,search.text.trim(),search.kind==='truck'])).rows;
    results.push({...search,choices:rows.slice(0,10).map(row=>({id:row.id,label:[row.unit_no,row.name,row.vin].filter(Boolean).join(' · ')})),overflow:rows.length>10});
  }
  return results;
}

function catalogFamilyDimension() {
 const {id,label}=partFamilySql('family.family_code');
 return [id,label];
}

function catalogFamilyJoin(plan,catalogId,companyId) {
 return plan.groupBy.includes('partFamily') ? `left join parts_catalog_reporting_families family on family.company_id=${companyId} and family.catalog_part_id=${catalogId}` : '';
}

function queryFor(plan,allYards) {
 const received=plan.metric.startsWith('received_');
 if (plan.metric.startsWith('stock_') || plan.metric.startsWith('workorder_') || plan.metric.startsWith('inspection_') || plan.metric==='service_plan_count') return otherQuery(plan);
 const dim=received?{
   part:['coalesce(rl.catalog_part_id,pl.catalog_part_id)::text','coalesce(pl.part_number,\'Unknown\')'],
   partFamily:catalogFamilyDimension(),
   ...askCalendarDimensions('d.received_at'),
   supplier:['s.id::text','s.name'],
 }:{
   part:['a.catalog_part_id::text','p.part_number'],
   partFamily:catalogFamilyDimension(),
   ...askCalendarDimensions('a.used_at'),
   vehicle:['w.asset_id::text',"coalesce(nullif(v.unit_no,''),w.asset_id::text,'Unassigned')"],
 };
 const dims=plan.groupBy.filter(x=>x!=='yard');
 const selections=dims.flatMap(d=>[`${dim[d][0]} as "${d}_id"`,`${dim[d][1]} as "group_${d}"`]);
 const grouping=dims.flatMap(d=>dim[d]);
 let source,metric,unit,unknown,where;
 if(received) {
  source=`from inventory_purchase_delivery_lines dl join inventory_purchase_deliveries d on d.company_id=dl.company_id and d.id=dl.delivery_id join inventory_purchase_lines pl on pl.company_id=dl.company_id and pl.id=dl.purchase_line_id join inventory_purchase_orders po on po.company_id=pl.company_id and po.id=pl.order_id and po.id=d.order_id join inventory_suppliers s on s.company_id=po.company_id and s.id=po.supplier_id left join inventory_receipt_lines rl on rl.company_id=dl.company_id and rl.id=dl.receipt_line_id`;
  const partId='coalesce(rl.catalog_part_id,pl.catalog_part_id)';
  source+=` ${catalogFamilyJoin(plan,partId,'d.company_id')}`;
  where=`d.company_id=$1 and d.location_id=$2 and d.status='posted' and d.received_at>=($3::date::timestamp at time zone $5) and d.received_at<(($4::date+1)::timestamp at time zone $5) and ($7::uuid is null or ${partId}=$7) and ($8::uuid is null or s.id=$8) and ($6::text is null or rl.currency=$6 or rl.currency is null) and ($9::uuid[] is null or ${partId}=any($9)) and $10::text is null`;
  unit=plan.metric==='received_quantity'?'dl.uom_code':'rl.currency';
  metric=plan.metric==='received_quantity'?'sum(dl.usable_quantity)':'sum(case when upper(rl.currency)=any($11::text[]) then round(dl.usable_quantity*rl.unit_cost,($12::integer[])[array_position($11::text[],upper(rl.currency))]) end)';
  unknown=plan.metric==='received_value'?"count(*) filter(where dl.usable_quantity>0 and (rl.unit_cost is null or rl.currency is null or not (upper(rl.currency)=any($11::text[]))))":"0";
 } else {
  source=`from actual_usage a join operational_workorders w on w.company_id=$1 and w.id=a.workorder_id join parts_catalog p on p.company_id=$1 and p.id=a.catalog_part_id left join assets v on v.company_id=w.company_id and v.id=w.asset_id ${plan.metric==='consumed_known_cost'?'join cost_by_usage c on c.usage_key=a.usage_key':''} ${catalogFamilyJoin(plan,'p.id','p.company_id')}`;
  where=`($6::text is null or $6::text is not null) and ($7::uuid is null or a.catalog_part_id=$7) and ($8::uuid is null or w.asset_id=$8) and ($9::uuid[] is null or a.catalog_part_id=any($9)) and ${askAssetTypeFilter('v','$10')}`;
  unit=plan.metric==='consumed_quantity'?'a.uom_code':plan.metric==='consumed_known_cost'?'$6::text':"'jobs'::text";
  metric=plan.metric==='consumed_quantity'?'sum(a.quantity)':plan.metric==='consumed_jobs'?'count(distinct a.workorder_id)':'sum(c.selected_cost)';
  unknown=plan.metric==='consumed_known_cost'?"count(*) filter(where coalesce(c.has_unknown_cost,true) or coalesce(c.has_other_currency,false) or not coalesce(c.has_selected_cost,false))":"0";
 }
 const cte=received?'':`with ${plan.metric==='consumed_known_cost'?COST_CTES:allYards?allYardUsage:ACTUAL_USAGE_CTE} `;
 return `${cte}select ${[...selections,`${unit} as unit`,`${metric}::text as value`,`${unknown}::text as unknown_count`].join(', ')} ${source} where ${where} group by ${[...grouping,unit].join(', ')} order by ${[...grouping,unit].join(', ')} limit 5001`;
}

function otherQuery(plan) {
 const stock=plan.metric.startsWith('stock_'), inspection=plan.metric.startsWith('inspection_'), service=plan.metric==='service_plan_count';
 const time=service?'sp.created_at':plan.metric==='inspection_due_count'?'i.due_at':inspection?'i.requested_at':plan.metric==='workorder_turnaround_hours'?'w.closed_at':'w.created_at';
 const dims=stock?{part:['p.id::text','p.part_number'],partFamily:catalogFamilyDimension()}:{
   ...askCalendarDimensions(time),
   vehicle:[`${service?'sp':inspection?'i':'w'}.asset_id::text`,`coalesce(nullif(v.unit_no,''),${service?'sp':inspection?'i':'w'}.asset_id::text,'Unassigned')`],
   status:[service?'sp.state':`${inspection?'i':'w'}.status`,service?'sp.state':`${inspection?'i':'w'}.status`],
 };
 const groups=plan.groupBy.filter(x=>x!=='yard');
 const selects=groups.flatMap(d=>[`${dims[d][0]} as "${d}_id"`,`${dims[d][1]} as "group_${d}"`]);
 const group=groups.flatMap(d=>dims[d]);
 let source,where,unit,value;
 if(stock) {
   source=`inventory_items i join parts_catalog p on p.company_id=i.company_id and p.id=i.catalog_part_id ${catalogFamilyJoin(plan,'p.id','p.company_id')}`;
   where=`i.company_id=$1 and i.location_id=$2 and i.source_provider='local' and ($7::uuid is null or i.catalog_part_id=$7) and $8::uuid is null and $3::date is not null and $4::date is not null and $5::text is not null and ($6::text is null or $6::text is not null) and ($9::uuid[] is null or i.catalog_part_id=any($9)) and $10::text is null`;
   unit='i.uom_code'; value=plan.metric==='stock_available'?'sum(greatest(i.quantity_on_hand-i.quantity_reserved,0))':'sum(i.quantity_on_hand)';
 } else {
   const alias=service?'sp':inspection?'i':'w'; source=service?'vehicle_service_plans sp left join assets v on v.company_id=sp.company_id and v.id=sp.asset_id':inspection?'inspections i left join assets v on v.company_id=i.company_id and v.id=i.asset_id':'operational_workorders w left join assets v on v.company_id=w.company_id and v.id=w.asset_id';
   where=`${alias}.company_id=$1 and ${alias}.${service?'origin_location_id':'location_id'}=$2 and ${time}>=($3::date::timestamp at time zone $5) and ${time}<(($4::date+1)::timestamp at time zone $5) and $7::uuid is null and ($8::uuid is null or ${alias}.asset_id=$8) and ($6::text is null or $6::text is not null) and $9::uuid[] is null and ${askAssetTypeFilter('v','$10')}`;
   if(plan.metric==='inspection_due_count') where+=" and i.status not in ('completed','cancelled') and i.due_at<=now()";
   if(plan.metric==='workorder_turnaround_hours') where+=' and w.closed_at>=w.created_at';
   unit=plan.metric==='workorder_turnaround_hours'?"'hours'::text":service?"'plans'::text":inspection?"'inspections'::text":"'workorders'::text";
   value=plan.metric==='workorder_turnaround_hours'?"avg(extract(epoch from (w.closed_at-w.created_at))/3600)":"count(*)";
 }
 return `select ${[...selects,`${unit} as unit`,`${value}::text as value`,"'0'::text as unknown_count",...(plan.metric==='workorder_turnaround_hours'?["sum(extract(epoch from (w.closed_at-w.created_at)))::text as weight_sum","count(*)::text as sample_count"]:[])].join(', ')} from ${source} where ${where} group by ${[...group,unit].join(', ')} order by ${[...group,unit].join(', ')} limit 5001`;
}

export async function authorizeAskPlanAccess(plan,scope,context,dependencies={}) {
 if (Array.isArray(plan?.metrics)) {
   dependencies.budget ||= {remainingRows:5000};
   if (plan.metric || plan.metrics.length<2 || plan.metrics.length>5 || new Set(plan.metrics).size!==plan.metrics.length) throw new TypeError('Invalid metrics');
   let authorized; for (const metric of plan.metrics) authorized=await authorizeAskPlanAccess({...plan,metrics:undefined,metric},scope,context,dependencies);
   if (!authorized) throw new TypeError('At least one metric is required'); return authorized;
 }
 if (!plan || !Object.hasOwn(ASK_CAPABILITIES,plan.metric)) throw new TypeError('Unsupported metric');
 const operatorError=validateOperators(plan,plan.metric);
 if (operatorError) throw new TypeError(operatorError);
 const client=dependencies.client; if(!client?.query) throw new TypeError('A read transaction client is required');
 const authorized=await authorizeAskScope({companyId:scope.companyId,locationIds:scope.locationIds},context,{client});
 const moduleKey=plan.metric.startsWith('inspection_')?'inspections':(plan.metric.startsWith('workorder_')||plan.metric==='service_plan_count'||plan.metric.startsWith('consumed_')||Object.hasOwn(ASK_FILL_CAPABILITIES,plan.metric)||Object.hasOwn(ASK_REPAIR_CAPABILITIES,plan.metric)||Object.hasOwn(ASK_HISTORY_CAPABILITIES,plan.metric)||['invoice_charges','payment_collected','outstanding_balance'].includes(plan.metric))?'workorders':null;
 if (moduleKey) for(const location of authorized.locations) await (dependencies.authorizeProductModule || authorizeProductModule)(context,{companyId:authorized.companyId,locationId:location.id,moduleKey},'read',{
   listRules: params=>listProductModuleAccessRules(params,{query:client.query.bind(client)})
 });
 if (Object.hasOwn(ASK_HISTORY_CAPABILITIES,plan.metric)) await authorizeAskHistoryAccess(plan,authorized,context,dependencies);
 if (Object.hasOwn(ASK_REPAIR_CAPABILITIES,plan.metric)) await authorizeAskRepairCostAccess(authorized,context,{client});
 if (Object.hasOwn(ASK_FILL_CAPABILITIES,plan.metric) || plan.metric.startsWith('consumed_')) {
   await authorizeAskFillAccess(authorized,context,{...dependencies,authorizeModule:dependencies.authorizeProductModule});
 }
 return authorized;
}
export async function executeAskPlan(plan,scope,context,dependencies={}) {
 if (Array.isArray(plan?.metrics)) {
   dependencies.budget ||= {remainingRows:5000};
   if (plan.metric || plan.metrics.length<2 || plan.metrics.length>5 || new Set(plan.metrics).size!==plan.metrics.length) return unavailable('Choose two to five different supported metrics.');
   for (const metric of plan.metrics) {
     if (!Object.hasOwn(ASK_CAPABILITIES,metric)) return unavailable('Choose a measure from a verified source.');
     const error=validateOperators(plan,metric);
     if (error) return unavailable(error);
   }
   const reports=[];
   for (const metric of plan.metrics) {
     const report=await executeAskPlan({...plan,metrics:undefined,metric},scope,context,dependencies);
     if (report.type==='unavailable') return report;
     reports.push(report);
   }
   const scoped=reports.find(report=>report.scope.locations?.length);
   const mixedScope=scoped && reports.some(report=>!report.scope.locations?.length);
   const tables=reports.flatMap(report=>!mixedScope || report.scope.locations?.length ? report.tables || [] :
     (report.tables || []).map(table=>({...table,title:`${table.title} · Company-wide archive`}))
   );
   const notices=[...new Set(reports.flatMap(report=>report.notices || []))];
   if (mixedScope) notices.unshift('Selected yards apply to native records. The company-wide archive has no historical shop attribution.');
   return {title:reports.map(report=>report.title).join(' and '),scope:(scoped || reports[0]).scope,metrics:reports.flatMap(report=>report.metrics || []),charts:reports.flatMap(report=>report.charts || []),tables,notices,sources:[...new Map(reports.flatMap(report=>report.sources || []).map(source=>[JSON.stringify(source),source])).values()],definition:plan,asOf:new Date().toISOString()};
 }
 if (!Object.hasOwn(ASK_CAPABILITIES,plan?.metric)) return unavailable('That measure is not available from a verified source. Ask about recorded purchases, usage, fills, repairs, invoices or inspections.');
 if (!isAskPeriod(plan.period)) return unavailable('Choose a valid date range.');
 const operatorError=validateOperators(plan,plan.metric);
 if (operatorError) return unavailable(operatorError);
 if (plan.comparisonPeriod) {
   const {comparisonPeriod,...single}=plan;
   dependencies.budget ||= {remainingRows:5000};
   const current=await executeAskPlan(single,scope,context,dependencies);
   if (current.type==='unavailable') return current;
   const baseline=await executeAskPlan({...single,period:comparisonPeriod},scope,context,dependencies);
   if (baseline.type==='unavailable') return baseline;
   const reportChange=!Object.hasOwn(ASK_HISTORY_CAPABILITIES,plan.metric);
   return compareAskReports(current,baseline,plan,{reportChange});
 }
 if (Object.hasOwn(ASK_PURCHASE_PRICING_CAPABILITIES,plan.metric)) {
   const authorized=await authorizeAskPlanAccess(plan,scope,context,dependencies);
   return executeAskPurchasePricingPlan(plan,authorized,context,dependencies);
 }
 if (['invoice_charges','payment_collected','outstanding_balance'].includes(plan?.metric)) return executeAskFinancialPlan(plan,scope,context,dependencies);
 if (Object.hasOwn(ASK_FILL_CAPABILITIES,plan?.metric)) return executeAskFillPlan(plan,scope,context,dependencies);
 if (Object.hasOwn(ASK_REPAIR_CAPABILITIES,plan?.metric)) {
   const authorized=await authorizeAskPlanAccess(plan,scope,context,dependencies);
   return executeAskRepairCostPlan(plan,authorized,context,dependencies);
 }
 if (Object.hasOwn(ASK_HISTORY_CAPABILITIES,plan?.metric)) {
   const authorized=await authorizeAskPlanAccess(plan,scope,context,dependencies);
   return executeAskHistoryPlan(plan,authorized,context,dependencies);
 }
 if (plan.metric==='consumed_known_cost' && !plan.currency) return {...unavailable('Choose a currency for known cost.'),requiredField:'currency'};
 const error=validate(plan); if(error) return unavailable(error);
 const client=dependencies.client; if(!client?.query) throw new TypeError('A read transaction client is required');
 const authorized=await authorizeAskPlanAccess(plan,scope,context,dependencies);
 let familyMatch;
 if (plan.filters?.partFamilyId) {
   try { familyMatch=await resolveAskPartFamilyParts(plan.filters.partFamilyId,authorized.companyId,{client}); }
   catch (error) {
     if (error.code==='ASK_PART_FAMILY_UNAVAILABLE') return unavailable(error.message);
     throw error;
   }
 }
 let rows=[]; const metric=ASK_CAPABILITIES[plan.metric];
 // Read short purchase summaries once at day precision. Keep the requested
 // table, filters and saved plan at their original level of aggregation.
 const days=(Date.parse(plan.period.to)-Date.parse(plan.period.from))/86400000;
 const dailySummary=['received_value','received_quantity'].includes(plan.metric)
   && !plan.groupBy.length && days>0 && days<31;
 const queryPlan=dailySummary ? {...plan,groupBy:['day']} : plan;
 const allYards=plan.metric==='consumed_jobs' && !plan.groupBy.includes('yard') && authorized.locations.length>1;
 for(const location of allYards?[{id:authorized.locationIds,name:'All selected yards'}]:authorized.locations) {
  const values=[authorized.companyId,location.id,plan.period.from,plan.period.to,plan.timezone,plan.currency||null,plan.filters?.partId||null,(plan.metric.startsWith('received_')?plan.filters?.supplierId:plan.filters?.vehicleId)||null,familyMatch?.partIds || null,plan.filters?.assetType || null];
  if (plan.metric==='received_value') values.push(currencyCodes,currencyDigits);
  const result=await client.query(queryFor(queryPlan,allYards),values);
  if (!useAskRowBudget(dependencies,result.rows.length)) return unavailable('This report exceeds the 5,000-row result limit. Narrow the period or filters.');
  if (plan.metric==='consumed_quantity' || plan.metric==='consumed_known_cost') {
    const fills=await readAskFillConsumptionRows(plan,authorized.companyId,location.id,client,familyMatch?.partIds);
    if (!useAskRowBudget(dependencies,fills.rows.length)) return unavailable('This report exceeds the 5,000-row result limit. Narrow the period or filters.');
    result.rows.push(...fills.rows);
  }
  for(const row of result.rows) rows.push({id:`${location.id}:${rows.length}`,yard:location.name,yardId:allYards?undefined:location.id,...Object.fromEntries(queryPlan.groupBy.filter(x=>x!=='yard').flatMap(key=>[[key,row[`group_${key}`] ?? 'Unassigned'],[`${key}Id`,row[`${key}_id`] ?? null]])),unit:row.unit ?? 'Unknown',value:row.value===null?null:String(row.value),unknownCount:String(row.unknown_count || '0'),...(row.sample_count!==undefined?{sampleCount:row.sample_count,weightSum:row.weight_sum}:{})});
 }
 const money=plan.metric==='received_value'||plan.metric==='consumed_known_cost';
 const columns=[{id:'yard',label:'Yard'},...plan.groupBy.filter(x=>x!=='yard').map(x=>({id:x,label:x==='partFamily'?'Part family':x[0].toUpperCase()+x.slice(1)})),{id:'value',label:metric.label,format:money?'money':'quantity'},{id:'unit',label:money?'Currency':'Unit'},{id:'unknownCount',label:'Rows with unknown cost'}];
 const missingCost=rows.reduce((sum,row)=>sum+BigInt(row.unknownCount||0),0n);
 const notices=[...(missingCost>0n?[`${missingCost} rows have unknown or incomplete cost; known subtotals exclude missing amounts.`]:[]),metric.source+'. Results are grouped by yard and unit or currency.',...(money?['Known amounts exclude missing costs; rows with unknown cost are shown separately. No currency conversion is performed.',...(plan.metric==='received_value'?['Purchase values round each receipt line to its currency precision before summing, matching Reports. Unsupported currencies have unknown values.']:[])]:[]),...(plan.metric.startsWith('received_')?['Only posted purchase-order deliveries are included; opening balances and direct receipts are excluded.']:plan.metric.startsWith('consumed_')?['Only recorded actual usage with install or consumption evidence is included. Individual physical fills are reported separately from explicit fill records.']:plan.metric.startsWith('stock_')?['Current local-authority stock snapshot, not a historical balance; held stock is not included.']:plan.metric==='workorder_turnaround_hours'?['Closed workorders grouped by close date; duration is from creation to closure. Missing or invalid timestamps are excluded.']:plan.metric==='service_plan_count'?['Plans are grouped by creation date and current state. Due status is not inferred; mileage and policy evidence are required.']:plan.metric==='workorder_count'?['Workorders are grouped by creation date and current status.']:plan.metric==='inspection_due_count'?['Open inspections with a recorded due date at or before the current time, grouped by due date. Missing due dates are excluded.']:['Inspections are grouped by request date and current status; due and missing-mileage status are not inferred.'])];
 const dailyRows=dailySummary ? aggregateAskRows(rows,['day'],plan.metric) : [];
 if (dailySummary) rows=rows.map(({day,dayId,...summary})=>summary);
 rows=aggregateAskRows(rows,plan.groupBy,plan.metric);
 const includesFills=plan.metric==='consumed_quantity'||plan.metric==='consumed_known_cost';
 if(includesFills) notices.push('Actual usage includes workorder consumption and explicitly recorded standalone fills, excluding corrected fills. Workorders use their usage date; fills use their physical occurrence date. Jobs with usage counts workorders only.');
 if(plan.filters?.assetType) notices.push(`Vehicle type: ${plan.filters.assetType}. Results use each event's yard and the registered vehicle type.`);
 if(familyMatch) notices.push(askFamilyScopeNotice(familyMatch, plan.filters?.partId));
 const sourcePlan={...plan,locationIds:authorized.locations.map(location=>location.id)};
 for (const row of rows) if(!includesFills) row.href=askSourceHref(plan.metric,sourcePlan,row);
 const orderedRows=orderAskRows(rows,plan.order);
 const presentation=presentAskReport({metric:plan.metric,label:metric.label,rows,groupBy:plan.groupBy,money,order:plan.order,period:plan.period});
 if (dailySummary) {
  const daily=presentAskReport({metric:plan.metric,label:metric.label,rows:dailyRows,groupBy:['day'],money,period:plan.period});
  presentation.charts=daily.charts.filter(chart=>chart.points.length>1);
 }
 return {title:metric.label,scope:{companyId:authorized.companyId,companyName:authorized.company.name,locations:authorized.locations,period:plan.period,timezone:plan.timezone,currency:plan.currency||undefined,assetType:plan.filters?.assetType,family:familyMatch?.family.label},...presentation,tables:[{id:plan.metric,title:metric.label,columns,rows:orderedRows}],notices,sources:[{label:metric.source,href:askSourceHref(plan.metric,sourcePlan)},...(includesFills?authorized.locations.map(location=>({label:`Recorded physical fills · ${location.name}`,href:askFillSourceHref(plan,{yardId:location.id})})):[])],definition:plan,asOf:new Date().toISOString()};
}
