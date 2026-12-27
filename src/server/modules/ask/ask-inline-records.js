import { pricedAmount, recordNotices, recordTotals } from './ask-record-totals.js';
import { currencyMinorDigits, isSupportedFinancialCurrency } from '../customer-documents/financial-money.js';

// Trim storage padding without rounding, converting through Number, or changing whole inputs.
function compactDecimal(value, digits = 0) {
  if (!/^-?\d+\.\d+$/.test(value)) return value;
  const [integer, fraction] = value.split('.');
  const kept = fraction.slice(0, Math.max(digits, fraction.replace(/0+$/, '').length));
  return kept ? integer + '.' + kept : integer;
}

function orderDates({from,to}) {
  // The stored dates are already in the shop calendar.
  const start = new Date(from+'T00:00:00Z'), end = new Date(to+'T00:00:00Z');
  if (!(start <= end)) return from+' – '+to;
  return new Intl.DateTimeFormat('en-US', {month:'short',day:'numeric',year:'numeric',timeZone:'UTC'})
    .formatRange(start,end).replace(/\s*–\s*/g,'–');
}

// This projection is shared by the server and browser; it does not fetch data.
export function recordAnswer(result, question = '') {
  const tables = (result?.report?.tables || []).filter(table => Array.isArray(table.rows));
  const primary = tables[0];
  const kind = result?.recordQuery?.kind;
  if (kind==='workorder' && result.recordAccess?.createdList && primary) {
    const review=result.recordAccess.createdList==='review';
    const fields=review ? ['serial','unit','review'] : ['serial','unit','status','created'];
    return {text:result.text,warnings:result.report.notices,fields,
      columns:fields.map(key=>primary.columns.find(c=>c.id===key)?.label || key),
      rows:primary.rows.map(row=>fields.map(key=>row[key] || '—')),targets:primary.rows.map(row=>row.href)};
  }
  const multi = kind === 'vehicle_history';
  const displayTables = multi ? tables : tables.slice(0, 1);
  const warnings = recordNotices(kind, result.report || {}).filter(item => typeof item === 'string' && !/^(?:Current status filter:|Date filter uses order creation date)/.test(item));
  const all = displayTables.flatMap(table => table.rows.map(row => ({table,row})));
  const string = value => value == null || typeof value === 'object' ? '' : String(value);
  const totals = recordTotals(kind, result.report || {});
  if (kind==='purchase' && all.length && !totals) warnings.push('This saved list has no order amounts. Ask again to see prices and totals.');
  const formatted = (row, col) => {
    if (kind==='purchase' && col.id==='total') return pricedAmount(row.total,row.currency);
    if (col.format==='money' && (!row.currency || row[col.id]==null)) return 'Unknown';
    let value = string(row[col.id]);
    if (value && col.format === 'money' && row.currency) {
      if (isSupportedFinancialCurrency(row.currency)) value = compactDecimal(value, currencyMinorDigits(row.currency));
      value = `${value} ${row.currency}`;
    }
    if (value && col.id === 'quantity' && row.unit) value = `${compactDecimal(value)} ${row.unit}`;
    return value;
  };
  const available = (primary?.columns || []).filter(col =>
    all.some(({row}) => string(row[col.id])) || col.format==='money');
  const fields = {
    purchase:['supplier','status','created','total'], invoice:['customer','total'], estimate:['customer','total'],
    supplier_invoice:['vendor','status','total'], payment:['customer','kind','amount'],
    fill:['vehicle','quantity'], stock_task:['kind','status','quantity'], receipt:['status','lines','posted'],
    inspection:['unit','status','result'], service_plan:['unit','status'], workorder:['unit','status','created'],
    vehicle:['customer','plate','type'], serialized_unit:['part','status'], supplier:['contact','status'],
  };
  const preferred = fields[kind] || ['status','kind'];
  const normal = {fill:'Confirmed',estimate:'Issued',invoice:'Issued'}[kind];
  const exceptions = normal && all.some(({row})=>row.status && row.status!==normal);
  const words = new Set(String(question).toLowerCase().split(/[^a-z0-9_]+/));
  const requested = available.filter(col=>words.has(col.id));
  const priority = preferred.map(id=>available.find(col=>col.id===id));
  const essentials = available.filter(col=>col.format==='money' || (exceptions && col.id==='status'));
  const wanted = [available[0], ...requested, ...priority, ...essentials, ...available].filter(Boolean);
  const capacity = Math.max(3, new Set([available[0], ...requested, ...priority, ...essentials].filter(Boolean)).size);
  let selected = [...new Set(wanted)].slice(0, capacity);
  if (kind==='purchase' && totals) selected = available;
  if (totals && selected.some(col=>col.id==='quantity')) selected = selected.filter(col=>col.id!=='unit');
  if (totals) selected = [...selected.filter(col=>col.format!=='money'),...selected.filter(col=>col.format==='money')];
  if (kind === 'workorder' && primary?.rows.length === 1) {
    const parts = /\b(?:parts?|installed|replaced|materials?|usage|serials?)\b/i.test(question);
    const notes = /\b(?:service|notes?|diagnos\w*|repair(?:s|ed)?|concern|performed|work done|fixed)\b/i.test(question);
    if (parts || notes) {
      const job = primary.rows[0];
      const rows = [];
      for (const table of tables.slice(1)) {
        if (notes && table.id === 'workorder_service') {
          for (const row of table.rows) rows.push([row.item,row.details]);
        }
        if (parts && table.id === 'workorder_parts') {
          for (const row of table.rows) rows.push([
            [row.part,row.description,row.serial].filter(Boolean).join(' · ') || 'Part',
            [formatted(row,{id:'quantity'}) || 'Unknown quantity',row.status,row.repair].filter(Boolean).join(' · ')
          ]);
        }
      }
      const text = [job.serial, job.status, rows.length ? null : 'No matching detail in the available sections.'].filter(Boolean).join(' · ');
      return {text,warnings,columns:['Item','Details'],rows,links:rows.map(()=>job.href)};
    }
  }
  if (multi) {
    const dated = all.some(({row})=>row.completed || row.dateEvidence);
    const columns = ['Source','Record','Status'];
    if (dated) columns.push('Date (UTC)');
    const rows = all.map(({table,row}) => {
      const cells = [table.title || 'Records', string(row.record), string(row.status)];
      if (dated) cells.push([row.completed || 'Unknown', row.dateEvidence].filter(Boolean).join(' · '));
      return cells;
    });
    const text = rows.length ? result.report.title || 'Service history by source' : 'No matching history in the available sources.';
    return {text,warnings,columns,rows,targets:all.map(({row})=>row.href || row.target || null)};
  }
  const rows = all.map(({row}) => selected.map(col => formatted(row,col)));
  const targets = all.map(({row}) => row.href || row.target || null);
  let text = result?.report?.title || result?.text || '';
  if (rows.length === 1) {
    const fields = selected.map((col,index)=>rows[0][index] ? `${col.label || col.id}: ${rows[0][index]}` : '').filter(Boolean);
    if (fields.length) text = fields.join(' · ');
  } else if (!rows.length) {
    text = result?.text || text;
  } else if (rows.length > 1 && !warnings.some(item=>/showing|first|recent|more|partial|unavailable/i.test(item))) {
    text = `${text} (${rows.length})`;
  }
  if (kind === 'purchase' && result.recordQuery.filters?.period && rows.length !== 1) {
    const dates = orderDates(result.recordQuery.filters.period);
    text = rows.length ? text.replace(/^Purchase orders/, 'Purchase orders created')+' · '+dates : 'No purchase orders created during '+dates+'.';
  }
  if (totals && rows.length > 1) {
    const title = result.report.title || text;
    const count = totals.partial ? '' : ' ('+totals.count+')';
    text = [totals.text, title + count].filter(Boolean).join(' · ');
    if (kind==='purchase') {
      if (totals.text && !totals.partial) {
        text = totals.text+' · '+totals.count+' orders';
      }
      if (result.recordQuery.filters?.period) text += ' · '+orderDates(result.recordQuery.filters.period);
    }
    warnings.push(...totals.notes);
  }
  if (rows.length > 1 && !totals && ['workorder','inspection','service_plan','stock_task','receipt','serialized_unit','supplier'].includes(kind)) {
    const counts = new Map();
    for (const {row} of all) if (row.status) counts.set(row.status,(counts.get(row.status)||0)+1);
    if (counts.size && counts.size<=4 && !warnings.some(note=>/^Showing the first/.test(note))) {
      text += ' · '+[...counts].map(([state,n])=>n+' '+state.toLowerCase()).join(', ');
    }
  }
  return {text,warnings,fields:selected.map(col=>col.id),columns:selected.map(col=>col.label || col.id),rows,targets};
}
