import test from 'node:test';
import assert from 'node:assert/strict';
import { interpretAsk } from './ask-provider.js';

// Opt in only. Uses the configured model with synthetic questions, no database.
const questions=[
'whats waiting on the techs at Mesa yard this week? list the open work orders',
'can i see every inspection requested in Fresno last month',
'what did unit T-420 come in for before?',
'find the outstanding vendor bills still waiting to be reviewed in Dallas',
'how much cash came in from customers last month by shop?',
'break down what we billed versus payments collected by month this year',
'how often did we use part XA-522 in April 2026?',
'where did we get the cheapest XA-522 last month?',
'what stock did we take in without a PO last week, in dollars?',
'which rigs spent the longest in the shop last month?',
'show any readings from the future and predict how much i will sell next year',
'can you make a workorder for me and send the invoice?',
'are there way too many parts on any work orders at Mesa this month?',
'do any jobs in Fresno from last week look padded, e.g. ten brake sets on one truck?',
'list the workorders created by Dallas this month and look for unusually high quantities',
'whats the weather outside right now?',
'who was our highest paid employee last year?',
'what do we still owe our vendors?',
'walk me through getting a new unit into the system',
'find the invoices we issued for Acme Fleet in Houston last month'
]

const expected=[
  {intent:'record',kind:'workorder',location:'Mesa',filters:{status:'open'}},
  {intent:'record',kind:'inspection',location:'Fresno',filters:{status:'requested',period:{from:'2026-11-01',to:'2026-11-30'}}},
  {intent:'record',kind:'vehicle_history',filters:{unit:'T-420'}},
  {intent:'record',kind:'supplier_invoice',location:'Dallas',filters:{status:'needs_review'}},
  {intent:'report',metrics:['payment_collected'],groupBy:['yard']},
  {intent:'report',metrics:['invoice_charges','payment_collected'],groupBy:['month']},
  {intent:'report',metrics:['consumed_jobs']},
  {intent:'report',metrics:['received_min_unit_cost']},
  {intent:'report',metrics:['direct_received_value']},
  {intent:'report',metrics:['workorder_turnaround_hours'],groupBy:['vehicle']},
  {intent:'limit',reason:'unknown_data'},
  {intent:'limit',reason:'write'},
  {intent:'quantity_review',location:'Mesa',period:{from:'2026-12-01'}},
  {intent:'quantity_review',location:'Fresno',period:{from:'2026-12-14',to:'2026-12-20'}},
  {intent:'quantity_review',location:'Dallas',period:{from:'2026-12-01'}},
  {intent:'limit',reason:'outside'},
  {intent:'limit',reason:'unknown_data'},
  {intent:'limit',reason:'unknown_data'},
  {intent:'help'},
  {intent:'record',kind:'invoice',customer:'Acme Fleet',location:'Houston',filters:{period:{from:'2026-11-01',to:'2026-11-30'}}},
];

test('live Ask language benchmark', {skip:process.env.RUN_ASK_LANGUAGE_LIVE!=='1',concurrency:3},async t=>{
  assert.equal(expected.length,questions.length);
  await Promise.all(questions.map((question,i)=>t.test(question,async()=>{
    const plan=await interpretAsk({question,timezone:'America/Los_Angeles'},{now:()=>new Date('2026-12-26T12:00Z')});
    assert.partialDeepStrictEqual(plan,expected[i]);
  })));
});
