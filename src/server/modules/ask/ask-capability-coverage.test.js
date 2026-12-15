import test from 'node:test';
import assert from 'node:assert/strict';
import { ASK_CAPABILITIES } from './ask-analytics.service.js';
import { executeAskQuestion } from './ask-service.js';

test('fill and full repair questions reach validated source planning instead of obsolete unavailable guards', async () => {
  for (const text of ['How many times were trucks filled with DEF last month?', 'Which trucks cost the most to repair, including internal labor and outside vendors?']) {
    let interpreted = false;
    await assert.rejects(executeAskQuestion({ text }, null, { interpret: async () => { interpreted = true; throw new Error('validated interpretation reached'); }, pool: { connect: () => assert.fail('unexpected early database call') } }), /validated interpretation reached/);
    assert.equal(interpreted, true);
  }
});

test('registry distinguishes explicit fills, actual usage, repair components, invoice charges and archive quantities', () => {
  for (const metric of ['fill_events', 'fill_quantity', 'consumed_quantity', 'consumed_jobs', 'repair_cost_coverage', 'repair_total_cost', 'repair_known_parts_cost', 'repair_known_labor_cost', 'repair_known_vendor_cost', 'actual_labor_minutes', 'invoice_charges', 'odoo_service_order_count', 'odoo_listed_part_quantity']) assert.ok(Object.hasOwn(ASK_CAPABILITIES, metric), metric);
  assert.ok(ASK_CAPABILITIES.invoice_charges.dimensions.includes('vehicle'));
  assert.match(ASK_CAPABILITIES.fill_events.source, /Explicit/);
  assert.match(ASK_CAPABILITIES.odoo_listed_part_quantity.label, /listed/);
});

const noGuess = { interpret: async () => assert.fail('provider cannot supply missing dates or unsupported calculations') };

test('low stock and overdue clarify which rule to apply and keep context for AI', async () => {
  for (const [text, rule, reply] of [
    ['Which parts are low on stock?', /saved minimum/i, '4'],
    ['List low-stock parts', /available stock/i, 'saved minimums'],
    ['Which invoices are overdue?', /recorded invoice terms/i, 'Net 30'],
    ['Show past-due invoices', /fallback/i, 'recorded terms'],
  ]) {
    const latest = await executeAskQuestion({ text }, null, noGuess);
    assert.equal(latest.type, 'clarification');
    assert.match(latest.text, rule);
    assert.deepEqual(latest.sources, []);
    await assert.rejects(executeAskQuestion({ text:reply, input_context:{ latest } }, null, {
      interpret: async ({clarificationContext}) => {
        assert.equal(clarificationContext.originalQuestion, text);
        assert.equal(clarificationContext.exchanges[0].answer, reply);
        throw Error('planner reached');
      },
    }), /planner reached/);
  }
});

test('stock thresholds and overdue terms must match user input exactly', async () => {
  const { attentionRequest } = await import('./ask-attention-request.js');
  for (const [input, expected] of [
    ['Inventory report — show low stock using saved minimums', {metric:'low_stock'}],
    ['Invoice report — show overdue invoices using recorded terms', {metric:'overdue_invoices'}],
    ['show low stock at or below 4.125', {metric:'low_stock',threshold:4.125}],
    ['show low stock at or below 0', {metric:'low_stock',threshold:0}],
    ['show overdue invoices with Net 30', {metric:'overdue_invoices',netDays:30}],
  ]) assert.deepEqual(attentionRequest(input).options, expected);
  for (const input of ['low stock at or below -2','low stock at or below 4.1234','overdue invoices Net 3651','low stock under 4','overdue invoices Net 1.5']) {
    assert.ok(attentionRequest(input).response, input);
  }
});

test('undated archive requests ask for the period and carry the chosen measure into the reply', async () => {
  for (const text of [
    'Service history report — show Odoo service order count by day',
    'Service history report — show Odoo listed part quantity by part',
    'How many Odoo service orders are there?',
    'Show Odoo parts listed by vehicle',
  ]) {
    const latest = await executeAskQuestion({ text }, null, noGuess);
    assert.equal(latest.type, 'clarification');
    assert.match(latest.text, /date range.*Odoo/i);
    const answer = await executeAskQuestion({ text: 'December 2026', input_context: { latest } }, null, {
      interpret: async ({ clarificationContext }) => {
        assert.equal(clarificationContext.originalQuestion, text);
        assert.deepEqual(clarificationContext.exchanges, [{ question: latest.text, answer: 'December 2026' }]);
        return { clarification: 'Confirm range?' };
      },
    });
    assert.equal(answer.text, 'Confirm range?');
  }
});

test('explicit periods and selected ranges still reach the planner for archive reports', async () => {
  for (const run of [
    { text: 'Odoo service order count by day for December 2026' },
    { text: 'Odoo listed part quantity by part last month' },
    { text: 'Odoo service order count by day', period: { from: '2026-12-01', to: '2026-12-31' } },
    { text: 'Which inspections are overdue?' },
    { text: 'Which parts have the lowest stock on hand?' },
  ]) {
    const result = await executeAskQuestion(run, null, { interpret: async () => ({ clarification: 'Planner reached?' }) });
    assert.equal(result.text, 'Planner reached?');
  }
});

test('attention replies retain the operator rule while choosing a shop and allow changing topics', async () => {
  const { attentionRequest } = await import('./ask-attention-request.js');
  for (const [text, answer, options] of [
    ['Low stock', '4.25', {metric:'low_stock',threshold:4.25}],
    ['Overdue invoices', '30 days', {metric:'overdue_invoices',netDays:30}],
  ]) {
    const latest = attentionRequest(text).response;
    const shop = attentionRequest(answer, latest).askShop();
    assert.deepEqual(attentionRequest('Chino', shop).options, options);
    assert.equal(attentionRequest('Workorder report by day', latest), null);
  }
});

test('AI receives validated snapshot settings and cannot replace them with a different measure', async () => {
  for (const [text, options] of [
    ['Inventory report — show low stock using saved minimums',{metric:'low_stock'}],
    ['Invoice report — show overdue invoices with Net 30',{metric:'overdue_invoices',netDays:30}],
  ]) {
    const result=await executeAskQuestion({text},null,{interpret: async ({attention})=>{
      assert.deepEqual(attention,options);
      return {metrics:['workorder_count'],groupBy:[],entitySearch:[]};
    }});
    assert.equal(result.type,'unavailable');
  }
});

test('the suggested recorded invoice terms reply continues overdue invoices without switching topics', async () => {
  const { attentionRequest } = await import('./ask-attention-request.js');
  const latest = attentionRequest('Which invoices are overdue?').response;
  for (const text of ['Use recorded invoice terms only', 'recorded invoice terms', 'Use invoice terms please']) {
    assert.deepEqual(attentionRequest(text, latest)?.options, {metric:'overdue_invoices'});
  }
  assert.equal(attentionRequest('Show invoice charges instead', latest), null);
});
