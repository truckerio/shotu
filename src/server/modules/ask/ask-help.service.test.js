import test from 'node:test';
import assert from 'node:assert/strict';
import { answerAppHelp } from './ask-help.service.js';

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
  for (const question of ['How do approvals work for estimates?', 'How do I use a service preset?', 'Where do I change tax settings?', 'How do I record an invoice payment?', 'How do I receive a purchase order?', 'How do I count stock?', 'How do I transfer stock?', 'How do I set up planned service?', 'Where do report purchases come from?', 'How do I add parts and labor?']) {
    const result=answerAppHelp(question); assert.equal(result?.type,'answer',question); assert.ok(result.sources.length,question);
  }
});
test('quantity questions are data requests, not app instructions',()=>{
 assert.equal(answerAppHelp('How many parts used in workorders last month?'),null);
 assert.equal(answerAppHelp('How much stock is available?'),null);
 assert.equal(answerAppHelp('How many parts did I add to a workorder?'),null);
});
