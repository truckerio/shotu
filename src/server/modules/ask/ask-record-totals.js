import { currencyMinorDigits, formatMinorUnits, isSupportedFinancialCurrency, normalizeFinancialDecimal, power10 } from '../customer-documents/financial-money.js';

export const paymentNotice = 'Refunds and reversals reduce collections. Listed entries may include voided invoices or unconfirmed payment histories.';

export function recordNotices(kind, report) {
  return (report.notices || []).map(note =>
    kind==='payment' && String(note).startsWith('Receipt, refund and reversal entries are shown separately')
      ? paymentNotice : note);
}

const decimal = /^-?\d+(?:\.\d+)?$/;
const validAmount = value => value != null && decimal.test(String(value));
const digits = value => value.split('.')[1]?.length || 0;

// Preserve fractional unit prices and never sum through floating point.
function sum(values, minimum) {
  const scale = Math.max(minimum, ...values.map(digits));
  const total = values.reduce((amount, value) =>
    amount + BigInt(value.replace('.', '')) * power10(scale - digits(value)), 0n);
  return formatMinorUnits(total, scale);
}

export function pricedAmount(value, currency) {
  if (!validAmount(value) || !currency) return 'Unknown';
  const minimum = isSupportedFinancialCurrency(currency) ? currencyMinorDigits(currency) : 0;
  const amount = sum([normalizeFinancialDecimal(value)], minimum);
  return amount.replace(/^-?\d+/, whole => whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')) + ' ' + currency;
}

const measures = {
  purchase: {label:'Order total', include:row=>['Ordered','Partially received','Received','Closed with discrepancy'].includes(row.status)},
  invoice: {label:'Issued invoice total', include:row=>row.status==='Issued'},
  estimate: {label:'Estimate total', include:row=>row.status==='Issued'},
  supplier_invoice: {label:'Reviewed bill amounts', include:row=>row.status==='Reviewed'},
  payment: {label:'Net of listed entries', include:row=>['Receipt','Refund','Reversal'].includes(row.kind)},
  fill: {label:'Confirmed fills', include:row=>row.status==='Confirmed'},
};

function listedTotals(kind, rows, include) {
  const groups = new Map();
  for (const row of rows) {
    const currency = kind==='fill' ? row.unit : row.currency;
    const group = groups.get(currency) || {currency,values:[],unknownCount:0,excludedCount:0};
    groups.set(currency, group);
    if (!include(row)) { group.excludedCount++; continue; }
    const value = kind==='payment' ? row.amount : kind==='fill' ? row.quantity : row.total;
    if (!currency || !validAmount(value) || (kind==='payment' && String(value).startsWith('-'))) { group.unknownCount++; continue; }
    const subtract = kind==='payment' && row.kind!=='Receipt';
    group.values.push((subtract ? '-' : '') + normalizeFinancialDecimal(value));
  }
  return [...groups.values()].map(({values,...group}) => ({...group,total:values.length ? sum(values,0) : null}));
}

// Only the purchase query supplies totals over all matches beyond the saved page.
export function recordTotals(kind, report) {
  const measure = measures[kind], table = report.tables?.[0];
  if (!measure || !table?.rows?.length) return null;
  const field = kind==='payment' ? 'amount' : kind==='fill' ? 'quantity' : 'total';
  if (!table.columns?.some(col=>col.id===field)) return null;
  const summary = kind==='purchase' && report.purchaseSummary;
  const partial = !summary && report.notices?.some(text=>/^Showing the first /i.test(text));
  const groups = summary?.byCurrency || listedTotals(kind, table.rows, measure.include);
  const amounts = [];
  let missing = 0, excluded = 0;
  for (const group of groups) {
    excluded += group.excludedCount;
    missing += group.unknownCount;
    if (group.total == null) continue;
    amounts.push(kind==='fill' ? normalizeFinancialDecimal(group.total)+' '+group.currency : pricedAmount(group.total,group.currency));
  }
  const notes = [];
  if (missing) notes.push(`${missing} ${missing===1?'record is':'records are'} missing ${kind==='fill'?'a quantity or unit':'an amount or currency'}.`);
  if (excluded) notes.push(`${excluded} ${excluded===1?'record':'records'} excluded from the total (${{
    purchase:'draft, awaiting approval or cancelled',estimate:'not issued',invoice:'not issued or unverified',
    supplier_invoice:'not reviewed',fill:'not confirmed',payment:'unknown entry type',
  }[kind]}).`);
  const label = measure.label + (partial && kind!=='payment' ? ' for rows shown' : '');
  let text = amounts.length
    ? `${label} · ${missing ? 'Known subtotal ' : ''}${amounts.join(' · ')}`
    : missing ? `${label} unknown` : '';
  if (kind==='purchase' && amounts.length && !partial && !missing) text = amounts.join(' · ')+' ordered';
  return {text, notes, count:summary?.count || table.rows.length, partial};
}
