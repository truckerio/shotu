import test from 'node:test';
import assert from 'node:assert/strict';
import { recordAnswer } from './ask-inline-records.js';

test('record answer preserves projected values, links and warnings',()=>{
 const target={page:'purchase',id:'1'};
 const answer=recordAnswer({type:'record_lookup',text:'Purchase orders',report:{notices:['Showing the first 10 matching records.'],tables:[{columns:[{id:'number',label:'Purchase order'},{id:'status',label:'Status'}],rows:[{number:'PO-1',status:'Draft',target},{number:'PO-2',status:'Received',href:'/p/2'}]}]}},'show purchase orders');
 assert.deepEqual(answer.columns,['Purchase order','Status']);
 assert.deepEqual(answer.rows,[['PO-1','Draft'],['PO-2','Received']]);
 assert.deepEqual(answer.targets,[target,'/p/2']);
 assert.deepEqual(answer.warnings,['Showing the first 10 matching records.']);
 assert.match(answer.text,/Purchase orders/);
});

test('single status answer uses actual status and handles empty values',()=>{
 const answer=recordAnswer({type:'record_lookup',text:'Workorders',report:{tables:[{columns:[{id:'serial',label:'Workorder'},{id:'status',label:'Status'},{id:'closed',label:'Closed'}],rows:[{serial:'W-1',status:'Open',closed:null,href:'/w/1'}]}]}},'What is the status?');
 assert.match(answer.text,/W-1/); assert.match(answer.text,/Open/);
 assert.deepEqual(answer.rows,[['W-1','Open']]);
});


test('all record kinds produce concise values and retain targets',()=>{
 const kinds=['customer','vehicle','workorder','inspection','purchase','part','supplier_invoice','invoice','supplier','estimate','payment','service_plan','stock_task','receipt','fill','serialized_unit','vehicle_history'];
 for (const kind of kinds) {
  const target={kind,id:'1'};
  if (kind==='vehicle_history') {
    const answer=recordAnswer({recordQuery:{kind},report:{title:'History for unit 42',tables:[{
      title:'Closed workorders',columns:['record','completed','status'].map(id=>({id,label:id})),
      rows:[{record:'Record 1',completed:'2026-12-01',status:'Closed',href:'/workorders/1'}]
    }]}});
    assert.deepEqual(answer.rows,[['Closed workorders','Record 1','Closed','2026-12-01']]);
    assert.deepEqual(answer.targets,['/workorders/1']);
    continue;
  }
  const answer=recordAnswer({type:'record_lookup',recordQuery:{kind},text:kind,report:{tables:[{columns:[{id:'name',label:'Name'},{id:'status',label:'Status'},{id:'amount',label:'Amount',format:'money'},{id:'other',label:'Other'}],rows:[{name:'Record 1',status:'Open',amount:'12',currency:'USD',other:'extra',target}]}]}},'show amount');
  assert.match(answer.text,/Record 1/,kind); assert.match(answer.text,/12 USD/,kind);
  assert.ok(answer.columns.length<=3,kind); assert.deepEqual(answer.targets,[target],kind);
 }
});

test('history retains source distinction and quantity keeps its unit',()=>{
 const history=recordAnswer({recordQuery:{kind:'vehicle_history'},text:'History',report:{tables:[{title:'Native',columns:[{id:'record',label:'Record'}],rows:[{record:'A',status:'Closed'}]},{title:'Archive',columns:[{id:'record',label:'Record'}],rows:[{record:'B',status:'Recorded'}]}],notices:['Archive dates do not verify completion.']}},'history');
 assert.deepEqual(history.rows,[['Native','A','Closed'],['Archive','B','Recorded']]);
 assert.equal(history.warnings.length,1);
 const fill=recordAnswer({text:'Fills',report:{tables:[{columns:[{id:'part',label:'Part'},{id:'quantity',label:'Quantity'},{id:'unit',label:'Unit'}],rows:[{part:'Oil',quantity:'2',unit:'gal'}]}]}},'quantity');
 assert.match(fill.text,/2 gal/);
});

test('saved answers do not accumulate counts and field names are treated literally',()=>{
 const result={text:'Purchase orders (2)',report:{title:'Purchase orders',tables:[{columns:[{id:'number',label:'Purchase order'},{id:'odd[',label:'Other'},{id:'status',label:'Status'},{id:'supplier',label:'Supplier'}],rows:[{number:'PO-1','odd[':'x',status:'Draft',supplier:'S'},{number:'PO-2','odd[':'y',status:'Ordered',supplier:'S'}]}]}};
 assert.equal(recordAnswer(result,'show odd[').text,'Purchase orders (2)');
});

test('purchase preview keeps dates and suppliers, invoice preview keeps totals and currency',()=>{
 const sample=(kind,values)=>recordAnswer({recordQuery:{kind},report:{title:kind,tables:[{rows:[values],columns:Object.keys(values).filter(id=>id!=='currency').map(id=>({id,label:id,format:id==='total'?'money':undefined}))}]}});
 const po=sample('purchase',{number:'PO-1',supplier:'Fleet',status:'Open',created:'2026-12-21'});
 assert.match(po.text,/Fleet/); assert.match(po.text,/2026-12-21/);
 const invoice=sample('invoice',{number:'1',customer:'QA',issued:'2026-12-22',total:'45',currency:'CAD'});
 assert.match(invoice.text,/45 CAD/);
});

test('workorder questions show the selected service sections and usage without inventing unprovided notes',()=>{
 const job={recordQuery:{kind:'workorder'},report:{tables:[
   {id:'workorder',columns:[{id:'serial',label:'Workorder'}],rows:[{serial:'W42',href:'/wo'}]},
   {id:'workorder_service',rows:[{id:'diagnosis',item:'Diagnosis',details:'Broken hose'}]},
   {id:'workorder_parts',rows:[{part:'P42',description:'Hose',quantity:'2',unit:'ea',status:'Installed'}]}
 ]}};
 const parts=recordAnswer(job,'What parts were used on W42?');
 assert.match(JSON.stringify(parts.rows),/P42.*2 ea.*Installed/);
 assert.match(parts.text,/W42/);
 const service=recordAnswer(job,'What was the diagnosis for W42?');
 assert.match(JSON.stringify(service.rows),/Broken hose/);
 assert.doesNotMatch(JSON.stringify(service.rows),/P42/);
 job.report.tables.splice(1,1);
 assert.doesNotMatch(JSON.stringify(recordAnswer(job,'What was the diagnosis?')),/Broken hose/);
});
test('history shows recorded dates with their source and date evidence',()=>{
 const report={title:'History for unit 42',tables:[
   {title:'Workorders',rows:[{record:'W42',completed:'2026-11-01',status:'Closed'}]},
   {title:'Archive',rows:[{record:'R21',completed:'2026-10-01',dateEvidence:'Recorded date',status:'Done'}]}]};
 const answer=recordAnswer({recordQuery:{kind:'vehicle_history'},report});
 assert.match(answer.text,/42/);
 assert.match(JSON.stringify(answer.rows),/2026-11-01.*Archive.*2026-10-01.*Recorded date/);
});

test('archive-only history preserves whether a date was recorded or verified',()=>{
 const report={title:'History for unit 42',tables:[{title:'Archive',columns:['record','completed','dateEvidence','status'].map(id=>({id,label:id})),rows:[{record:'R21',completed:'2026-10-01',dateEvidence:'Recorded date',status:'Done'}]}]};
 const answer=recordAnswer({recordQuery:{kind:'vehicle_history'},report});
 assert.match(JSON.stringify(answer.rows),/Recorded date/);
 assert.match(JSON.stringify(answer.rows),/Archive/);
});

test('record previews trim storage zeros, retain exact digits and flag non-current entries', () => {
  const preview = (kind, row) => recordAnswer({recordQuery:{kind},report:{tables:[{
    columns:Object.keys(row).filter(id=>id!=='currency').map(id=>({id,label:id,format:id==='total'?'money':undefined})),
    rows:[row]
  }]}});
  const fill = preview('fill',{part:'Oil',vehicle:'Truck',quantity:'2.750',unit:'gal',status:'Voided'});
  assert.match(fill.text,/2\.75 gal/);
  assert.match(fill.text,/Voided/);
  const estimate = preview('estimate',{number:'E1',customer:'A',status:'Voided',total:'560.4000',currency:'USD'});
  assert.match(estimate.text,/560\.40 USD/);
  assert.match(estimate.text,/Voided/);
  assert.match(preview('invoice',{total:'560.4091',currency:'USD'}).text,/560\.4091 USD/);
  assert.match(preview('invoice',{total:'560.4000',currency:'KWD'}).text,/560\.400 KWD/);
  assert.match(preview('stock_task',{quantity:'3.000',unit:'ea'}).text,/3 ea/);
});

function preview(kind, rows, options={}) {
  const columns=Object.keys(rows[0]).filter(id=>id!=='currency' && id!=='href').map(id=>({
    id,label:id,format:['amount','total'].includes(id)?'money':undefined
  }));
  return recordAnswer({recordQuery:{kind,mode:'list'},report:{title:kind,tables:[{columns,rows}],...options}});
}
test('ordered amounts appear for every purchase together with supplier, date, status and total',()=>{
  const rows=['494','176','1998'].map((total,i)=>({number:'PO'+i,supplier:'Shop',status:i?'Received':'Ordered',created:'2026-12-06',total,currency:'USD',href:'/po/'+i}));
  const a=preview('purchase',rows);
  assert.match(a.text,/2,668\.00 USD/);
  assert.deepEqual(a.rows[0],['PO0','Shop','Ordered','2026-12-06','494.00 USD']);
  assert.deepEqual(a.targets,rows.map(row=>row.href));
  const all=preview('purchase',rows,{purchaseSummary:{count:20,byCurrency:[{currency:'USD',total:'3099',count:20,excludedCount:0,unknownCount:0}]},notices:['Showing the first 10 matching records.']});
  assert.match(all.text,/3,099\.00 USD/);
  assert.match(all.text,/20/);
  assert.doesNotMatch(all.text,/2,668/);
});
test('separate exact totals, incomplete prices and excluded orders remain visible',()=>{
  const rows=[['0.10','USD'],['0.20','USD'],['123.456','CAD'],[null,'USD'],['0','JPY'],['9','USD','Cancelled'],['99','USD','Draft']].map(([total,currency,status='Ordered'],i)=>({number:'P'+i,status,total,currency}));
  const a=preview('purchase',rows);
  assert.match(a.text,/0\.30 USD/);assert.match(a.text,/123\.456 CAD/);assert.match(a.text,/0 JPY/);
  assert.match(a.text,/known|subtotal/i);
  assert.match(a.warnings.join(' '),/2.*excluded/i);
  assert.match(a.warnings.join(' '),/1.*missing/i);
  assert.match(a.rows[3].join(' '),/unknown/i);
  assert.doesNotMatch(a.text,/108/);
  const old=preview('purchase',[{number:'Old',status:'Received'}]);
  assert.match(old.warnings.join(' '),/ask again/i);
});
test('document totals, payment adjustments and filtered pages are accurately qualified',()=>{
  const money={currency:'USD'};
  const docs=[{number:'A',status:'Issued',total:'23',...money},{number:'B',status:'Voided',total:'4',...money}];
  for (const kind of ['estimate','invoice']) {
    const a=preview(kind,docs); assert.match(a.text,/23\.00 USD/);assert.doesNotMatch(a.text,/27/);
    assert.match(a.rows[1].join(' '),/Voided/);
  }
  const payments=['Receipt','Refund','Reversal'].map((kind,i)=>({number:'I',kind,amount:['30','3','2'][i],...money}));
  assert.match(preview('payment',payments).text,/net.*25\.00 USD/i);
  const partial=preview('payment',payments,{notices:['Showing the first 10 matching records.']});
  assert.match(partial.text,/shown|listed/i);
  assert.match(preview('supplier_invoice',[{number:'S1',status:'Reviewed',total:'12.50',...money},{number:'S2',status:'Pending',total:null}]).text,/12\.50 USD/);
});
test('operational lists surface inspection outcomes, task action, receipt lines and confirmed fill quantities',()=>{
 const task=preview('stock_task',[{part:'Filter',kind:'Transfer',status:'Received',quantity:'3',unit:'ea'}]);
 assert.match(task.text,/Transfer/);assert.match(task.text,/3 ea/);
 const inspection=preview('inspection',[{number:'I',unit:'T1',status:'Completed',result:'Failed'}]);
 assert.match(inspection.text,/Failed/);
 const receipt=preview('receipt',[{reference:'A',source:'Direct',status:'Posted',lines:3,posted:'2026-12-01'}]);
 assert.match(receipt.text,/3/);assert.match(receipt.text,/2026-12-01/);
 const fills=['Confirmed','Voided','Confirmed'].map((status,i)=>({part:'Oil',vehicle:'Truck',quantity:['2','100','1.5'][i],unit:'gal',status}));
 const a=preview('fill',fills);
 assert.match(a.text,/3\.5 gal/);assert.match(a.rows[1].join(' '),/Voided/);
});

test('payment summaries are limited to listed entries even for earlier saved notices',()=>{
 const rows=['Receipt','Refund'].map((kind,i)=>({number:'INV',kind,amount:i?'10':'50',currency:'USD'}));
 const old='Receipt, refund and reversal entries are shown separately with positive recorded amounts. Refunds and reversals reduce collections; this list is not a sum of money received.';
 const a=preview('payment',rows,{notices:[old]});
 assert.match(a.text,/Net of listed entries.*40\.00 USD/);
 assert.match(a.warnings.join(' '),/unconfirmed/i);
 assert.doesNotMatch(a.warnings.join(' '),/not a sum/i);
});

test('monthly purchase summary leads with the total and uses a compact shop calendar range',()=>{
 const answer=recordAnswer({recordQuery:{kind:'purchase',filters:{period:{from:'2026-12-01',to:'2026-12-22'}}},
  report:{title:'Purchase orders',tables:[{columns:[{id:'number'},{id:'total',format:'money'}],
   rows:['494','176','1998'].map((total,i)=>({number:'P'+i,total,currency:'USD',status:'Ordered'}))}]}});
 assert.match(answer.text,/^2,668\.00 USD ordered · 3 orders · Dec 1–22, 2026$/);
});
