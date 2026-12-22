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

test('planned service help uses the planning pane instead of adding a labor line', () => {
  const result = answerAppHelp('How do I add planned service from a workorder?');
  assert.equal(result.type, 'answer');
  assert.match(result.text, /Upcoming work.*Plan service/);
  assert.doesNotMatch(result.text, /line-entry picker/);
});

test('payment help wins over the generic workorder invoice topic', () => {
  const result = answerAppHelp('How do I record a payment on a workorder invoice?');
  assert.equal(result.type, 'answer');
  assert.match(result.text, /payment panel.*amount and method/i);
  assert.doesNotMatch(result.text, /preparing the customer invoice/);
});

test('canceling a planned service explains its actual action', () => {
  const result = answerAppHelp('How do I cancel a planned service?');
  assert.equal(result.type, 'answer');
  assert.match(result.text, /Options.*Cancel plan.*reason/);
  assert.doesNotMatch(result.text, /configure the service plan and its interval/);
});

test('verified purchasing, part lifecycle and configuration help names existing controls', () => {
  const cases = [
    ['How do I create a purchase order?', /New purchase order.*Add line.*Save draft/],
    ['How do I record a direct purchase receipt?', /Add inventory.*Receive stock/],
    ['How do I return a part to stock?', /Tasks.*Removed-part custody.*Receive part.*bin/],
    ['How do I repair a removed tire?', /Inventory Tasks.*Start repair.*Complete repair/],
    ['How do I remove a tire from a truck?', /Installed parts.*Remove part.*reason/],
    ['How do I change a part price for a batch?', /Batches.*Edit cost.*Save cost/],
    ['How do I set part compatibility?', /Vehicle compatibility.*configurations/],
    ['How do I create a customer portal link?', /Customer link.*Include truck report.*Copy link/],
    ['How do I configure Samsara?', /Integrations.*Samsara.*Connect.*Test connection.*Sync now/],
    ['Where do I change tax settings?', /ZIP code.*Find tax settings.*Use this setup/],
    ['How do I configure the tax provider?', /no tax-provider credential editor.*deployment administrator/i],
  ];
  for (const [question, expected] of cases) {
    const result = answerAppHelp(question);
    assert.equal(result?.type, 'answer', question);
    assert.match(result.text, expected, question);
    assert.ok(result.sources.some(source => source.href?.startsWith('/?')), question);
  }
});

test('settings help stays restricted to the effective company administrator', async () => {
  const { answerScopedAppHelp } = await import('./ask-help.service.js');
  const scope = { companyId, locationIds: [locationId] };
  const questions = ['How do I configure Samsara?', 'How do I configure the tax provider?', 'Where do I change tax settings?'];
  for (const text of questions) {
    const denied = await answerScopedAppHelp(text, scope, context);
    assert.equal(denied.type, 'unavailable', text);
    assert.match(denied.text, /Admin access/, text);
    assert.deepEqual(denied.sources, [], text);
    const misclassified = await answerScopedAppHelp(text, scope, context, { classified: true, topic: 'workorder_parts' });
    assert.equal(misclassified.type, 'unavailable', text);
    assert.deepEqual(misclassified.sources, [], text);
    const admin = { ...context, actor: { id: 'admin', role: 'admin' }, companyRoles: new Map([[companyId, 'admin']]) };
    const allowed = await answerScopedAppHelp(text, scope, admin);
    assert.equal(allowed.type, 'answer', text);
  }
  const misleadingActor = { ...context, actor: { id: 'admin', role: 'admin' } };
  assert.equal((await answerScopedAppHelp(questions[0], scope, misleadingActor)).type, 'unavailable');
});

test('expanded stock help does not expose office workflows to a mechanic', async () => {
  const { answerScopedAppHelp } = await import('./ask-help.service.js');
  const mechanic = { ...context, actor: { id: 'mechanic', role: 'mechanic' }, companyRoles: new Map([[companyId, 'mechanic']]) };
  for (const text of ['How do I create a purchase order?', 'How do I record a direct purchase receipt?', 'How do I remove a tire from a truck?', 'How do I change a part price for a batch?', 'How do I create a customer portal link?']) {
    const denied = await answerScopedAppHelp(text, { companyId, locationIds: [locationId] }, mechanic);
    assert.equal(denied.type, 'unavailable', text);
    assert.deepEqual(denied.sources, [], text);
  }
});

test('an explicit workflow action takes precedence over a broader provider topic', () => {
  const cancel = answerAppHelp('How do I cancel a planned service?', { classified: true, topic: 'workorder_parts' });
  assert.match(cancel.text, /Cancel plan/);
  const payment = answerAppHelp('How do I record a payment on a workorder invoice?', { classified: true, topic: 'workorder_invoice' });
  assert.match(payment.text, /Record payment/);
});

test('service-plan instructions require workorder editing access in the selected shops', async () => {
  const { answerScopedAppHelp } = await import('./ask-help.service.js');
  const result = await answerScopedAppHelp('How do I cancel a planned service?', { companyId, locationIds: [locationId] }, context, {}, {
    resolveHelpModuleScope: async (_company, requirement) => {
      assert.deepEqual(requirement, { moduleKey: 'workorders', capability: 'write' });
      return { locationIds: [] };
    },
  });
  assert.equal(result.type, 'unavailable');
  assert.match(result.text, /editing access to Workorders/);
  assert.deepEqual(result.sources, []);
});


test('expanded workflow topics do not claim quantities or grouped reports are instructions', () => {
  for (const question of ['How many tires were removed last month?', 'How much did batch prices change by shop?', 'How many direct receipts did each yard post?', 'Show returned parts by yard']) {
    assert.equal(answerAppHelp(question), null, question);
  }
});

test('workorder invoice guidance reaches the final issue action and respects shop access', async () => {
  const run = { text:'How do I make an invoice from a workorder?', companyId, locationIds:[locationId] };
  const ask = locationIds => executeAskQuestion(run, context, {
    resolveHelpModuleScope:async () => ({ locationIds }),
    interpret:() => assert.fail('Known invoice help should not need the provider'),
  });
  const result = await ask([locationId]);
  assert.equal(result.type, 'answer');
  assert.match(result.text, /workorder.*Documents.*Review Invoice.*Issue final Invoice/s);
  assert.match(result.text, /complete/i);
  assert.match(result.text, /access/i);
  const denied = await ask([]);
  assert.equal(denied.type, 'unavailable');
  assert.doesNotMatch(denied.text, /Issue final Invoice/);
});

test('sales forecasts explain the limit and suggest historical charges without guessing', async () => {
  for (const text of ['What will our sales be next year?', 'Forecast revenue for next quarter', 'Show next month’s projected sales']) {
    const result = await executeAskQuestion({ text, companyId, locationIds:[locationId] }, context, {
      interpret:() => assert.fail('An unsupported forecast should not depend on classification'),
    });
    assert.equal(result.type, 'unavailable');
    assert.match(result.text, /cannot forecast/i);
    assert.match(result.text, /Show issued invoice charges by customer last month/i);
    assert.doesNotMatch(result.text, /which screen|\d/);
  }
  assert.equal(answerAppHelp('Show issued invoice charges by customer last month'), null);
  assert.equal(answerAppHelp('What were our sales last year?'), null);
});
