import test from 'node:test';
import assert from 'node:assert/strict';
import { explicitRecordQuery } from './ask-record-query.js';
import { conversationalRecord } from './ask-conversational-records.js';

const calendar={timezone:'America/Los_Angeles',now:new Date('2027-01-01T04:00:00Z')};
const lists=[
  ['trucks','trucks'], ['trailers','trailers'], ['our customers','customers'],
  ['open jobs','open workorders'], ['active work orders','active workorders'], ['closed workordes last month','closed workorders last month'],
  ['completed inspections this week','completed inspections this week'], ['purchase orders','purchase orders'],
  ['POs last month','purchase orders last month'], ['invoics','invoices'], ['vendor invoices','vendor invoices'],
  ['active vendors','active suppliers'], ['estimates','estimates'], ['payments','payments'],
  ['service plans','service plans'], ['stock tasks','stock tasks'], ['stock receipts','stock receipts'],
  ['fill entries','fill entries'], ['serialized units','serialized units'], ['parts','parts'],
];

test('polite and abbreviated requests produce the same typed lists as standard Ask',()=>{
  for (const [subject,canonical] of lists) {
    const expected=explicitRecordQuery('show '+canonical,calendar);
    assert.equal(expected?.mode,'list',canonical);
    for(const request of ['Can you pull up','Please let me see','I need a list of','Could I get','Show me all','pls list','Can I see','Give me']) {
      const text=request+' '+subject+'?';
      assert.deepEqual(conversationalRecord(text,calendar),expected,text);
    }
  }
});
test('short conversational requests preserve status and exact identifiers',()=>{
  for(const [text,canonical] of [
    ['Please pull up customer "R  R Logistics"','find customer "R  R Logistics"'],
    ['pull up truck #2025','find truck 2025'],
    ['pull up my open jobs','show open workorders'],
    ['Can you show me the work orders that are still open?','show open workorders'],
    ['need a list of trucks','show trucks'],
    ['shwo me the inspections','show inspections'],
    ['Can you look up truck g2025?','find truck g2025'],
    ['Get me PO #TX-102','find PO TX-102'],
    ['Bring up WOrkorder Wo-19 please','find workorder Wo-19'],
    ['Could you pull up part 00Ax-21?','find part 00Ax-21'],
    ['Find me invoice INV-002','find invoice INV-002'],
    ['Can I see the inspections for truck G2025?','show inspections for truck G2025'],
    ['Please pull up service history for truck Tr-02','show service history for truck Tr-02'],
    ['Let me see the customer "A + B Parts"','find customer "A + B Parts"'],
  ]) {
    const expected=explicitRecordQuery(canonical,calendar);
    assert.ok(expected,canonical);
    assert.deepEqual(conversationalRecord(text,calendar),expected,text);
  }
});
test('analyses, unsupported statuses, location filters and write instructions stay out of direct lookup',()=>{
  for(const text of [
    'can i see purchases this month with prices','can i see open workorders from','can I see active jobs in',
    'let me see unpaid invoices','pull up overdue invoices','Get me the parts used in Chino',
    'need the workorders in Phoenix','show all inspections by shop','can I see the top five trucks?',
    'can I see all closed jobs assigned to me','pull up open jobs by yard','show me my workorders and close them',
    'could you pull up truck costs','look up stock below 10','pull up purchases by month',
    'can you pull up unit 12 and cancel it','can I get a breakdown of purchases','show me my invoices with tax',
    'list my orders last quarter','show workorders on 2026-12-01','show invoices 2026',
    'get invoices for customer Chino last quarter','show me service history for truck 22 and truck 23',
    'pull up jobs for truck 123 over $500','let me see workorders in progress by mechanic',
    'can you look up invoices for 2026','please pay invoice INV-10','can I get truck repairs',
    'change part A12','I need to cancel workorder WO-123','get me open issues',
    'can you show me all parts that should be ordered','pull up workorders with unusual parts',
    'could you show me all customer invoices over 30 days','pull up invoices due today',
    'list all workorders for Chino yard this month','please list all my workorders with more than ten brake sets',
    'can you get me all vendor invoices awaiting payment','get suppliers with the most purchases',
  ]) assert.equal(conversationalRecord(text,calendar),null,text);
});
