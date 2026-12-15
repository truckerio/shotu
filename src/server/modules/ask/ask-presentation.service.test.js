import test from 'node:test';
import assert from 'node:assert/strict';
import {presentAskReport,useAskRowBudget,aggregateAskRows} from './ask-presentation.service.js';

test('summary and day chart retain exact decimal totals by unit and unknown coverage',()=>{
 const rows=[{yard:'Chino',yardId:'y',day:'2026-12-01',unit:'gal',value:'9007199254740993.125',unknownCount:'0'},{yard:'Chino',yardId:'y',day:'2026-12-02',unit:'gal',value:'0.875',unknownCount:'0'},{yard:'Chino',yardId:'y',day:'2026-12-01',unit:'ea',value:null,unknownCount:'1'}];
 const result=presentAskReport({metric:'received_quantity',label:'Received',rows,groupBy:['day']});
 assert.equal(result.metrics.find(x=>x.unit==='gal').value,'9007199254740994.000');
 assert.equal(result.metrics.find(x=>x.unit==='ea').value,null);
 assert.deepEqual(result.charts.find(x=>x.unit==='gal'&&x.title.includes('by day')).points.map(x=>x.value),['9007199254740993.125','0.875']);
 assert.equal(result.charts.find(x=>x.unit==='ea'&&x.title.includes('by day')).points[0].value,null);
});
test('turnaround summary uses workorder counts instead of summing or averaging group means',()=>{
 const rows=[{yard:'A',yardId:'a',unit:'hours',value:'2',sampleCount:'1',weightSum:'7200'},{yard:'B',yardId:'b',unit:'hours',value:'10',sampleCount:'3',weightSum:'108000'}];
 assert.equal(presentAskReport({metric:'workorder_turnaround_hours',label:'Turnaround',rows,groupBy:[]}).metrics[0].value,'8.0000');
});
test('distinct job counts grouped by part are not misleadingly added',()=>{
 const result=presentAskReport({metric:'consumed_jobs',label:'Jobs',rows:[{yard:'A',yardId:'a',part:'DEF',partId:'p',unit:'jobs',value:'1'}],groupBy:['part']});
 assert.equal(result.metrics.length,0);
});
test('shared result budget rejects overflow rather than truncating',()=>{
 const deps={budget:{remainingRows:5000}}; assert.equal(useAskRowBudget(deps,3000),true); assert.equal(useAskRowBudget(deps,2001),false);
});

test('ranking compares exact decimal values within units and scoped report links retain filters',async()=>{
 const {orderAskRows,askSourceHref}=await import('./ask-presentation.service.js');
 const rows=[{unit:'gal',value:'9007199254740993.1'},{unit:'gal',value:'9007199254740993.2'},{unit:'gal',value:null}];
 assert.equal(orderAskRows(rows,'value_desc')[0].value,'9007199254740993.2');
 const href=askSourceHref('received_quantity',{period:{from:'2026-12-01',to:'2026-12-07'}},{yardId:'yard',partId:'part'});
 const url=new URL(href,'https://local.test'); assert.equal(url.searchParams.get('reportLocation'),'yard'); assert.equal(url.searchParams.get('reportPart'),'part'); assert.equal(url.searchParams.get('reportFrom'),'2026-12-01');
});

test('cross-yard grouping keeps stable entity identity and weights duration',async()=>{
 const {aggregateAskRows}=await import('./ask-presentation.service.js');
 const rows=[{yard:'A',yardId:'a',vehicle:'Truck',vehicleId:'v',unit:'hours',value:'2',sampleCount:'1',weightSum:'7200',unknownCount:'0'},{yard:'B',yardId:'b',vehicle:'Truck',vehicleId:'v',unit:'hours',value:'10',sampleCount:'3',weightSum:'108000',unknownCount:'0'}];
 const aggregate=aggregateAskRows(rows,['vehicle'],'workorder_turnaround_hours');
 assert.equal(aggregate.length,1); assert.equal(aggregate[0].value,'8.0000'); assert.equal(aggregate[0].yardId,undefined);
});
test('series actions include stable yard, part, vehicle and date filters',()=>{
 const rows=[{yard:'Chino',yardId:'y',part:'DEF',partId:'p',vehicle:'Truck',vehicleId:'v',day:'2026-12-01',unit:'gal',value:'2',unknownCount:'0'}];
 const result=presentAskReport({metric:'consumed_quantity',label:'Used',rows,groupBy:['yard','part','vehicle','day']});
 assert.deepEqual(result.charts.find(c=>c.title.includes('by vehicle')).points[0].filter,{locationIds:['y'],partId:'p',vehicleId:'v',period:{from:'2026-12-01',to:'2026-12-01'}});
 const unsafe=presentAskReport({metric:'workorder_count',label:'Jobs',rows:[{...rows[0],status:'open'}],groupBy:['day','status']});
 assert.equal(unsafe.charts[0].points[0].filter,undefined);
});
test('known subtotal remains visible with missing cost and marks partial coverage',()=>{
 const rows=[{yard:'A',yardId:'a',day:'2026-12-01',unit:'USD',value:'7.82',unknownCount:'1'}];
 const result=presentAskReport({metric:'received_value',label:'Known purchase value',rows,groupBy:['day'],money:true});
 assert.equal(result.metrics[0].value,'7.82'); assert.equal(result.metrics[0].unknownCount,'1');
 assert.equal(result.charts[0].points[0].valueStatus,'partial');
});

test('repair component subtotals preserve known costs while complete repair totals remain unknown',()=>{
 const rows=[{yard:'A',yardId:'a',day:'2026-12-01',unit:'USD',value:'7.82',unknownCount:'1'},{yard:'B',yardId:'b',day:'2026-12-01',unit:'USD',value:null,unknownCount:'1'}];
 const known=presentAskReport({metric:'repair_known_labor_cost',label:'Known labor cost',rows,groupBy:['day'],money:true});
 assert.equal(known.metrics[0].value,'7.82');assert.equal(known.metrics[0].unknownCount,'2');
 assert.equal(known.charts[0].points[0].valueStatus,'partial');
 const complete=presentAskReport({metric:'repair_total_cost',label:'Complete repair cost',rows,groupBy:['day'],money:true});
 assert.equal(complete.metrics[0].value,null);
 const grouped=aggregateAskRows(rows,['day'],'repair_known_labor_cost');
 assert.equal(grouped[0].value,'7.82');assert.equal(grouped[0].unknownCount,'2');
});

test('same-yard consumption sources merge by stable yard, unit and selected dimensions',()=>{
 const rows=[{yard:'Shop',yardId:'a',vehicle:'Truck',vehicleId:'v',unit:'gal',value:'6',unknownCount:'0'},{yard:'Shop',yardId:'a',vehicle:'Truck',vehicleId:'v',unit:'gal',value:'1.125',unknownCount:'0'},{yard:'Same label',yardId:'b',vehicle:'Truck',vehicleId:'v',unit:'gal',value:'4',unknownCount:'0'},{yard:'Shop',yardId:'a',vehicle:'Truck',vehicleId:'v',unit:'l',value:'2',unknownCount:'0'}];
 const grouped=aggregateAskRows(rows,['yard','vehicle'],'consumed_quantity');
 assert.equal(grouped.length,3);assert.equal(grouped.find(row=>row.yardId==='a'&&row.unit==='gal').value,'7.125');
 assert.equal(grouped.find(row=>row.yardId==='b').value,'4');
 assert.equal(grouped.find(row=>row.unit==='l').value,'2');
});

test('calendar group actions are clamped to their represented period', () => {
 const report=presentAskReport({metric:'consumed_quantity',label:'Used',groupBy:['month'],period:{from:'2026-02-15',to:'2026-03-12'},rows:[{month:'2026-02-01',monthId:'2026-02-01',unit:'gal',value:'4',unknownCount:'0'},{month:'2026-03-01',monthId:'2026-03-01',unit:'gal',value:'2',unknownCount:'0'}]});
 assert.deepEqual(report.charts[0].points.map(point=>[point.grain,point.filter.period]),[
  ['month',{from:'2026-02-15',to:'2026-02-28'}],
  ['month',{from:'2026-03-01',to:'2026-03-12'}],
 ]);
});

test('ascending price ranking keeps unknown values last and weighted rates preserve SKU and stocking units',async()=>{
 const {orderAskRows}=await import('./ask-presentation.service.js');
 const sorted=orderAskRows([{unit:'USD / gal',value:'9'},{unit:'USD / gal',value:null},{unit:'USD / gal',value:'2'}],'value_asc');
 assert.deepEqual(sorted.map(row=>row.value),['2','9',null]);
 assert.deepEqual(orderAskRows([{unit:'Unknown currency / gal',value:null},{unit:'USD / gal',value:'2'}],'value_asc').map(row=>row.value),['2',null]);
 const rows=[{yard:'A',pricePartId:'part',pricePart:'Oil',unit:'USD / gal',value:'2.0000',priceAmount:'2',priceQuantity:'1',unknownCount:'0'},{yard:'B',pricePartId:'part',pricePart:'Oil',unit:'USD / gal',value:'4.0000',priceAmount:'36',priceQuantity:'9',unknownCount:'1'},{yard:'C',pricePartId:'other',pricePart:'Coolant',unit:'USD / gal',value:'1.0000',priceAmount:'10',priceQuantity:'10',unknownCount:'0'}];
 const merged=aggregateAskRows(rows,[],'received_unit_cost');
 assert.equal(merged.length,2);assert.equal(merged.find(row=>row.pricePartId==='part').value,'3.8000');
 const report=presentAskReport({metric:'received_unit_cost',label:'Recorded unit price',rows,groupBy:[]});
 assert.equal(report.metrics.length,2);assert.equal(report.metrics.find(metric=>metric.label.includes('Oil')).value,'3.8000');
});


test('unit-price chart actions do not discard an unrepresentable stocking-unit distinction',()=>{
 const base={pricePartId:'p',pricePart:'Oil',part:'Oil',partId:'p',supplier:'Supplier',supplierId:'s',value:'2.0000',priceAmount:'2',priceQuantity:'1',unknownCount:'0'};
 const report=presentAskReport({metric:'received_unit_cost',label:'Recorded unit price',groupBy:['supplier'],rows:[{...base,unit:'USD / gal'},{...base,unit:'USD / L'}]});
 assert.equal(report.metrics.length,2);
 assert.ok(report.charts.every(chart=>chart.points.every(point=>point.filter===undefined)));
});


test('receipt and stock evidence links preserve a single selected yard and currency after grouping',async()=>{
 const {askSourceHref}=await import('./ask-presentation.service.js');
 const plan={locationIds:['selected-yard'],currency:'USD',period:{from:'2026-11-01',to:'2026-11-30'},filters:{partId:'part',supplierId:'supplier'}};
 for(const metric of ['received_value','stock_on_hand']) {
  const url=new URL(askSourceHref(metric,plan,{day:'2026-11-29',unit:'USD'}),'https://local.test');
  assert.equal(url.searchParams.get('reportLocation'),'selected-yard');
  assert.equal(url.searchParams.get('reportCurrency'),'USD');
  assert.equal(url.searchParams.get('reportFrom'),'2026-11-29');
  assert.equal(url.searchParams.get('reportTo'),'2026-11-29');
  assert.equal(url.searchParams.get('reportPart'),'part');
  assert.equal(url.searchParams.get('reportSupplier'),'supplier');
 }
 assert.equal(askSourceHref('received_value',{...plan,locationIds:['one','two']},{}),undefined);
 assert.equal(askSourceHref('stock_on_hand',{},{}),undefined);
 const rowUrl=new URL(askSourceHref('received_value',{...plan,locationIds:['one','two'],currency:undefined},{yardId:'two',currency:'CAD'}),'https://local.test');
 assert.equal(rowUrl.searchParams.get('reportLocation'),'two');
 assert.equal(rowUrl.searchParams.get('reportCurrency'),'CAD');
 const quantityUrl=new URL(askSourceHref('received_quantity',{locationIds:['one']},{unit:'gal'}),'https://local.test');
 assert.equal(quantityUrl.searchParams.has('reportCurrency'),false);
});

test('Ask chooses by metric and axis across day, week, month and supplier groupings',()=>{
 for (const grain of ['day','week','month']) {
  const rows=['2026-06-01','2026-07-01'].map(day=>({[grain]:day,value:'3',unit:'hours',sampleCount:'1',weightSum:'10800'}));
  const chartFor=metric=>presentAskReport({metric,label:'QA',rows,groupBy:[grain]}).charts[0];
  assert.equal(chartFor('workorder_turnaround_hours').kind,'line');
  assert.equal(chartFor('workorder_count').kind,'column');
 }
 const rows=['One','Two'].map(supplier=>({supplier,supplierId:supplier,unit:'USD',value:'1'}));
 const result=presentAskReport({metric:'received_value',label:'QA',rows,groupBy:['supplier'],money:true});
 assert.equal(result.charts[0].kind,'bar');
 assert.deepEqual(result.charts[0].points.map(point=>point.filter.supplierId),['One','Two']);
});

test('chart previews retain turnaround sample size and known priced quantities',()=>{
 const rows=[{day:'2026-12-01',unit:'hours',value:'2',sampleCount:'1',weightSum:'7200'},{day:'2026-12-01',unit:'hours',value:'10',sampleCount:'3',weightSum:'108000'}];
 const duration=presentAskReport({metric:'workorder_turnaround_hours',label:'Turnaround',rows,groupBy:['day']}).charts[0].points[0];
 assert.equal(duration.sampleCount,'4');
 const price=presentAskReport({metric:'received_unit_cost',label:'Price',rows:[{day:'2026-12-01',unit:'USD / gal',uom:'gal',pricePartId:'part',value:'2',priceAmount:'5',priceQuantity:'2.5'}],groupBy:['day']}).charts[0].points[0];
 assert.deepEqual([price.priceQuantity,price.uom],['2.5','gal']);
});
