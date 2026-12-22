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

test('incomplete balances distinguish the known groups from the missing total by currency', () => {
  const answer = analyticsAnswer(fixture('outstanding_balance', {
    metrics: ['USD','CAD'].map(currency=>({id:'outstanding_balance:'+currency, currency, value:null,unknownCount:'1'})),
    rows: [{currency:'USD',value:null,unknownCount:'1'},{currency:'USD',value:'19.95'},
      {currency:'USD',value:'0.05'},{currency:'CAD',value:null,unknownCount:'1'},{currency:'CAD',value:'0.00'}],
  }));
  assert.match(answer.text,/USD 20\.00/);
  assert.match(answer.text,/CAD 0\.00/);
  assert.match(answer.text,/unknown/i);
  assert.match(answer.warnings.join(' '),/unconfirmed payment history/i);
  assert.doesNotMatch(answer.text,/CAD 20/);
});

test('repair subtotal adds only evidenced amounts and never presents it as a complete total', () => {
  const result=fixture('repair_total_cost', {
    metrics:[{value:null,currency:'USD',unknownCount:'2'}],
    rows:['100.25',null].map(knownSubtotal=>({value:null,knownSubtotal,currency:'USD',jobs:'1',completeJobs:'0'})),
  });
  assert.match(analyticsAnswer(result).text,/unknown.*known subtotal.*USD 100\.25/i);
  result.report.tables[0].rows[0].knownSubtotal=null;
  assert.doesNotMatch(analyticsAnswer(result).text,/USD 0/);
});

test('weighted prices identify the comparable quantity, leaving unknown price quantities unknown', () => {
  const result=fixture('received_unit_cost', {
    rows:[{part:'Oil',value:'12',unit:'USD / gal',uom:'gal',priceQuantity:'4.250'},
      {part:'Tire',value:null,unit:'USD / ea',uom:'ea',priceQuantity:'0'}],
    columns:[{id:'part',label:'Part'},{id:'value',label:'Weighted price'}],
  });
  const answer=analyticsAnswer(result);
  assert.deepEqual(answer.columns,['Part','Unit price','Priced quantity']);
  assert.deepEqual(answer.rows,[['Oil','12 USD / gal','4.25 gal'],['Tire','Unknown (USD / ea)','Unknown']]);
});

test('low stock distinguishes being at minimum from being short and preserves custom thresholds', () => {
  const result=fixture('low_stock', {
    metrics:[{id:'low_stock',value:'2'},{id:'checked',value:'3'},{id:'rule',value:'Enabled shop minimums'}],
    rows:[{gap:'0.00'},{gap:'2'}],
  });
  assert.match(analyticsAnswer(result).text,/1 below.*1 at.*minimum/i);
  result.report.metrics[2].value='At or below 5 per part';
  assert.match(analyticsAnswer(result).text,/at or below 5/i);
});

test('operational summaries include scoped status context even when zero', () => {
  const result=fixture('inspection_count',{metrics:[{unit:'inspections',value:'6'}]});
  result.report.tables[0].overview=[{label:'Currently due',name:'0'}];
  assert.match(analyticsAnswer(result).text,/6 inspections requested.*0 currently due/i);
  const duration=fixture('workorder_turnaround_hours',{metrics:[{unit:'hours',value:'0.5464'}]});
  assert.match(analyticsAnswer(duration).text,/0.5464 hours.*about 33 min/i);
});

test('receipt value with missing costs identifies the displayed amount as a subtotal', () => {
  const answer=analyticsAnswer(fixture('received_value',{
    metrics:[{id:'received_value:USD',currency:'USD',value:'10',unknownCount:'1'}],
  }));
  assert.match(answer.text,/known subtotal.*USD 10\.00/i);
  assert.match(answer.warnings.join(' '),/1 incomplete/);
});

test('a ranking by unit does not let hidden sort order overshadow an ordinary request', () => {
  const result=fixture('consumed_quantity',{
    definition:{metric:'consumed_quantity',order:'value_desc'},
    metrics:[{unit:'ea',value:'4'},{unit:'gal',value:'2'}],
    rows:[{part:'A',unit:'ea',value:'4'}, {part:'Oil',unit:'gal',value:'2'}],
  });
  assert.equal(analyticsAnswer(result,'Show quantity used by part').text,'You used 4 ea and 2 gal.');
  assert.match(analyticsAnswer(result,'Which part did we use most?').text,/4 ea for A.*2 gal for Oil/);
});

test('part and invoice rows retain their exact record destinations',()=>{
 const target={kind:'invoice',id:'rev',companyId:'co'};
 assert.deepEqual(analyticsAnswer(fixture('overdue_invoices',{rows:[{invoice:'INV-1',target}],columns:[{id:'invoice'}]})).links,[target]);
 assert.deepEqual(analyticsAnswer(fixture('stock_available',{rows:[{part:'Oil',recordHref:'/part',href:'/report'}],columns})).links,['/part']);
});
