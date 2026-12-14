import { addFraction, divideFraction, formatMinorUnits, fraction, multiplyFraction, parseFinancialDecimal, roundHalfUp } from '../customer-documents/financial-money.js';

export const calendarGrains = Object.freeze(['day', 'week', 'month']);

export function isAskDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000-')) return false;
  const day = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === value;
}

export function isAskPeriod(period) {
  return isAskDay(period?.from) && isAskDay(period?.to) && period.from <= period.to;
}

export function validateComparisonPeriod(plan) {
  if (plan.comparisonPeriod == null) return null;
  if (!isAskPeriod(plan.period) || !isAskPeriod(plan.comparisonPeriod)) return 'Choose valid dates for both periods.';
  const { period, comparisonPeriod } = plan;
  if (comparisonPeriod.from <= period.to && period.from <= comparisonPeriod.to) return 'Choose two date ranges that do not overlap.';
  return null;
}

// Only fixed expressions from the metric registry are supplied to this helper.
export function askCalendarDimensions(timestamp) {
  const local = `${timestamp} at time zone $5`;
  return Object.fromEntries(calendarGrains.map(grain => {
    const expression = `to_char(${grain === 'day' ? local : `date_trunc('${grain}', ${local})`},'YYYY-MM-DD')`;
    return [grain, [expression, expression]];
  }));
}

export function askCalendarBucket(day, grain) {
  if (!isAskDay(day) || !calendarGrains.includes(grain)) return null;
  if (grain === 'day') return day;
  if (grain === 'month') return `${day.slice(0, 7)}-01`;
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  return date.toISOString().slice(0, 10);
}

export function askCalendarActionPeriod(grain, start, scope) {
  if (!isAskDay(start)) return undefined;
  if (grain === 'day' && !scope) return {from:start,to:start};
  if (!isAskPeriod(scope)) return undefined;
  const end = new Date(`${start}T00:00:00Z`);
  if (grain === 'week') end.setUTCDate(end.getUTCDate() + 6);
  if (grain === 'month') end.setUTCMonth(end.getUTCMonth() + 1, 0);
  const from = start < scope.from ? scope.from : start;
  const lastDay = end.getUTCFullYear()>9999 ? scope.to : end.toISOString().slice(0,10);
  const to = lastDay > scope.to ? scope.to : lastDay;
  return from <= to ? {from,to} : undefined;
}

// Match existing directory buckets while excluding fully unassigned records.
export function askAssetTypeFilter(alias, parameter) {
  return `(${parameter}::text is null or (${alias}.id is not null and (
    ${alias}.unit_type = ${parameter} or (${parameter} = 'Other' and coalesce(${alias}.unit_type,'') not in ('Truck','Trailer'))
  )))`;
}

export function askFamilyScopeNotice({family,members}, exactPartId) {
  const included = members.filter(member=>!exactPartId || member.id===exactPartId);
  if (!included.length) return `Product family: ${family.label}. The selected part has no assignment to this family.`;
  const examples = included.slice(0, 12).map(member=>member.partNumber).join(', ');
  const more = included.length > 12 ? ` and ${included.length-12} more` : '';
  return `Product family: ${family.label}. Assigned catalog parts in scope: ${examples}${more}.`;
}

function percentage(current, baseline) {
  const options = {signed:true,maximumScale:20,maximumIntegerDigits:30};
  const old = parseFinancialDecimal(baseline, options);
  if (old.numerator <= 0n) return null;
  const value = parseFinancialDecimal(current, options);
  const change = addFraction(value, multiplyFraction(old, fraction(-1n)));
  return formatMinorUnits(roundHalfUp(multiplyFraction(divideFraction(change, old),fraction(100n)),2),2);
}

const dates = period => `${period.from} – ${period.to}`;
const metricKey = metric => JSON.stringify([metric.id,metric.currency || metric.unit]);

function labelCohort(report, side, period) {
  const tag = `${side === 'current' ? 'Selected' : 'Comparison'} period · ${dates(period)}`;
  const label = value => `${value} · ${tag}`;
  return {
    metrics:(report.metrics || []).map(metric=>({...metric,id:`${side}:${metric.id}`,label:label(metric.label)})),
    tables:(report.tables || []).map(table=>({...table,id:`${side}:${table.id}`,title:label(table.title)})),
    charts:(report.charts || []).map(chart=>({...chart,id:`${side}:${chart.id}`,title:label(chart.title),
      points:chart.points.map(point=>point.filter ? {...point,filter:{...point.filter,comparisonSide:side}} : point),
    })),
    sources:(report.sources || []).map(source=>({...source,label:label(source.label)})),
  };
}

export function compareAskReports(current, baseline, definition, { reportChange }) {
  const selected = labelCohort(current,'current',definition.period);
  const reference = labelCohort(baseline,'baseline',definition.comparisonPeriod);
  const currentMetrics = current.metrics || [];
  const baselineMetrics = baseline.metrics || [];
  const changes = [];
  let incomparable = false;
  if (reportChange && (currentMetrics.length || baselineMetrics.length)) {
    const baselineByUnit = new Map(baselineMetrics.map(metric=>[metricKey(metric),metric]));
    const inScope = [...currentMetrics,...baselineMetrics];
    const incomplete = current.comparisonCoverage==='partial' || baseline.comparisonCoverage==='partial' ||
      inScope.some(metric=>metric.value == null || Number(metric.unknownCount || 0)>0);
    for (const metric of currentMetrics) {
      const baselineMetric = baselineByUnit.get(metricKey(metric));
      if (incomplete || baselineMetric?.value == null || (!metric.currency && (!metric.unit || metric.unit==='Unknown'))) {
        incomparable = true;
        continue;
      }
      const value = percentage(metric.value,baselineMetric.value);
      if (value == null) {
        incomparable = true;
        continue;
      }
      changes.push({id:`change:${metric.id}`,label:`${metric.label} change (${metric.currency || metric.unit})`,value,unit:'%'});
    }
    if (currentMetrics.length !== baselineMetrics.length) incomparable = true;
  }

  return {
    ...current,
    title:`${current.title} by period`,
    scope:{...current.scope,comparisonPeriod:definition.comparisonPeriod},
    metrics:[...selected.metrics,...reference.metrics,...changes],
    tables:[...selected.tables,...reference.tables],
    charts:[...selected.charts,...reference.charts],
    sources:[...selected.sources,...reference.sources],
    notices:[
      `Selected period ${dates(definition.period)}. Comparison period ${dates(definition.comparisonPeriod)}.`,
      'Each period shows its own recorded results. Values are grouped by unit or currency; date ranges are not normalized.',
      ...(incomparable ? ['Percentage change is unavailable for values with missing or incomplete evidence, different units, or a zero or negative comparison value.'] : []),
      ...new Set([...(current.notices || []),...(baseline.notices || [])]),
    ],
    definition,
  };
}
