import { INVOICES } from './ask-financial.service.js';
import { askSourceHref } from './ask-presentation.service.js';
import { customerInvoicePaymentSummary, decimalMinorUnits } from '../customer-payments/customer-payment-summary.js';
import { currencyMinorDigits, formatMinorUnits } from '../customer-documents/financial-money.js';

// Start with the union of local stock and enabled stocking policies. A newly
// configured part can need replenishment before its first receipt.
const stockQuery = `with balances as (
  select p.id, p.part_number as part, p.description, p.uom_code as unit,
         coalesce(i.quantity_on_hand,0) as on_hand, coalesce(i.quantity_reserved,0) as reserved,
         greatest(coalesce(i.quantity_on_hand,0)-coalesce(i.quantity_reserved,0),0) as available,
         coalesce($3::numeric,rule.minimum_available) as minimum, rule.target_quantity as target
  from parts_catalog p
  left join inventory_items i on i.company_id=p.company_id and i.location_id=$2
    and i.catalog_part_id=p.id and i.uom_code=p.uom_code and i.source_provider='local'
  left join inventory_stocking_policies rule on rule.company_id=p.company_id and rule.location_id=$2
    and rule.catalog_part_id=p.id and rule.alert_enabled
  where p.company_id=$1 and (i.id is not null or rule.catalog_part_id is not null)
)
select id, part, description, unit, on_hand::text as "onHand", reserved::text, available::text as value,
  minimum::text, target::text, greatest(minimum-available,0)::text as gap, available<=minimum as low
from balances order by low desc nulls last, part, id limit 5001`;

// Use the same current revision, void exclusions and document-level ledger as
// the balance report. Bind the optional issue-date window as null for snapshots.
const overdueQuery = `${INVOICES}
  select i.id, i.company_id, i.location_id, i.revision_id, d.document_number as invoice, i.customer, i.currency, i.total_amount::text,
         i.confirmed, i.received, to_char(i.issued_at at time zone $5,'YYYY-MM-DD') as issued,
         r.snapshot->>'terms' as terms
  from invoices i
  join customer_documents d on d.id=i.id and d.company_id=i.company_id
  join customer_document_revisions r on r.id=i.revision_id and r.company_id=i.company_id
  where $3::date is null and $4::date is null
  order by i.issued_at, i.id limit 5001`;

const metric = (id, label, value) => ({id, label, value:String(value)});
const columns = entries => entries.map(([id,label,format]) => ({id,label,...(format ? {format} : {})}));
const unavailable = text => ({type:'unavailable', text, sources:[]});

function stock(plan, records) {
  const missing = records.filter(row => row.minimum == null).length;
  const rows = records.filter(row => row.low).map(row=>({...row,
    href:'/?'+new URLSearchParams({view:'inventory',adminView:'inventory',inventorySection:'stock',companyId:plan.companyId,taskLocation:plan.locationIds[0],partId:row.id}),
  }));
  const basis = plan.threshold == null ? 'Enabled shop minimums' : 'At or below ' + plan.threshold + ' per part';
  const metrics = [
    metric('low_stock','Low stock',rows.length),
    metric('checked','Parts checked',records.length-missing),
    metric('rule','Available stock rule',basis),
  ];
  const notices = [];
  if (missing) {
    metrics.push({...metric('missingRules','No enabled minimum',missing),unknownCount:String(missing)});
    notices.push('Parts missing an enabled shop minimum are excluded. Choose a threshold to check all local stock.');
  }
  notices.push('Available stock is on hand less reservations, floored at zero. Gap is the amount below the minimum. A part at its minimum also qualifies.');
  return {
    title:'Low stock', rows, metrics, notices,
    columns:columns([['part','Part'],['value','Available'],['unit','Unit'],['minimum','Minimum'],['gap','Gap'],['target','Target'],['onHand','On hand'],['reserved','Reserved'],['description','Description']]),
    sources:[{label:'Local inventory and stocking policies',href:askSourceHref('stock_available',plan)}],
  };
}

const dayNumber = day => Date.parse(day+'T00:00:00Z') / 86400000;
const isoDay = day => new Date(day * 86400000).toISOString().slice(0,10);

// Terms are free text. Only recognize a complete unambiguous payment term.
function dueDate(issued, terms, fallback) {
  const text = (terms || '').trim().replace(/\.$/,'');
  const explicit = /^due(?: on)?\s+(\d{4}-\d{2}-\d{2})$/i.exec(text)?.[1];
  if (explicit && Number.isFinite(dayNumber(explicit)) && isoDay(dayNumber(explicit)) === explicit) {
    return {due:explicit, basis:'Recorded date'};
  }
  const net = /^net\s*(\d{1,4})(?:\s+days?)?$/i.exec(text)?.[1];
  const days = /^due (?:on|upon) receipt$/i.test(text) ? 0 : net == null ? undefined : Number(net);
  if (days == null && fallback == null) return {};
  return {due:isoDay(dayNumber(issued)+(days ?? fallback)), basis:days == null ? 'Assumed net '+fallback : 'Net '+days};
}

function overdue(plan, records, today) {
  const rows = [], totals = new Map();
  let missing = 0, unconfirmed = 0;
  for (const record of records) {
    const {id,invoice,customer,issued,currency} = record;
    const summary = customerInvoicePaymentSummary(record);
    if (!summary) return unavailable('An invoice currency is unsupported. Overdue balances cannot be combined safely.');
    const {due,basis} = dueDate(issued,record.terms,plan.netDays);
    if (!summary.historyConfirmed) unconfirmed++;
    else if (summary.status === 'paid' || summary.status === 'credit_owed') continue;
    if (!due) missing++;
    if (!summary.historyConfirmed || !due || due >= today) continue;
    const value = summary.balanceDue;
    totals.set(currency, (totals.get(currency) || 0n) + decimalMinorUnits(value,currencyMinorDigits(currency)));
    const target=record.revision_id ? {kind:'invoice',id:record.revision_id,companyId:record.company_id,locationId:record.location_id,documentId:id} : undefined;
    rows.push({id,invoice,customer,issued,due,basis,...(target ? {target} : {}),daysLate:String(dayNumber(today)-dayNumber(due)),value,currency});
  }
  rows.sort((a,b)=>a.due.localeCompare(b.due) || a.invoice.localeCompare(b.invoice));
  const metrics = [
    metric('overdue_invoices','Confirmed overdue',rows.length),
    ...Array.from(totals, ([currency,total])=>({
      ...metric('overdue_invoices:'+currency,'Overdue balance',formatMinorUnits(total,currencyMinorDigits(currency))),currency,
    })),
    metric('terms','Payment terms',plan.netDays == null ? 'Recorded only' : 'Fallback net '+plan.netDays),
  ];
  const notices = [];
  if (missing) metrics.push({...metric('missingTerms','No known due date',missing),unknownCount:String(missing)});
  if (unconfirmed) metrics.push({...metric('unconfirmed','Unconfirmed payment history',unconfirmed),unknownCount:String(unconfirmed)});
  if (missing || unconfirmed) notices.push('Unknown due dates and unconfirmed payment histories are excluded from overdue totals. These counts can overlap.');
  notices.push('Only confirmed unpaid balances due before '+today+' qualify. Net days run from the current invoice issue date. Recorded dates and recognized terms take precedence over any fallback.');
  return {
    title:'Overdue invoices',rows,metrics,notices,
    columns:columns([['invoice','Invoice'],['customer','Customer'],['due','Due date'],['daysLate','Days late'],['value','Balance','money'],['currency','Currency'],['issued','Issued'],['basis','Terms']]),
    sources:[{label:'Issued customer invoices and payment histories',href:askSourceHref('outstanding_balance')}],
  };
}

export async function executeAttentionReport(plan,authorized,client,now=new Date()) {
  if (authorized.locations.length !== 1) return unavailable('Choose one shop for this report.');
  const ids = [authorized.companyId,authorized.locations[0].id];
  const inventory = plan.metric === 'low_stock';
  if (!inventory && plan.metric !== 'overdue_invoices') throw new TypeError('Unsupported attention report');
  const today = new Intl.DateTimeFormat('en-CA',{timeZone:plan.timezone,year:'numeric',month:'2-digit',day:'2-digit'}).format(now);
  const {rows} = inventory
    ? await client.query(stockQuery,[...ids,plan.threshold ?? null])
    : await client.query(overdueQuery,[...ids,null,null,plan.timezone,null,null,null]);
  if (rows.length>5000) return unavailable('This shop exceeds the 5,000-record report limit. No partial totals were calculated.');
  const result = inventory ? stock({...plan,companyId:authorized.companyId,locationIds:[ids[1]]},rows) : overdue(plan,rows,today);
  if (result.type === 'unavailable') return result;
  return {
    title:result.title, scope:{companyId:authorized.companyId,companyName:authorized.company.name,locations:authorized.locations,timezone:plan.timezone},
    ...(!inventory ? {recordLinks:result.rows.filter(row=>row.target).map(row=>({label:row.invoice,target:row.target}))} : {}),
    metrics:result.metrics, charts:[], notices:result.notices, sources:result.sources,
    tables:[{id:plan.metric,title:result.title,columns:result.columns,rows:result.rows}],
    definition:plan,asOf:now.toISOString(),
  };
}
