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
