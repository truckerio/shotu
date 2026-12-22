import test from 'node:test';
import assert from 'node:assert/strict';
import { analyticsAnswer } from './ask-inline-analytics.js';

function fixture(metric, { metrics = [], rows = [], columns = [], ...extra } = {}) {
  const title = 'Recorded result';
  return { type: 'report', text: title, report: {
    title, definition: { metric, groupBy: ['part'] },
    metrics, tables: [{ id: metric, title, rows, columns }], ...extra,
  } };
}
const columns = [
  { id: 'yard', label: 'Yard' },
  { id: 'part', label: 'Part' },
  { id: 'value', label: 'Received value', format: 'money' },
  { id: 'unit', label: 'Currency' },
  { id: 'unknownCount', label: 'Missing costs' },
];
test('inline answer exposes the received amount and scoped group, preserving exact decimals', () => {
  const answer = analyticsAnswer(fixture('received_value', {
    metrics: [{ label: 'Known received purchase value', value: '20.00', currency: 'USD' }],
    rows: [{ yard: 'All selected yards', part: 'Filter A', value: '20.00', unit: 'USD', unknownCount: '0' }],
    columns,
  }), 'What did we spend on Filter A?');
  assert.match(answer.text, /USD 20\.00/);
  assert.match(answer.text, /Filter A/);
  assert.deepEqual(answer.columns, ['Part', 'Received value']);
  assert.deepEqual(answer.rows, [['Filter A', 'USD 20.00']]);
});
test('mixed units and unknown costs are preserved without adding unlike values', () => {
  const answer = analyticsAnswer(fixture('received_value', {
    metrics: [
      { label: 'Known received value', value: '20.00', currency: 'USD', unknownCount: '2' },
      { label: 'Known received value', value: '10.00', currency: 'CAD' },
      { label: 'Known received value', value: null, currency: 'EUR' },
    ],
    rows: [{ part: 'A', value: null, unit: 'EUR', unknownCount: '2' }],
    columns,
  }), 'What was the value?');
  assert.match(answer.text, /USD 20\.00/);
  assert.match(answer.text, /CAD 10\.00/);
  assert.match(answer.text, /unknown.*EUR/i);
  assert.match(answer.warnings.join(' '), /2.*incomplete/i);
  assert.deepEqual(answer.rows[0], ['A', 'Unknown (EUR)', '2']);
});
test('group counts without a canonical total are kept separate', () => {
  const base = fixture('consumed_jobs', {
    rows: [{ part: 'A', value: '8', unit: 'jobs' }, { part: 'B', value: '8', unit: 'jobs' }],
    columns: columns.filter(column => ['part', 'unit', 'value'].includes(column.id)).map(column => ({ ...column, format: 'quantity' })),
  });
  const answer = analyticsAnswer(base, 'Which part was used on most jobs?');
  assert.match(answer.text, /A and B/);
  assert.match(answer.text, /8 jobs/);
  assert.doesNotMatch(answer.text, /16 jobs/);
  assert.equal(answer.rows.length, 2);
});
test('calendar trend uses only complete, chronological, comparable points', () => {
  const base = fixture('received_value', {
    metrics: [{ label: 'Known received purchase value', value: '62.00', currency: 'USD', unknownCount: '0' }],
    charts: [{ currency: 'USD', points: [
      { label: '2026-11-03', grain: 'day', value: '40.00' },
      { label: '2026-11-01', grain: 'day', value: '2.00' },
      { label: '2026-11-02', grain: 'day', value: '20.00' },
    ] }],
  });
  const answer = analyticsAnswer(base, 'Show the daily trend');
  assert.deepEqual(answer.trend, [2, 20, 40]);
  assert.match(answer.text, /increased.*USD 2\.00.*USD 40\.00/);
  base.report.charts[0].points[2].value = null;
  assert.equal(analyticsAnswer(base, 'Show the daily trend').trend, undefined);
});
test('zero and absent evidence remain distinct', () => {
  const result = fixture('inspection_due_count', {
    metrics: [{ label: 'Inspections currently due', value: '0', unit: 'inspections' }],
  });
  assert.match(analyticsAnswer(result).text, /0 inspections/);
  result.report.metrics = [];
  assert.match(analyticsAnswer(result).text, /No matching recorded results/);
  result.report.metrics = [{ label: 'Inspections currently due', value: null, unit: 'inspections' }];
  assert.match(analyticsAnswer(result).text, /unknown/i);
});
test('comparison uses only server-provided cohort facts and changes', () => {
  const result = fixture('received_value', {
    metrics: [
      { id: 'current:1', label: 'Received purchase value · Selected period · Nov', value: '100.00', currency: 'USD' },
      { id: 'baseline:1', label: 'Received purchase value · Comparison period · Oct', value: '50.00', currency: 'USD' },
      { id: 'change:1', label: 'Received purchase value change (USD)', value: '100.00', unit: '%' },
    ],
  });
  const answer = analyticsAnswer(result, 'Compare periods');
  assert.match(answer.text, /Nov.*USD 100\.00/);
  assert.match(answer.text, /Oct.*USD 50\.00/);
  assert.match(answer.text, /100%/);
});

test('unit prices are labeled as prices, retain the source link and avoid a generic quantity heading',()=>{
 const result=fixture('received_unit_cost',{rows:[{part:'Filter',value:'3.85',unit:'USD / ea',href:'/part'}],
 columns:[{id:'part',label:'Part'},{id:'value',label:'Weighted recorded unit price'}]});
 const answer=analyticsAnswer(result);
 assert.deepEqual(answer.columns,['Part','Unit price']);
 assert.deepEqual(answer.links,['/part']);
});
test('combined tables without a global total never report empty evidence',()=>{
 const {report}=fixture('consumed_jobs',{rows:[{part:'Filter',value:'3',unit:'jobs'}],columns:[{id:'part',label:'Part'},{id:'value',label:'Jobs'}]});
 report.tables.push({...report.tables[0],id:'second',columns:[{id:'part',label:'Part'}]});
 const answer=analyticsAnswer({type:'report',report});
 assert.doesNotMatch(answer.text,/no matching/i);
 assert.match(answer.text,/Filter/);
});

test('supplier price ranking keeps each part separate and retains price scope',()=>{
 const result=fixture('received_unit_cost',{rows:[
  {pricePartId:'p1',pricePart:'Oil',supplier:'A',unit:'USD / ea',value:'45'},
  {pricePartId:'p2',pricePart:'Filter',supplier:'B',unit:'USD / ea',value:'12'},
  {pricePartId:'p1',pricePart:'Oil',supplier:'C',unit:'USD / ea',value:'53'}],
  notices:['Recorded PO receipt unit prices, excluding delivery and taxes. Not landed cost.']});
 const answer=analyticsAnswer(result,'Which supplier has the lowest unit cost by part?');
 assert.match(answer.text,/45 USD \/ ea.*Oil.*A/);
 assert.match(answer.text,/12 USD \/ ea.*Filter.*B/);
 assert.match(answer.warnings.join(' '),/landed cost/i);
});

test('usage by part gives the counts once without summing overlapping jobs', () => {
  const answer = analyticsAnswer(fixture('consumed_jobs', {
    rows: [{ part: 'Oil', value: '6', unit: 'jobs' }, { part: 'Seal', value: '2', unit: 'jobs' }],
    columns: [{id:'part',label:'Part'}, {id:'value',label:'Quantity'}],
  }));
  assert.equal(answer.text, 'Distinct workorders per part. A workorder can appear under more than one part.');
  assert.deepEqual(answer.rows, [['Oil','6 jobs'], ['Seal','2 jobs']]);
});

test('coverage leads with completed counts and keeps partial costs separate', () => {
  const report = fixture('repair_cost_coverage', {
    metrics: [{value:null, currency:'USD', unknownCount:'2'}],
    rows: [{vehicle:'Truck',jobs:'2',completeJobs:'0',knownSubtotal:'12.35',currency:'USD',value:null}],
    columns: ['vehicle','value','knownSubtotal','jobs','completeJobs'].map(id=>({id,label:id,format:id==='knownSubtotal'?'money':undefined})),
  });
  const answer = analyticsAnswer(report);
  assert.match(answer.text, /0 of 2 closed workorders have complete costs/);
  assert.match(answer.text, /total.*unknown/i);
  assert.deepEqual(answer.rows, [['Truck','USD 12.35','0 of 2']]);
  assert.deepEqual(answer.warnings, []);
  report.report.tables[0].rows[0].jobs = null;
  assert.doesNotMatch(analyticsAnswer(report).text, /0 of/);
});

test('entirely missing component costs get one explanation, verified zero stays visible', () => {
  const report = fixture('repair_known_labor_cost', {
    metrics: [{value:null,currency:'USD',unknownCount:'2'}],
    rows: ['Truck','Van'].map(vehicle=>({vehicle,value:null,currency:'USD'})),
    columns: [{id:'vehicle',label:'Vehicle'},{id:'value',label:'Labor'}],
  });
  const answer = analyticsAnswer(report);
  assert.match(answer.text, /Internal labor costs are unknown for 2 closed workorders \(USD\)/);
  assert.deepEqual(answer.rows, []);
  report.report.metrics[0].value = '0';
  report.report.tables[0].rows[1].value = '0';
  assert.deepEqual(analyticsAnswer(report).rows, [['Truck','Unknown (USD)'],['Van','USD 0.00']]);
});

test('a comparison names the empty period without inventing zero or percent change', () => {
  const result = fixture('workorder_count', {
    scope:{period:{from:'2026-12-01',to:'2026-12-31'},comparisonPeriod:{from:'2026-11-01',to:'2026-11-30'}},
    metrics:[{id:'current:workorder_count:workorders',label:'Workorders created · Selected period · 2026-12-01 – 2026-12-31',value:'14',unit:'workorders'}],
    tables:[{id:'current:workorder_count',rows:[{value:'14'}]},{id:'baseline:workorder_count',rows:[]}],
    notices:['Percentage change is unavailable for values with missing or incomplete evidence.'],
  });
  const answer = analyticsAnswer(result);
  assert.match(answer.text,/2026-12-01 – 2026-12-31.*14 workorders created/);
  assert.match(answer.text,/2026-11-01 – 2026-11-30.*no matching records/i);
  assert.doesNotMatch(answer.text,/0 workorders|%/);
  assert.deepEqual(answer.warnings, []);
});

test('both populated periods lead with their facts for non-workorder comparisons', () => {
  const result = fixture('payment_collected', {
    scope:{period:{from:'2026-12-01',to:'2026-12-31'},comparisonPeriod:{from:'2026-11-01',to:'2026-11-30'}},
    metrics:['current','baseline'].map((side,i)=>({id:side+':payment_collected:USD',currency:'USD',value:i?'0':'15',label:'Collected · '+side})),
  });
  const {text} = analyticsAnswer(result);
  assert.match(text,/2026-12-01.*USD 15\.00.*2026-11-01.*USD 0\.00/);
});

test('comparison without an additive total still describes the populated side', () => {
  const result = fixture('consumed_jobs', {
    scope:{period:{from:'2026-12-01',to:'2026-12-31'},comparisonPeriod:{from:'2026-11-01',to:'2026-11-30'}},
    tables:[{id:'current:consumed_jobs',title:'December',rows:[{part:'Filter',value:'3',unit:'jobs'}]},
      {id:'baseline:consumed_jobs',rows:[]}],
  });
  assert.match(analyticsAnswer(result).text,/December.*Filter.*3 jobs.*2026-11-01.*No matching records/);
});
