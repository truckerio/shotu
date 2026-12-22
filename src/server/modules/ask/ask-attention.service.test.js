import test from 'node:test';
import assert from 'node:assert/strict';
import { executeAttentionReport } from './ask-attention.service.js';

const authorized = { companyId: 'co', company: {name:'QA'}, locations:[{id:'yard', name:'Chino'}] };
const asOf = new Date('2026-12-16T00:30:00Z'); // Still Dec 15 in Chino.
const run = (params, client) => executeAttentionReport({timezone:'America/Los_Angeles', ...params}, authorized, client, asOf);
const invoice = {id:'a', invoice:'001', customer:'QA', issued:'2026-11-14', terms:'Net 30', currency:'USD', confirmed:true, total_amount:'100.0050', received:'25.00'};
const metric = (report, key) => report.metrics.find(m => m.id === key)?.value;

test('past due uses confirmed current balances and local calendar days with separate currencies', async () => {
  const records = [
    invoice,
    {...invoice,id:'b',issued:'2026-11-15'}, // Due today.
    {...invoice,id:'c',confirmed:false},
    {...invoice,id:'d',terms:'Due on receipt',currency:'CAD'},
    {...invoice,id:'e',terms:'Due 2026-02-30'},
    {...invoice,id:'f',received:'101'},
    {...invoice,id:'g',terms:'Payment by arrangement'},
    {...invoice,id:'h',terms:'Due 2026-12-10',received:'100.01'},
  ];
  const report = await run({metric:'overdue_invoices'}, {query:async()=>({rows:records})});
  assert.deepEqual(report.tables[0].rows.map(r=>[r.id,r.due,r.daysLate,r.value]),[
    ['d','2026-11-14','31','75.01'],['a','2026-12-14','1','75.01'],
  ]);
  assert.equal(metric(report,'overdue_invoices:USD'),'75.01');
  assert.equal(metric(report,'overdue_invoices:CAD'),'75.01');
  assert.equal(metric(report,'missingTerms'),'2');
  assert.equal(metric(report,'unconfirmed'),'1');
});

test('fallback terms apply only when no recognized date is available, never substitute a payment history', async () => {
  const records = [{...invoice,terms:''}, {...invoice,id:'b',terms:'Net 60'}, {...invoice,id:'c',confirmed:false,terms:''}];
  const report = await run({metric:'overdue_invoices',netDays:0}, {query:async()=>({rows:records})});
  assert.deepEqual(report.tables[0].rows.map(r=>[r.id,r.due]),[['a','2026-11-14']]);
  assert.equal(metric(report,'unconfirmed'),'1');
});

test('stock coverage distinguishes a missing policy from no shortage', async () => {
  const result = await run({metric:'low_stock'}, {query:async()=>({rows:[{id:'p',minimum:null}]})});
  assert.equal(metric(result,'missingRules'),'1');
  assert.equal(result.tables[0].rows.length,0);
});

test('Postgres uses current local inventory, enabled rules, latest valid invoices and net payments within the requested shop', {skip: !process.env.ASK_FINANCIAL_TEST_DB_CONFIG}, async () => {
  const {readFile} = await import('node:fs/promises');
  const {default:pg} = await import('pg');
  const config = JSON.parse(await readFile(process.env.ASK_FINANCIAL_TEST_DB_CONFIG,'utf8'));
  const url = new URL(config.DATABASE_URL);
  assert.ok(['localhost','127.0.0.1','[::1]'].includes(url.hostname) && /^\/ask_build_test_[a-f0-9]{32}$/.test(url.pathname));
  const client = new pg.Client({connectionString:url.href});
  await client.connect();
  try {
    await client.query('begin');
    await client.query(`
      create temporary table parts_catalog(id text, company_id text, part_number text, description text, uom_code text);
      create temporary table inventory_items(id text, company_id text, location_id text, catalog_part_id text, uom_code text, source_provider text, quantity_on_hand numeric, quantity_reserved numeric);
      create temporary table inventory_stocking_policies(company_id text, location_id text, catalog_part_id text, minimum_available numeric, target_quantity numeric, alert_enabled boolean);
      insert into parts_catalog values ('a','co','Filter','Oil filter','ea'), ('b','co','Oil','Oil','gal'), ('c','co','Belt','Belt','ea'), ('d','other','Tire','Tire','ea');
      insert into inventory_items values ('a','co','yard','a','ea','local',5,3), ('b','co','yard','b','gal','local',1.5,0), ('x','co','other','a','ea','local',1,0), ('o','co','yard','c','ea','odoo',10,0);
      insert into inventory_stocking_policies values ('co','yard','a',2,6,true), ('co','yard','b',4,9,false), ('co','yard','c',3,7,true), ('other','yard','d',8,9,true);
      create temporary table customer_documents(id text,company_id text,location_id text,document_type text,document_number text);
      create temporary table customer_document_revisions(id text,company_id text,document_id text,revision_number integer,issued_at timestamptz,currency text,total_amount numeric,recipient_snapshot jsonb,snapshot jsonb);
      create temporary table customer_document_events(company_id text,revision_id text,event_type text);
      create temporary table customer_invoice_payment_events(company_id text,document_id text,kind text,amount numeric);
      insert into customer_documents values ('a','co','yard','invoice','QA-1'), ('b','co','yard','invoice','QA-2'), ('c','co','elsewhere','invoice','QA-3'), ('d','co','yard','invoice','QA-4');
      insert into customer_document_revisions
        select id,company_id,id,1,'2026-11-14Z','USD',250,'{"name":"Customer"}','{"terms":"Due on receipt"}' from customer_documents;
      insert into customer_document_revisions values ('latest','co','a',2,'2026-11-15T02:00:00Z','USD',120,'{"name":"QA"}','{"terms":"Net 30"}');
      insert into customer_document_events select 'co',id,'issued' from customer_document_revisions;
      insert into customer_document_events values ('co','d','voided');
      insert into customer_invoice_payment_events values ('co','a','tracking_started',0), ('co','a','receipt',30), ('co','a','refund',5), ('co','c','tracking_started',0), ('co','d','tracking_started',0);
    `);
    const stock = await run({metric:'low_stock'},client);
    assert.deepEqual(stock.tables[0].rows.map(r=>[r.part,r.value,r.gap,r.target]),[['Belt','0','3','7'],['Filter','2','0','6']]);
    assert.equal(metric(stock,'missingRules'),'1');
    const override = await run({metric:'low_stock',threshold:1.5},client);
    assert.deepEqual(override.tables[0].rows.map(r=>r.part),['Belt','Oil']);
    const overdue = await run({metric:'overdue_invoices'},client);
    assert.deepEqual(overdue.recordLinks.map(x=>x.label),['QA-1']);
    assert.deepEqual(overdue.tables[0].rows[0].target,overdue.recordLinks[0].target);
    assert.deepEqual(overdue.tables[0].rows.map(r=>[r.invoice,r.customer,r.due,r.value]),[['QA-1','QA','2026-12-14','95.00']]);
    assert.equal(metric(overdue,'unconfirmed'),'1');
  } finally {
    await client.query('rollback');
    await client.end();
  }
});
