import { presentAskReport, useAskRowBudget, askSourceHref, orderAskRows, aggregateAskRows } from './ask-presentation.service.js';
import { authorizeReportScope } from '../reports/reports-scope.js';
import { authorizeProductModule } from '../access/product-module-access.service.js';
import { listProductModuleAccessRules } from '../../db/repositories/product-module-access.repo.js';
import { currencyMinorDigits, formatMinorUnits, isSupportedFinancialCurrency } from '../customer-documents/financial-money.js';
import { askCalendarBucket, calendarGrains } from './ask-report-operators.js';
import { decimalMinorUnits } from '../customer-payments/customer-payment-summary.js';

const CAPABILITIES = Object.freeze({
  invoice_charges: 'Issued invoice charges',
  payment_collected: 'Recorded net payments',
  outstanding_balance: 'Current balance due',
});
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const date = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
const unavailable = text => ({ type: 'unavailable', text, sources: [] });

// A permanent document is one receivable. Its latest revision determines the
// current invoice; payment events remain attached to the permanent document.
export const INVOICES = `with invoices as (
 select d.id, d.document_number, d.company_id, d.location_id, r.id as revision_id, r.issued_at, r.currency, r.total_amount,
        r.recipient_snapshot->>'customerId' as customer_id,
        coalesce(nullif(r.recipient_snapshot->>'company',''), nullif(r.recipient_snapshot->>'name',''), 'Unknown customer') as customer,
        nullif(r.snapshot->'unit'->>'id','') as asset_id,
        nullif(r.snapshot->'unit'->>'label','') as vehicle,
        coalesce(ledger.confirmed, false) as confirmed, coalesce(ledger.received, 0)::text as received
 from customer_documents d
 join lateral (select * from customer_document_revisions revision
   where revision.company_id=d.company_id and revision.document_id=d.id
   order by revision.revision_number desc limit 1) r on true
 join lateral (select bool_or(e.kind in ('tracking_started','opening_confirmed')) as confirmed,
   sum(case when e.kind='receipt' then e.amount else -e.amount end) as received
   from customer_invoice_payment_events e where e.company_id=d.company_id and e.document_id=d.id) ledger on true
 where d.company_id=$1 and d.location_id=$2 and d.document_type='invoice'
   and exists (select 1 from customer_document_events e where e.company_id=d.company_id and e.revision_id=r.id and e.event_type='issued')
   and not exists (select 1 from customer_document_events e where e.company_id=d.company_id and e.revision_id=r.id and e.event_type in ('voided','superseded'))
   and ($6::text is null or r.currency=$6) and ($7::text is null or r.recipient_snapshot->>'customerId'=$7)
   and ($8::text is null or r.snapshot->'unit'->>'id'=$8)
)`;
const invoiceQuery = `${INVOICES}
 select i.id, i.document_number, i.revision_id, i.currency, i.total_amount::text, i.received, i.confirmed, i.customer_id, i.customer, i.asset_id, i.vehicle,
        to_char(i.issued_at at time zone $5,'YYYY-MM-DD') as day
 from invoices i where i.issued_at>=($3::date::timestamp at time zone $5)
   and i.issued_at<(($4::date+1)::timestamp at time zone $5) order by i.id limit 5001`;
const unconfirmedQuery = `${INVOICES} select count(*)::text as count from invoices where not confirmed and $3::date is not null and $4::date is not null and $5::text is not null`;
const paymentQuery = `${INVOICES}
 select i.id, i.document_number, i.revision_id, i.currency, i.customer_id, i.customer, i.asset_id, i.vehicle, i.confirmed,
        to_char(e.occurred_on,'YYYY-MM-DD') as day,
        e.id as event_id, e.kind, (case when e.kind='receipt' then e.amount else -e.amount end)::text as amount
 from invoices i join customer_invoice_payment_events e on e.company_id=i.company_id and e.document_id=i.id
 where e.kind in ('receipt','refund','reversal') and e.occurred_on between $3::date and $4::date
   and $5::text is not null
 order by i.id,e.occurred_on,e.id limit 5001`;

export async function executeAskFinancialPlan(plan, scope, context, dependencies = {}) {
  if (!Object.hasOwn(CAPABILITIES, plan?.metric)) return unavailable('That financial metric is not supported.');
  if (plan.order && !['value_desc','value_asc'].includes(plan.order)) return unavailable('That ordering is not supported.');
  if (!Array.isArray(plan.groupBy) || new Set(plan.groupBy).size !== plan.groupBy.length || plan.groupBy.some(key => !['yard','customer','vehicle',...calendarGrains].includes(key)) || plan.groupBy.filter(key=>calendarGrains.includes(key)).length>1) return unavailable('That financial grouping is not supported.');
  if (!date(plan.period?.from) || !date(plan.period?.to) || plan.period.from > plan.period.to) return unavailable('Choose a valid date range.');
  try { if (!plan.timezone) throw new Error(); new Intl.DateTimeFormat('en-US', { timeZone: plan.timezone }); } catch { return unavailable('Choose a valid time zone.'); }
  const filters = plan.filters || {};
  if (typeof filters !== 'object' || Array.isArray(filters) || Object.keys(filters).some(key => !['customerId','vehicleId'].includes(key)) || Object.values(filters).some(value => typeof value !== 'string' || !UUID.test(value))) return unavailable('That financial filter is not supported.');
  if (plan.currency && (!/^[A-Z]{3}$/.test(plan.currency) || !isSupportedFinancialCurrency(plan.currency))) return unavailable('Choose a supported currency.');
  if (!scope || !UUID.test(scope.companyId || '') || !Array.isArray(scope.locationIds) || !scope.locationIds.length || new Set(scope.locationIds).size !== scope.locationIds.length || scope.locationIds.some(id => !UUID.test(id))) throw new TypeError('Valid company and locations required');
  const client = dependencies.client;
  if (!client?.query) throw new TypeError('A read transaction client is required');
  const authorized = await (dependencies.authorizeScope || authorizeReportScope)(scope, context, { client });
  for (const location of authorized.locations) await (dependencies.authorizeModule || authorizeProductModule)(context, { companyId: authorized.companyId, locationId: location.id, moduleKey: 'workorders' }, 'read', { listRules: params => listProductModuleAccessRules(params, { query: client.query.bind(client) }) });
  const grain = calendarGrains.find(key=>plan.groupBy.includes(key));
  const grouped = new Map(), invoiceIds = new Set(), customerIds = new Set();
  const unlinkedInvoices = new Set();
  const invoices = new Map();
  const payments = plan.metric === 'payment_collected';
  let unconfirmed = 0;
  for (const location of authorized.locations) {
    const params = [authorized.companyId, location.id, plan.period.from, plan.period.to, plan.timezone, plan.currency || null, filters.customerId || null, filters.vehicleId || null];
    if (payments) {
      const unknown = (await client.query(unconfirmedQuery, params)).rows[0];
      unconfirmed += Number(unknown.count);
    }
    const records = (await client.query(plan.metric === 'payment_collected' ? paymentQuery : invoiceQuery, params)).rows;
    if (!useAskRowBudget(dependencies,records.length)) return unavailable('This report exceeds the 5,000-row result limit. Narrow the period or filters.');
    for (const record of records) {
      // Opening history is invoice-wide. Only confirmed ledgers contribute dated activity.
      if (payments && !record.confirmed) continue;
      if (record.id) invoiceIds.add(record.id);
      if (record.revision_id) invoices.set(record.revision_id,{
        label:record.document_number,
        target:{kind:'invoice',id:record.revision_id,companyId:authorized.companyId,locationId:location.id,documentId:record.id},
      });
      if (payments && record.event_id && record.revision_id) {
        const receipt = record.kind === 'receipt';
        const href = '/api/customer-documents/revisions/'+record.revision_id+'/payments/export'
          + (receipt ? '?receiptId='+record.event_id : '');
        const label = receipt ? 'Receipt · '+record.day+' · '+record.amount+' '+record.currency : 'Payment statement';
        invoices.set(href,{label:record.document_number+' · '+label,href});
      }
      if (record.id && !record.customer_id) unlinkedInvoices.add(record.id);
      if (record.customer_id) customerIds.add(record.customer_id);
      // Never combine currencies, and never infer a currency's precision.
      if (!isSupportedFinancialCurrency(record.currency)) return unavailable('An invoice uses a currency whose financial precision is not supported.');
      const parts = [location.id, record.currency, ...(plan.groupBy.includes('customer') ? [record.customer_id || `invoice:${record.id}`] : []), ...(plan.groupBy.includes('vehicle') ? [record.asset_id || null] : []), ...(grain ? [askCalendarBucket(record.day,grain)] : [])];
      const key = JSON.stringify(parts); const digits = currencyMinorDigits(record.currency);
      const group = grouped.get(key) || { id: key, yard: location.name, yardId:location.id, currency: record.currency, ...(plan.groupBy.includes('customer') ? { customer: record.customer, customerId: record.customer_id || null } : {}), ...(plan.groupBy.includes('vehicle') ? { vehicle: record.asset_id ? record.vehicle || record.asset_id : 'Unassigned', vehicleId: record.asset_id || null } : {}), ...(grain ? { [grain]:askCalendarBucket(record.day,grain), [`${grain}Id`]:askCalendarBucket(record.day,grain) } : {}), amount: 0n, unknown: 0, digits };
      if (plan.metric !== 'invoice_charges' && !record.confirmed) group.unknown += 1;
      else if (plan.metric === 'invoice_charges') group.amount += decimalMinorUnits(record.total_amount, digits);
      else if (plan.metric === 'payment_collected') group.amount += decimalMinorUnits(record.amount, digits);
      else { const balance = decimalMinorUnits(record.total_amount, digits) - decimalMinorUnits(record.received, digits); group.amount += balance > 0n ? balance : 0n; }
      grouped.set(key, group);
    }
  }
  if (unconfirmed && !grouped.size) {
    return unavailable('No confirmed payment activity was found for this period. Some invoice histories are unconfirmed, so the total is unknown.');
  }
  let rows = [...grouped.values()].map(({ amount, unknown, digits, ...row }) => ({ ...row, value: unknown ? null : formatMinorUnits(amount, digits), unknownCount: String(unknown) }));
  rows=aggregateAskRows(rows,plan.groupBy,plan.metric);
  const overview = [
    {label:'Invoices',name:String(invoiceIds.size)},
    {label:'Linked customers',name:String(customerIds.size)},
    ...(unlinkedInvoices.size ? [{label:'Invoices without a customer link',name:String(unlinkedInvoices.size)}] : []),
  ];
  const label = unconfirmed ? 'Known net payments' : CAPABILITIES[plan.metric];
  const dimensions = plan.groupBy.filter(key => key !== 'yard');
  const columns = [{ id: 'yard', label: 'Yard' }, ...dimensions.map(key => ({ id: key, label: key[0].toUpperCase() + key.slice(1) })), { id: 'value', label, format: 'money' }, { id: 'currency', label: 'Currency' }, ...(plan.metric === 'outstanding_balance' ? [{ id: 'unknownCount', label: 'Unconfirmed histories' }] : [])];
  const basis = plan.metric === 'payment_collected' ? 'Payment and adjustment dates are used. Receipts less refunds and reversals are grouped by their recorded dates.' : plan.metric === 'outstanding_balance' ? 'Current balance due for invoices whose latest issued revision falls within the selected period. All recorded payments are included; this is not a historical as-of balance.' : 'Latest issued revision date is used; invoice charges include the issued invoice total and are not internal repair costs.';
  const presentation=presentAskReport({metric:plan.metric,label,rows,groupBy:plan.groupBy,money:true,order:plan.order,period:plan.period});
  const notices = [];
  if (unconfirmed) {
    const subject = unconfirmed === 1 ? '1 invoice has' : `${unconfirmed} invoices have`;
    notices.push(`${subject} unconfirmed payment history in this scope. Only confirmed activity is shown. The full total is unknown.`);
    for (const metric of presentation.metrics) metric.valueStatus = 'partial';
  }
  return { title: label, recordLinks:[...invoices.values()], ...(unconfirmed ? {comparisonCoverage:'partial'} : {}), scope: { companyId: authorized.companyId, companyName: authorized.company.name, locations: authorized.locations, period: plan.period, timezone: plan.timezone, currency: plan.currency || undefined }, ...presentation, tables: [{ id: plan.metric, title: label, overview, columns, rows:orderAskRows(rows,plan.order) }], notices: [...notices, basis, ...(plan.groupBy.includes('vehicle') || filters.vehicleId ? ['Vehicle identity comes from the issued invoice revision. Invoices without a saved vehicle are grouped as unassigned.'] : []), 'Voided and superseded current revisions are excluded. Payment history is attached to the permanent invoice across revisions. Currencies are never converted.', ...(plan.metric === 'outstanding_balance' ? ['A group with unconfirmed opening payment history is unknown; it is not reported as zero.'] : [])], sources: [{ label: 'Issued customer invoices and recorded payment events', href: askSourceHref(plan.metric) }], definition: plan, asOf: new Date().toISOString() };
}
