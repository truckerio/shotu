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
