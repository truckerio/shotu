// Inline answers consume completed, authorized report facts. The report remains
// the source of totals, costs, comparison periods and underlying detail.
const dimensions = ['yard', 'day', 'week', 'month', 'customer', 'vehicle', 'status',
  'supplier', 'part', 'partFamily', 'invoice', 'assetType'];
const calendarDimensions = ['day', 'week', 'month'];
const unknown = value => value == null || value === '';
const decimal = value => /^(-?\d+)(?:\.(\d+))?$/.exec(String(value ?? ''));
import { currencyMinorDigits, isSupportedFinancialCurrency, formatMinorUnits, parseFinancialDecimal, roundHalfUp } from '../customer-documents/financial-money.js';

const naturalPhrases = {
  received_value: 'Purchases received against orders totaled',
  received_quantity: 'Posted purchase-order receipts included',
  direct_received_value: 'Non-PO stock receipts had a recorded value of',
  direct_received_quantity: 'Accepted non-PO stock receipts included',
  consumed_quantity: 'You used',
  consumed_known_cost: 'Recorded usage and standalone fills had a known cost of',
  consumed_jobs: 'Workorders with recorded part usage numbered',
  fill_events: 'Recorded',
  fill_quantity: 'Recorded fills totaled',
  actual_labor_minutes: 'Recorded labor time totaled',
  invoice_charges: 'Issued invoice charges totaled',
  payment_collected: 'Confirmed net payments totaled',
  outstanding_balance: 'The current balance due is',
  workorder_count: 'Created',
  inspection_count: 'Requested',
  inspection_due_count: 'Currently due',
  service_plan_count: 'Created',
  stock_on_hand: 'Current usable stock is',
  stock_available: 'Current available stock is',
  workorder_turnaround_hours: 'Average time from workorder creation to closure was',
  odoo_service_order_count: 'The Odoo archive contains',
  odoo_listed_part_quantity: 'Odoo service orders listed',
  repair_known_parts_cost: 'Known actual repair parts cost was',
  repair_known_labor_cost: 'Known internal labor cost was',
  repair_known_vendor_cost: 'Known outside repair cost was',
  repair_total_cost: 'The complete actual repair cost is',
  repair_cost_coverage: 'The complete actual repair cost is',
};

function displayValue(value, { currency, unit, money = false } = {}) {
  const match = decimal(value);
  const monetary = money || Boolean(currency);
  const denomination = currency || unit;
  if (unknown(value)) return denomination ? `Unknown (${denomination})` : 'Unknown';
  if (!match) return String(value);
  const leading = match[1].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const rawFraction = (match[2] || '').replace(/0+$/, '');
  const digits = monetary && isSupportedFinancialCurrency(denomination)
    ? currencyMinorDigits(denomination) : 0;
  const fraction = rawFraction.padEnd(digits, '0');
  const amount = fraction ? `${leading}.${fraction}` : leading;
  if (!denomination) return amount;
  if (monetary) return `${denomination} ${amount}`;
  if (denomination === '%') return `${amount}%`;
  return `${amount} ${amount === '1' && ['workorders', 'jobs', 'inspections', 'plans', 'fills', 'orders', 'hours'].includes(denomination)
    ? denomination.slice(0, -1) : denomination}`;
}

function metricFact(metric) {
  return displayValue(metric.value, metric);
}

// Only add disjoint, already-priced financial groups. A missing amount
// remains missing, even when other groups have a usable subtotal.
function knownSubtotal(rows, field, currency) {
  if (!isSupportedFinancialCurrency(currency)) return null;
  const digits = currencyMinorDigits(currency);
  let subtotal = null;
  for (const row of rows) {
    if (row.currency !== currency || unknown(row[field])) continue;
    const match = decimal(row[field]);
    if (!match || match[1].length > 30 || (match[2]?.length || 0) > digits) return null;
    const amount = parseFinancialDecimal(row[field], {signed:true, maximumIntegerDigits:30});
    subtotal = (subtotal ?? 0n) + roundHalfUp(amount, digits);
  }
  return subtotal === null ? null : displayValue(formatMinorUnits(subtotal, digits), {currency});
}

function operationalContext(key, table) {
  const facts = {
    inspection_count: 'Currently due', inspection_due_count: 'Oldest due date',
    service_plan_count: 'Open plans', workorder_count: 'Currently closed',
    invoice_charges: 'Invoices', payment_collected: 'Invoices', fill_quantity: 'Recorded fills',
    actual_labor_minutes: 'Workorders with labor',
  };
  const label = facts[key];
  if (!label || (key === 'workorder_count' && table.columns?.some(c => c.id === 'status'))) return '';
  const value = table.overview?.find(item => item.label === label)?.name;
  if (unknown(value)) return '';
  if (key === 'inspection_due_count') return `Oldest due date · ${value}.`;
  const description = String(value) === '1' ? label.replace(/s( |$)/, '$1') : label;
  return `${value} ${description.toLowerCase()}.`;
}

function metricStatements(metrics, definition, table) {
  if (definition?.metric === 'low_stock') {
    const value = id => metrics.find(metric => metric.id === id)?.value;
    const missing = value('missingRules');
    const rows = table?.rows || [];
    if (value('rule') === 'Enabled shop minimums' && rows.length === Number(value('low_stock')) &&
        rows.every(row => decimal(row.gap) && Number(row.gap) >= 0)) {
      const short = rows.filter(row => Number(row.gap) > 0).length;
      return [`${value('checked')} parts checked · ${short} below and ${rows.length-short} at their minimum.${Number(missing) ? ' '+missing+' excluded without a minimum.' : ''}`];
    }
    return [`Found ${value('low_stock')} low-stock parts among ${value('checked')} checked${value('rule') ? ` using ${String(value('rule')).toLowerCase()}` : ''}.${missing ? ` ${missing} parts have no enabled minimum.` : ''}`];
  }
  if (definition?.metric === 'overdue_invoices') {
    const count = metrics.find(metric => metric.id === 'overdue_invoices');
    const balances = metrics.filter(metric => metric.id?.startsWith('overdue_invoices:'));
    const missing = metrics.filter(metric => ['missingTerms', 'unconfirmed'].includes(metric.id));
    return [
      `${count?.value ?? 'Unknown'} confirmed overdue invoices${balances.length ? ` totaling ${balances.map(metricFact).join(' and ')}` : ''}.`,
      ...missing.map(metric => `${metric.value} with ${metric.label.toLowerCase()}.`),
    ];
  }
  if (/^received_(?:(?:min|max)_)?unit_cost$/.test(definition?.metric) && metrics.length > 3 && table?.rows?.length) {
    return [`${table.title} · ${table.rows.length} results`];
  }
  const grouped = new Map();
  for (const metric of metrics) {
    const label = metric.label || 'Recorded value';
    const key = metric.id?.split(':')[0] || definition?.metric;
    const partialReceipt = ['received_value','direct_received_value'].includes(key)
      && (Number(metric.unknownCount) > 0 || metric.valueStatus === 'partial');
    const phrase = partialReceipt
      ? (key === 'received_value' ? 'Known subtotal for purchase-order receipts' : 'Known subtotal for non-PO receipts')
      : naturalPhrases[key] || label;
    const group = partialReceipt ? phrase : label;
    const entry = grouped.get(group) || { phrase, values: [] };
    entry.values.push(metricFact(metric));
    grouped.set(group, entry);
  }
  return [...grouped].map(([label, { phrase, values }]) => {
    const facts = values.join(' and ');
    if (['Created','Recorded','Requested'].includes(phrase)) return `${facts} ${phrase.toLowerCase()}.`;
    if (phrase === 'Currently due') return `${facts} currently due.`;
    return `${phrase}${phrase === label ? ' is' : ''} ${facts}.`;
  });
}

function tableFields(table) {
  const { rows = [] } = table;
  const metric = table.id?.replace(/^(current|baseline):/, '') || '';
  const fields = (table.columns || []).filter(column => {
    if (column.id === 'unit' || column.id === 'currency') return false;
    if (column.id === 'yard' && rows.every(row => unknown(row.yard) || row.yard === 'All selected yards')) return false;
    if (column.id === 'unknownCount' && rows.every(row => !Number(row.unknownCount))) return false;
    if (metric === 'low_stock') return ['part', 'yard', 'value', 'minimum', 'gap'].includes(column.id);
    if (metric === 'overdue_invoices') return ['invoice', 'customer', 'due', 'daysLate', 'value'].includes(column.id);
    if (metric.startsWith('repair_')) {
      const extras = metric === 'repair_cost_coverage'
        ? ['knownSubtotal', 'jobs', 'completeJobs']
        : [];
      return ['value', ...dimensions, ...extras].includes(column.id);
    }
    return true;
  });
  if (metric === 'received_unit_cost' && rows.some(row => row.uom && !unknown(row.priceQuantity))
      && !fields.some(field=>field.id === 'priceQuantity')) {
    fields.push({id:'priceQuantity',label:'Priced quantity'});
  }
  return fields;
}

function tableCell(row, column) {
  const value = row[column.id];
  if (column.id === 'priceQuantity') return unknown(row.value) || !row.uom || unknown(value)
    ? 'Unknown' : displayValue(value,{unit:row.uom});
  if (column.id === 'value' || column.format === 'money') {
    return displayValue(value, { currency: row.currency, unit: row.unit, money: column.format === 'money' });
  }
  if (['minimum', 'gap'].includes(column.id)) return displayValue(value, { unit: row.unit });
  if (unknown(value)) return 'Unknown';
  return column.id === 'status' ? String(value).replaceAll('_', ' ') : String(value);
}

function rowLink(row) {
  if (row.recordHref) return row.recordHref;
  if (row.target?.kind) return row.target;
  // A general queue cannot identify the record that contributed to a group.
  if (['/?adminView=operations','/?adminView=operations&inspectionView=list'].includes(row.href)) return undefined;
  return row.href;
}

function compactTable(tables) {
  const populated = tables.filter(table => table.rows?.length && table.columns?.length);
  if (!populated.length) return { columns: [], rows: [] };
  const multiple = populated.length > 1;
  const fieldsByTable = populated.map(tableFields);
  const first = fieldsByTable[0];
  // A shared column key can represent a different measure. Label each row
  // with its measure or comparison period before combining compatible tables.
  const compatible = fieldsByTable.every(fields => fields.length === first.length &&
    fields.every((field, index) => field.id === first[index].id));
  if (!compatible) {
    const parts = populated.map(table => compactTable([table]));
    return {
      columns: ['Measure', 'Details'],
      rows: parts.flatMap((part,i) => part.rows.map(row =>
        [populated[i].title, row.map((cell,j) => part.columns[j]+' '+cell).join(' · ')])),
      links: parts.flatMap(part => part.links),
    };
  }
  const headings = first.map(column => {
    if (column.id === 'value' && !multiple) {
      if (/unit_cost$/.test(populated[0].id)) return 'Unit price';
      const heading = { workorder_turnaround_hours: 'Average turnaround', inspection_due_count: 'Due',
        actual_labor_minutes: 'Labor time', consumed_jobs: 'Workorders' }[populated[0].id];
      if (heading) return heading;
    }
    if (column.id === 'value' && (multiple || (column.label?.length || 0) > 24)) {
      return column.format === 'money' ? 'Amount' : multiple ? 'Value' : 'Quantity';
    }
    return column.label || column.id;
  });
  const columns = multiple ? ['Report', ...headings] : headings;
  const rows = populated.flatMap((table, index) => table.rows.map(row => {
    const values = fieldsByTable[index].map(column => tableCell(row, column));
    return multiple ? [table.title || 'Report', ...values] : values;
  }));
  return { columns, rows, links: populated.flatMap(table => table.rows.map(rowLink)) };
}

function rowName(row, axes) {
  return axes.map(axis => {
    const label = row[axis];
    if (axis === 'status' && label) return String(label).replaceAll('_', ' ');
    return label || 'Unassigned';
  }).join(' · ');
}

function rankRows(table, question, definition) {
  const rows = table.rows || [];
  const axes = dimensions.filter(axis => rows.some(row => !unknown(row[axis]) && row[axis] !== 'All selected yards'));
  if (!axes.length || !rows.length) return [];
  const priceByPart = /unit_cost$/.test(table.id || definition?.metric);
  if (priceByPart && !axes.includes('part') && rows.some(row=>row.pricePart)) axes.unshift('pricePart');
  const comparable = new Map();
  for (const row of rows) {
    const unit = row.currency || row.unit || '';
    if (unit === 'Unknown') continue;
    if (priceByPart && !row.pricePartId && !row.partId) continue;
    const key = priceByPart ? JSON.stringify([unit,row.pricePartId || row.partId]) : unit;
    const members = comparable.get(key) || [];
    members.push(row);
    comparable.set(key, members);
  }
  const asksForRank = /\b(which|rank|top|who|what (?:part|vehicle|customer|supplier|yard|day|week|month))\b/i.test(question);
  const useSort = !priceByPart && (!question.trim() || /\b(rank|top|bottom|highest|lowest|most|least|largest|smallest|longest|shortest|fewest|cheapest|greatest)\b/i.test(question));
  const ascending = (useSort && definition?.order === 'value_asc') ||
    (asksForRank && /\b(lowest|least|smallest|minimum|cheapest|fewest|shortest)\b/i.test(question));
  const descending = (useSort && definition?.order === 'value_desc') ||
    (asksForRank && /\b(highest|most|largest|maximum|biggest|top|longest|greatest)\b/i.test(question));
  if (rows.length > 1 && !ascending && !descending) return [];
  return [...comparable.values()].flatMap(group => {
    if (!ascending && !descending && group.length > 1) return [];
    const known = group.filter(row => decimal(row.value));
    if (!known.length) return [];
    // Compare arbitrary precision report decimals without losing ordering.
    const scale = Math.max(...known.map(row => decimal(row.value)[2]?.length || 0));
    const amount = row => {
      const [, integer, fraction = ''] = decimal(row.value);
      return BigInt(integer + fraction.padEnd(scale, '0'));
    };
    const ranked = [...known].sort((a, b) => {
      const left = amount(a), right = amount(b);
      return left === right ? 0 : (left < right ? -1 : 1) * (ascending ? 1 : -1);
    });
    const top = ranked[0];
    const tied = ranked.filter(row => amount(row) === amount(top));
    const names = tied.slice(0, 3).map(row => rowName(row, axes));
    if (tied.length > 3) names.push(`${tied.length - 3} more tied groups`);
    const value = tableCell(top, { id: 'value', format: table.columns?.find(c => c.id === 'value')?.format });
    const incomplete = known.length < group.length || group.some(row => Number(row.unknownCount) > 0);
    if (group.length === 1 && !ascending && !descending) return [`${names[0]} recorded ${value}.`];
    const qualification = incomplete ? ' known' : '';
    return [`${ascending ? 'Lowest' : 'Highest'}${qualification} recorded value was ${value} for ${names.join(' and ')}.`];
  });
}

function timeline(report, question) {
  const charts = (report.charts || []).filter(chart => chart.points?.length >= 3 &&
    chart.unit !== 'Unknown' &&
    chart.points.every(point => point.grain === chart.points[0].grain) &&
    chart.points.every(point => calendarDimensions.includes(point.grain) && decimal(point.value) &&
      !Number(point.unknownCount || 0) && point.valueStatus !== 'partial'));
  if (charts.length !== 1 || report.scope?.comparisonPeriod) return {};
  const chart = charts[0];
  const points = [...chart.points].sort((a, b) => a.label.localeCompare(b.label));
  if (new Set(points.map(point => point.label)).size !== points.length) return {};
  const trend = points.map(point => Number(point.value));
  if (!trend.every(Number.isFinite)) return {};
  const requested = /\b(trend|over time|daily|weekly|monthly|by day|by week|by month)\b/i.test(question) ||
    report.definition?.groupBy?.some(axis => calendarDimensions.includes(axis));
  if (!requested) return {};
  const first = points[0], last = points.at(-1);
  const direction = trend.at(-1) > trend[0] ? 'increased' : trend.at(-1) < trend[0] ? 'decreased' : 'was unchanged';
  return { trend, text: `The recorded value ${direction} from ${displayValue(first.value, chart)} on ${first.label} to ${displayValue(last.value, chart)} on ${last.label}.` };
}

function reportWarnings(report, includeCounts = true) {
  const warnings = new Set();
  for (const metric of report.metrics || []) {
    const count = Number(metric.unknownCount || 0);
    if (includeCounts && count > 0 && !['missingRules', 'missingTerms', 'unconfirmed'].includes(metric.id)) {
      if (report.definition?.metric === 'outstanding_balance' && metric.currency && !report.scope?.comparisonPeriod) {
        warnings.add(`${count} ${count === 1 ? 'invoice has' : 'invoices have'} unconfirmed payment history (${metric.currency}).`);
        continue;
      }
      warnings.add(`${metric.unknownCount} incomplete records for ${metric.label?.toLowerCase() || 'this measure'}.`);
    }
  }
  for (const text of report.notices || []) {
    if (/^(?:Unknown costs remain|Known amounts exclude|Voided and superseded|Purchase values round)/i.test(text)) continue;
    if (report.metrics?.some(metric => Number(metric.unknownCount) > 0) && /^\d+ rows have unknown/i.test(text)) continue;
    if (/^Parts missing an enabled shop minimum are excluded/.test(text) && report.definition?.metric === 'low_stock' &&
        report.metrics?.some(metric=>metric.id==='missingRules' && Number(metric.value)>0)) {
      warnings.add('Choose a threshold to check all local stock.');
      continue;
    }
    if (/^Recorded PO receipt unit prices/i.test(text)) warnings.add('Receipt prices exclude delivery, tax and transfers. Landed cost is not included.');
    if (/^Selected yards apply to native records/i.test(text)) warnings.add(text);
    if (/stale|last sync failed|import is incomplete/i.test(text)) warnings.add(text);
    if (/no recorded fills/i.test(text) && report.tables?.some(table => table.rows?.length)) continue;
    if (/\b(?:unconfirmed payment histor|no successful|historical shop attribution is unavailable|need review|no recorded fills|no enabled minimum|missing an enabled|unknown due dates|percentage change is unavailable|full total is unknown)\b/i.test(text)
      || /\d+ (?:rows|records|invoices) (?:have|are lacking)/i.test(text)
      || /unconfirmed payment histor/i.test(text)) warnings.add(text);
  }
  return [...warnings];
}

// A closed workorder belongs to one repair group. Only summarize a full
// partition when its missing count agrees with the canonical metric.
function incompleteRepairAnswer(report) {
  const key = report.definition?.metric;
  const table = report.tables?.[0], metric = report.metrics?.[0];
  if (!key?.startsWith('repair_') || report.tables?.length !== 1 || table.id !== key ||
      report.metrics?.length !== 1 || !unknown(metric.value) || !metric.currency ||
      !Number(metric.unknownCount) || !table.rows?.length ||
      !table.rows.every(row => row.currency === metric.currency && unknown(row.value))) return null;
  const missing = Number(metric.unknownCount);
  const component = {
    repair_known_parts_cost: 'Parts',
    repair_known_labor_cost: 'Internal labor',
    repair_known_vendor_cost: 'Outside repair',
  }[key];
  const warnings = reportWarnings(report, false);
  if (component) {
    const jobs = missing === 1 ? 'workorder' : 'workorders';
    return { text: `${component} costs are unknown for ${missing} closed ${jobs} (${metric.currency}).`,
      rows: [], columns: [], warnings };
  }
  if (key !== 'repair_cost_coverage' && key !== 'repair_total_cost') return null;
  let total = 0, complete = 0;
  for (const row of table.rows) {
    if (!/^\d+$/.test(row.jobs) || !/^\d+$/.test(row.completeJobs) || Number(row.completeJobs) > Number(row.jobs)) return null;
    total += Number(row.jobs);
    complete += Number(row.completeJobs);
  }
  if (total - complete !== missing) return null;
  const coverage = `${complete} of ${total} closed ${total === 1 ? 'workorder has' : 'workorders have'} complete costs.`;
  const known = knownSubtotal(table.rows,'knownSubtotal',metric.currency);
  const reason = `The repair total is unknown (${metric.currency}).${known ? ' Known subtotal · '+known+'.' : ''}`;
  const axes = tableFields(table).filter(field => dimensions.includes(field.id));
  const subtotal = table.columns.find(field => field.id === 'knownSubtotal');
  const fields = subtotal ? [...axes, subtotal] : axes;
  return {
    text: key === 'repair_cost_coverage' ? coverage+' '+reason : reason+' '+coverage,
    warnings,
    columns: [...fields.map(field => field.label), 'Complete'],
    rows: table.rows.map(row => [...fields.map(field => tableCell(row,field)), `${row.completeJobs} of ${row.jobs}`]),
    links: table.rows.map(rowLink),
  };
}

function emptyComparisonPeriods(report) {
  const { period, comparisonPeriod } = report.scope || {};
  if (!period || !comparisonPeriod) return [];
  const empty = [];
  for (const [side, range] of [['current:',period], ['baseline:',comparisonPeriod]]) {
    const tables = report.tables?.filter(table => table.id?.startsWith(side));
    if (tables?.length && tables.every(table => table.rows?.length === 0) &&
        !report.metrics?.some(metric => metric.id?.startsWith(side))) {
      empty.push(`${range.from} – ${range.to} · No matching records.`);
    }
  }
  return empty;
}

export function analyticsAnswer(result, question = '') {
  const report = result?.report;
  if (result?.type !== 'report' || !report) return null;
  const repair = incompleteRepairAnswer(report);
  if (repair) return repair;
  const tables = report.tables || [];
  const metrics = report.metrics || [];
  const { period, comparisonPeriod } = report.scope || {};
  const emptyPeriods = emptyComparisonPeriods(report);
  const definition = report.definition;
  const statements = period && comparisonPeriod && naturalPhrases[definition?.metric]
    ? metrics.map(metric => {
        const [side, key] = (metric.id || '').split(':');
        const range = side === 'current' ? period : side === 'baseline' ? comparisonPeriod : null;
        if (!range || key !== definition.metric) return metricStatements([metric], definition)[0];
        const [fact] = metricStatements([{...metric,id:key}], definition);
        return `${range.from} – ${range.to} · ${fact}`;
      })
    : metricStatements(metrics, definition, tables.length === 1 ? tables[0] : null);
  const lowerQuestion = String(question || '');
  if (tables.length === 1) {
    const table = tables[0];
    const ranked = rankRows(table, lowerQuestion, report.definition);
    const hasMatchingRow = table.rows?.length === 1;
    // A single group describes an otherwise context-free metric total. A
    // ranking answer puts the requested group's value ahead of the total.
    if (hasMatchingRow && ranked.length && metrics.length === 1) {
      const axes = dimensions.filter(axis => table.rows[0][axis] && table.rows[0][axis] !== 'All selected yards');
      const name = rowName(table.rows[0], axes);
      const preposition = axes.length === 1 && axes[0] === 'day' ? 'on' : 'for';
      statements[0] = statements[0].replace(/\.$/, ` ${preposition} ${name}.`);
    } else if (ranked.length && report.definition?.metric !== 'low_stock') {
      statements.unshift(...ranked);
    }
    const key = definition?.metric;
    if (key === 'outstanding_balance' && !comparisonPeriod && table.id === key) {
      for (const metric of metrics.filter(item => unknown(item.value) && Number(item.unknownCount))) {
        const known = knownSubtotal(table.rows || [], 'value', metric.currency);
        if (known) statements.push(`Confirmed balances total ${known} in groups with complete payment history.`);
      }
    }
    if (key === 'workorder_turnaround_hours' && metrics.length === 1 && metrics[0].unit === 'hours') {
      const minutes = Number(metrics[0].value) * 60;
      if (minutes > 0 && minutes < 60) statements.push(minutes < 1 ? 'Less than a minute.' : `That’s about ${Math.round(minutes)} min.`);
    }
    const context = operationalContext(key, table);
    if (context && statements.length) statements.push(context);
    if (!statements.length && report.definition?.metric === 'consumed_jobs' && table.rows?.length > 1) {
      statements.push(report.definition.groupBy?.join() === 'part'
        ? 'Distinct workorders per part. A workorder can appear under more than one part.'
        : 'Each row counts distinct workorders. The same workorder can appear in multiple rows.');
    }
    if (!statements.length && table.rows?.length) {
      const samples = table.rows.slice(0, 2).map(row => {
        const axes = dimensions.filter(axis => row[axis] && row[axis] !== 'All selected yards');
        return `${rowName(row, axes)} has ${tableCell(row, { id: 'value', format: table.columns?.find(c => c.id === 'value')?.format })}`;
      });
      statements.push(`${table.title || report.title} is available for ${table.rows.length} groups${samples.length ? `, including ${samples.join(' and ')}` : ''}.`);
      if (report.definition?.metric === 'consumed_jobs') statements.push('Each group counts distinct workorders within that group.');
    }
  }
  if (!statements.length && tables.some(table => table.rows?.length)) {
    for (const table of tables.filter(table => table.rows?.length)) {
      const row = table.rows[0];
      const name = rowName(row, dimensions.filter(axis => row[axis] && row[axis] !== 'All selected yards'));
      statements.push([table.title, name, row.value != null && tableCell(row,{id:'value'})].filter(Boolean).join(' · '));
    }
  }
  statements.push(...emptyPeriods);
  if (!statements.length) statements.push(`No matching recorded results for ${(report.title || 'this report').toLowerCase()}.`);
  const chart = timeline(report, lowerQuestion);
  if (chart.text) statements.push(chart.text);
  return {
    text: statements.join(' '),
    warnings: reportWarnings(report).filter(text => !emptyPeriods.length || !text.startsWith('Percentage change is unavailable')),
    ...compactTable(tables),
    ...(chart.trend ? { trend: chart.trend } : {}),
  };
}
