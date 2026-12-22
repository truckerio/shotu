import { currencyMinorDigits, isSupportedFinancialCurrency } from '../customer-documents/financial-money.js';

// Trim storage padding without rounding, converting through Number, or changing whole inputs.
function compactDecimal(value, digits = 0) {
  if (!/^-?\d+\.\d+$/.test(value)) return value;
  const [integer, fraction] = value.split('.');
  const kept = fraction.slice(0, Math.max(digits, fraction.replace(/0+$/, '').length));
  return kept ? integer + '.' + kept : integer;
}

// This projection is shared by the server and browser; it does not fetch data.
export function recordAnswer(result, question = '') {
  const tables = (result?.report?.tables || []).filter(table => Array.isArray(table.rows));
  const primary = tables[0];
  const kind = result?.recordQuery?.kind;
  const multi = kind === 'vehicle_history';
  const displayTables = multi ? tables : tables.slice(0, 1);
  const warnings = (result?.report?.notices || []).filter(item => typeof item === 'string' && !/^(?:Current status filter:|Date filter uses order creation date)/.test(item));
  const all = displayTables.flatMap(table => table.rows.map(row => ({table,row})));
  const string = value => value == null || typeof value === 'object' ? '' : String(value);
  const formatted = (row, col) => {
    let value = string(row[col.id]);
    if (value && col.format === 'money' && row.currency) {
      if (isSupportedFinancialCurrency(row.currency)) value = compactDecimal(value, currencyMinorDigits(row.currency));
      value = `${value} ${row.currency}`;
    }
    if (value && col.id === 'quantity' && row.unit) value = `${compactDecimal(value)} ${row.unit}`;
    return value;
  };
  let selected = (primary?.columns || []).filter(col => all.some(({row}) => string(row[col.id])));
  if (selected.length > 3) {
    const first = selected[0];
    const defaults = {
      purchase: ['supplier','created'], invoice: ['customer','total'], estimate: ['customer','total'],
      payment: ['kind','amount'], fill: ['vehicle','quantity'], stock_task: ['status','quantity'],
      inspection: ['unit','status'], service_plan: ['unit','status'],
    };
    const normal = {fill:'Confirmed',estimate:'Issued'}[kind];
    const exceptions = normal && all.some(({row}) => row.status && row.status !== normal);
    const preferred = exceptions ? ['status',kind === 'fill' ? 'quantity' : 'total'] : defaults[kind] || ['status','kind'];
    const requested = selected.filter(col => String(question || '').toLowerCase().split(/\s+/).includes(col.id));
    const priority = preferred.map(id=>selected.find(col => col.id === id));
    selected = [...new Set([first, ...requested, ...priority, ...selected].filter(Boolean))].slice(0,3);
  }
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
    return {text,warnings,columns,rows,targets:all.map(({row})=>row.target || row.href || null)};
  }
  const rows = all.map(({row}) => selected.map(col => formatted(row,col)));
  const targets = all.map(({row}) => row.target || row.href || null);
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
    const {from,to} = result.recordQuery.filters.period;
    const dates = from === to ? from : from+' – '+to;
    text = rows.length ? text.replace(/^Purchase orders/, 'Purchase orders created')+' · '+dates : 'No purchase orders created during '+dates+'.';
  }
  return {text,warnings,columns:selected.map(col=>col.label || col.id),rows,targets};
}
