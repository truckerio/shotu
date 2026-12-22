import { test } from 'node:test';
import assert from 'node:assert/strict';
import { executeAskFinancialPlan } from './ask-financial.service.js';
const co='11111111-1111-4111-8111-111111111111', yard='22222222-2222-4222-8222-222222222222';
const scope={companyId:co,locationIds:[yard]}, plan={metric:'outstanding_balance',groupBy:['yard'],filters:{},period:{from:'2026-12-01',to:'2026-12-31'},timezone:'UTC'};
const authorized={companyId:co,company:{name:'QA'},locations:[{id:yard,name:'QA yard'}]};
const stub=rows=>({client:{query:async()=>({rows})},authorizeScope:async()=>authorized,authorizeModule:async()=>{}});
test('balance rounds each issued total as canonical payments do and treats unknown history as unknown',async()=>{
 const rows=[{id:'a',currency:'USD',total_amount:'10.0050',received:'4.00',confirmed:true,day:'2026-12-01'},{id:'b',currency:'USD',total_amount:'5.00',received:'0',confirmed:false,day:'2026-12-02'}];
 const result=await executeAskFinancialPlan(plan,scope,{},stub(rows));
 assert.ok(result.tables[0].columns.some(c=>c.id==='unknownCount'));
 assert.equal(result.tables[0].rows[0].value,null);assert.equal(result.tables[0].rows[0].unknownCount,'1');
 const known=await executeAskFinancialPlan(plan,scope,{},stub(rows.slice(0,1)));assert.equal(known.tables[0].rows[0].value,'6.01');
});
test('unsupported grouping and filters cannot reach a query',async()=>{
 const deps=stub([]);deps.client.query=()=>{throw Error('unexpected query')};
 assert.equal((await executeAskFinancialPlan({...plan,groupBy:['supplier']},scope,{},deps)).type,'unavailable');
 assert.equal((await executeAskFinancialPlan({...plan,filters:{supplierId:co}},scope,{},deps)).type,'unavailable');
});
test('issued vehicle identity groups equal display labels separately and preserves unassigned invoices', async () => {
 const records=[
   {id:'a',asset_id:co,vehicle:'Truck 5',currency:'USD',total_amount:'10',confirmed:true},
   {id:'b',asset_id:yard,vehicle:'Truck 5',currency:'USD',total_amount:'20',confirmed:true},
   {id:'c',asset_id:null,vehicle:null,currency:'USD',total_amount:'5',confirmed:true},
 ];
 const result=await executeAskFinancialPlan({...plan,metric:'invoice_charges',groupBy:['vehicle']},scope,{},stub(records));
 assert.deepEqual(result.tables?.[0].rows.map(row=>[row.vehicleId,row.vehicle,row.value]), [[co,'Truck 5','10.00'],[yard,'Truck 5','20.00'],[null,'Unassigned','5.00']]);
});
test('unconfirmed opening history prevents a misleading payment total',async()=>{
 const result=await executeAskFinancialPlan({...plan,metric:'payment_collected'},scope,{},stub([{count:'1'}]));
 assert.equal(result.type,'unavailable');assert.match(result.text,/unconfirmed/);
});

test('SQL respects invoice revisions, document payments, currencies and unknown opening history', { skip: !process.env.ASK_FINANCIAL_TEST_DB_CONFIG }, async()=>{
 const { readFile }=await import('node:fs/promises'); const { default: pg }=await import('pg');
 const config=JSON.parse(await readFile(process.env.ASK_FINANCIAL_TEST_DB_CONFIG,'utf8'));
 const database=new URL(config.DATABASE_URL);
 assert.ok(['127.0.0.1','localhost','[::1]'].includes(database.hostname) && /^\/ask_build_test_[a-f0-9]{32}$/.test(database.pathname), 'Only a disposable local Ask database is allowed');
 const client=new pg.Client({connectionString:config.DATABASE_URL}); await client.connect();
 try {
  await client.query('begin');
  await client.query(`create temporary table customer_documents(id uuid,company_id uuid,location_id uuid,document_type text,document_number text);
   create temporary table customer_document_revisions(id uuid,company_id uuid,document_id uuid,revision_number integer,issued_at timestamptz,currency text,total_amount numeric,recipient_snapshot jsonb,snapshot jsonb default '{}');
   create temporary table customer_document_events(company_id uuid,revision_id uuid,event_type text);
   create temporary table customer_invoice_payment_events(company_id uuid,document_id uuid,kind text,amount numeric,occurred_on date,id uuid default gen_random_uuid());`);
  const ids=['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','cccccccc-cccc-4ccc-8ccc-cccccccccccc','dddddddd-dddd-4ddd-8ddd-dddddddddddd','eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee','ffffffff-ffff-4fff-8fff-ffffffffffff'];
  await client.query(`insert into customer_documents values ($1,$4,$5,'invoice','INV-A'),($2,$4,$5,'invoice','INV-B'),($3,$4,$5,'invoice','INV-C')`,[ids[0],ids[1],ids[2],co,yard]);
  await client.query(`insert into customer_document_revisions(id,company_id,document_id,revision_number,issued_at,currency,total_amount,recipient_snapshot) values
    ($1,$7,$5,1,'2026-12-01Z','USD',100,'{"name":"QA A"}'),
    ($2,$7,$5,2,'2026-12-02Z','USD',120,'{"name":"QA A"}'),
    ($3,$7,$6,1,'2026-12-03Z','USD',50,'{"name":"QA B"}'),
    ($4,$7,$8,1,'2026-12-04Z','USD',999,'{"name":"Voided"}')`,[ids[3],ids[4],ids[5],'12345678-1111-4111-8111-111111111111',ids[0],ids[1],co,ids[2]]);
  await client.query(`insert into customer_document_events values ($1,$2,'issued'),($1,$2,'superseded'),($1,$3,'issued'),($1,$4,'issued'),($1,$5,'issued'),($1,$5,'voided')`,[co,ids[3],ids[4],ids[5],'12345678-1111-4111-8111-111111111111']);
  await client.query(`insert into customer_invoice_payment_events values ($1,$2,'tracking_started',0,null),($1,$2,'receipt',30,'2026-12-05'),($1,$2,'refund',5,'2026-12-06')`,[co,ids[0]]);
  const deps={client,authorizeScope:async()=>authorized,authorizeModule:async()=>{}};
  const invoices=await executeAskFinancialPlan({...plan,metric:'invoice_charges'},scope,{},deps);assert.equal(invoices.tables[0].rows[0].value,'170.00');
  assert.deepEqual(invoices.recordLinks.map(x=>[x.label,x.target.id]),[['INV-A',ids[4]],['INV-B',ids[5]]]);
  const balances=await executeAskFinancialPlan(plan,scope,{},deps);assert.equal(balances.tables[0].rows[0].value,null);assert.equal(balances.tables[0].rows[0].unknownCount,'1');
  const payment=await executeAskFinancialPlan({...plan,metric:'payment_collected'},scope,{},deps);assert.deepEqual(payment.recordLinks.filter(x=>x.target).map(x=>x.target.id),[ids[4]]);assert.equal(payment.comparisonCoverage,'partial');
  const receipt=(await client.query("select id from customer_invoice_payment_events where kind='receipt'")).rows[0];
  assert.deepEqual(payment.recordLinks.filter(x=>x.href).map(x=>x.href),[
    '/api/customer-documents/revisions/'+ids[4]+'/payments/export?receiptId='+receipt.id,
    '/api/customer-documents/revisions/'+ids[4]+'/payments/export',
  ]);
  assert.equal(payment.metrics[0].value,'25.00');
  assert.equal(payment.metrics[0].valueStatus,'partial');
  assert.match(payment.notices[0],/1 invoice has unconfirmed/);
  assert.equal(payment.tables[0].overview.find(f=>f.label==='Invoices without a customer link').name,'1');
  await client.query(`insert into customer_invoice_payment_events values ($1,$2,'opening_confirmed',0,null)`,[co,ids[1]]);
  const known=await executeAskFinancialPlan(plan,scope,{},deps);assert.equal(known.tables[0].rows[0].value,'145.00');
  const collected=await executeAskFinancialPlan({...plan,metric:'payment_collected'},scope,{},deps);assert.equal(collected.tables[0].rows[0].value,'25.00');assert.equal(collected.comparisonCoverage,undefined);
  await client.query(`insert into customer_documents values ($1,$2,$3,'invoice'),($4,$5,$3,'invoice')`,['44444444-4444-4444-8444-444444444444',co,yard,'55555555-5555-4555-8555-555555555555','66666666-6666-4666-8666-666666666666']);
  await client.query(`insert into customer_document_revisions(id,company_id,document_id,revision_number,issued_at,currency,total_amount,recipient_snapshot) values ($1,$3,$5,1,'2026-12-05Z','EUR',20,'{"name":"EUR"}'),($2,$4,$6,1,'2026-12-05Z','USD',10000,'{"name":"Other company"}')`,['77777777-7777-4777-8777-777777777777','88888888-8888-4888-8888-888888888888',co,'66666666-6666-4666-8666-666666666666','44444444-4444-4444-8444-444444444444','55555555-5555-4555-8555-555555555555']);
  await client.query(`insert into customer_document_events values ($1,$2,'issued'),($3,$4,'issued')`,[co,'77777777-7777-4777-8777-777777777777','66666666-6666-4666-8666-666666666666','88888888-8888-4888-8888-888888888888']);
  const mixed=await executeAskFinancialPlan({...plan,metric:'invoice_charges'},scope,{},deps);
  assert.deepEqual(Object.fromEntries(mixed.tables[0].rows.map(row=>[row.currency,row.value])),{USD:'170.00',EUR:'20.00'});
  await client.query("update customer_document_revisions set snapshot=jsonb_build_object('unit',jsonb_build_object('id',($2::text),'label','Truck 5')) where id=$1",[ids[3],co]);
  await client.query("update customer_document_revisions set snapshot=jsonb_build_object('unit',jsonb_build_object('id',($2::text),'label','Truck 5')) where id=$1",[ids[4],yard]);
  const issuedVehicle={...plan,groupBy:['vehicle'],filters:{vehicleId:yard}};
  const charges=await executeAskFinancialPlan({...issuedVehicle,metric:'invoice_charges'},scope,{},deps);
  assert.deepEqual(charges.tables[0].rows.map(row=>[row.vehicleId,row.value]),[[yard,'120.00']]);
  const byVehicle=await executeAskFinancialPlan({...issuedVehicle,metric:'payment_collected'},scope,{},deps);
  assert.deepEqual(byVehicle.tables[0].rows.map(row=>[row.vehicleId,row.value]),[[yard,'25.00']]);
  const oldVehicle=await executeAskFinancialPlan({...issuedVehicle,metric:'invoice_charges',filters:{vehicleId:co}},scope,{},deps);
  assert.deepEqual(oldVehicle.tables[0].rows,[]);
  await client.query("update customer_document_revisions set issued_at=$2 where id=$1",[ids[4],'2027-01-01T07:30:00Z']);
  await client.query("update customer_document_revisions set issued_at=$2 where id=$1",[ids[5],'2027-01-01T08:30:00Z']);
  await client.query("insert into customer_invoice_payment_events values($1,$2,'receipt',7,'2027-01-02')",[co,ids[0]]);
  const calendar={...plan,currency:'USD',timezone:'America/Los_Angeles',period:{from:'2026-12-01',to:'2027-01-02'},groupBy:['month']};
  const monthly=await executeAskFinancialPlan({...calendar,metric:'invoice_charges'},scope,{},deps);
  assert.deepEqual(monthly.tables[0].rows.map(row=>[row.month,row.value]),[['2026-12-01','120.00'],['2027-01-01','50.00']]);
  const weekly=await executeAskFinancialPlan({...calendar,metric:'invoice_charges',groupBy:['week']},scope,{},deps);
  assert.deepEqual(weekly.tables[0].rows.map(row=>[row.week,row.value]),[['2026-12-28','170.00']]);
  const paymentMonths=await executeAskFinancialPlan({...calendar,metric:'payment_collected'},scope,{},deps);
  assert.deepEqual(paymentMonths.tables[0].rows.map(row=>[row.month,row.value]),[['2026-12-01','25.00'],['2027-01-01','7.00']],'Payments group by their recorded dates, independent of invoice issue dates');



 } finally { await client.query('rollback'); await client.end(); }
});

test('financial reports group local invoice and payment days into calendar weeks and months', async () => {
 const records=[
  {id:'a',currency:'USD',total_amount:'10',confirmed:true,day:'2026-12-06'},
  {id:'b',currency:'USD',total_amount:'20',confirmed:true,day:'2026-12-07'},
  {id:'c',currency:'USD',total_amount:'30',confirmed:true,day:'2027-01-01'},
 ];
 const weekly=await executeAskFinancialPlan({...plan,metric:'invoice_charges',groupBy:['week']},scope,{},stub(records));
 assert.deepEqual(weekly.tables?.[0].rows.map(row=>[row.week,row.value]),[['2026-11-30','10.00'],['2026-12-07','20.00'],['2026-12-28','30.00']]);
 const monthly=await executeAskFinancialPlan({...plan,metric:'invoice_charges',groupBy:['month'],period:{from:'2026-12-01',to:'2027-01-01'}},scope,{},stub(records));
 assert.deepEqual(monthly.tables?.[0].rows.map(row=>[row.month,row.value]),[['2026-12-01','30.00'],['2027-01-01','30.00']]);
 assert.deepEqual(monthly.charts[0].points[1].filter.period,{from:'2027-01-01',to:'2027-01-01'});
 const mixed=await executeAskFinancialPlan({...plan,groupBy:['week','month']},scope,{},stub(records));
 assert.equal(mixed.type,'unavailable');
});

test('financial overview counts invoices and linked customers once across the selected scope', async()=>{
 const rows=['a','b'].map(id=>({id,currency:'USD',customer_id:'fleet',total_amount:'20',received:'5',confirmed:true,day:'2026-12-01'}));
 const report=await executeAskFinancialPlan({...plan,groupBy:[]},scope,{},stub(rows));
 assert.deepEqual(report.tables[0].overview,[{label:'Invoices',name:'2'},{label:'Linked customers',name:'1'}]);
});

test('payments retain confirmed activity, separate same-name invoices and count each unlinked invoice once',async()=>{
 const event={currency:'USD',confirmed:true,customer:'Fleet',day:'2026-12-01'};
 const deps=stub([]);
 deps.client.query=async sql=>({rows:sql.includes('count(*)')?[{count:'2'}]:[
  {...event,id:'a',amount:'300.25'},
  {...event,id:'a',amount:'-10',day:'2026-12-02'},
  {...event,id:'b',amount:'250'},
  {...event,id:'c',customer_id:co,amount:'10'},
  {...event,id:'d',confirmed:false,amount:'99'},
 ]});
 const report=await executeAskFinancialPlan({...plan,metric:'payment_collected',groupBy:['customer']},scope,{},deps);
 assert.equal(report.metrics?.[0].value,'550.25');
 assert.ok(!report.tables[0].columns.some(c=>c.id==='unknownCount'));
 assert.equal(report.comparisonCoverage,'partial');
 assert.match(report.notices[0],/2 invoices have unconfirmed/);
 assert.deepEqual(report.tables[0].rows.map(r=>r.value),['290.25','250.00','10.00']);
 assert.deepEqual(report.tables[0].overview,[{label:'Invoices',name:'3'},{label:'Linked customers',name:'1'},{label:'Invoices without a customer link',name:'2'}]);
});
