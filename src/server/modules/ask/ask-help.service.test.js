import test from 'node:test';
import assert from 'node:assert/strict';
import { answerAppHelp } from './ask-help.service.js';
import { executeAskQuestion } from './ask-service.js';

test('answers a supported workflow with cited app destinations without a provider', () => {
  const result = answerAppHelp('How do I make an invoice from a workorder?');
  assert.equal(result.type, 'answer');
  assert.ok(result.text.includes('workorder'));
  assert.ok(result.sources.length > 0);
});

test('does not claim uncertain or unrelated questions are app help', () => {
  assert.equal(answerAppHelp('What is my total revenue?'), null);
  assert.equal(answerAppHelp('Delete all invoices'), null);
});
test('answers common app workflows without invoking a provider', () => {
  for (const question of ['How do I handle estimate approvals?', 'How do I use a service preset?', 'Where do I change tax settings?', 'How do I record an invoice payment?', 'How do I receive a purchase order?', 'How do I count stock?', 'How do I transfer stock?', 'How do I set up planned service?', 'Where can I find the source of report purchases?', 'How do I add parts and labor?']) {
    const result=answerAppHelp(question); assert.equal(result?.type,'answer',question); assert.ok(result.sources.length,question);
  }
});
test('quantity questions are data requests, not app instructions',()=>{
 assert.equal(answerAppHelp('How many parts used in workorders last month?'),null);
 assert.equal(answerAppHelp('How much stock is available?'),null);
 assert.equal(answerAppHelp('How many parts did I add to a workorder?'),null);
});
test('unsupported explicit app instructions return a grounded limitation',()=>{
 const result=answerAppHelp('How do I configure a telematics integration?');
 assert.equal(result?.type,'unavailable');
 assert.match(result.text,/not available/i);
 assert.deepEqual(result.sources,[]);
});

test('verified help topics answer paraphrases without accepting directions from the provider',()=>{
 const verified=answerAppHelp('Where is the place to do the fluid thing?',{classified:true,topic:'record_fill'});
 assert.match(verified.text,/Record fill/);
 assert.match(verified.sources[0].href,/inventorySection=stock/);
 const unknown=answerAppHelp('Can I run a migration from the dashboard?',{classified:true,topic:'made_up'});
 assert.equal(unknown.type,'unavailable');
 assert.deepEqual(unknown.sources,[]);
});

const companyId='11111111-1111-4111-8111-111111111111';
const locationId='22222222-2222-4222-8222-222222222222';
const context={actor:{id:'office',role:'office'},sessionMode:'standard',companyIds:new Set([companyId]),
 companyRoles:new Map([[companyId,'office']]),locationIds:new Set([locationId])};

test('known process questions remain available while the provider is offline',async()=>{
 for (const [text,expected] of [
  ['How do approvals work for estimates?',/approval-free flow/],
  ['How does receiving work for a purchase order?',/review the delivery quantities/],
 ]) {
  const result=await executeAskQuestion({text,companyId,locationIds:[locationId]},context,{
   interpret:()=>assert.fail('verified process questions should never invoke the provider'),
  });
  assert.equal(result.type,'answer',text);
  assert.match(result.text,expected);
 }
});

test('comparison questions and unknown processes still reach the typed interpreter',async()=>{
 for (const text of [
  'How do purchases compare across shops?',
  'How does comparing purchases across shops work?',
  'How does the new payroll integration work?',
 ]) {
  const result=await executeAskQuestion({text,companyId,locationIds:[locationId]},context,{
   interpret:async input=>{
    assert.equal(input.question,text);
    return {intent:'report',clarification:'Which shops should I use?'};
   },
  });
  assert.equal(result.text,'Which shops should I use?',text);
 }
});
