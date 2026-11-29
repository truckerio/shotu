import test from 'node:test';
import assert from 'node:assert/strict';
import { locationTaxStatus, locationTaxHelp, locationTaxPostalCode, locationTaxRateLabel, locationTaxSetupPayload, locationTaxesUrl } from './location-tax-model.js';
test('ZIP prefill extracts location postal data without treating other numbers as ZIP codes', () => {
  assert.equal(locationTaxPostalCode('100 Main St, Test City, CA 90001'),'90001');
  assert.equal(locationTaxPostalCode('100 Main Street, Test City, California 90001-1234, United States'),'90001');
  for (const address of ['',null,'90001','100 Main St','100 Main St, Test City, CA 9000']) assert.equal(locationTaxPostalCode(address),'');
});
test('missing connection stays pending and never claims zero or automatic readiness', () => {
  const setup = { status: 'needs_attention', reason: 'provider_not_configured', mode: 'automatic' };
  assert.equal(locationTaxStatus(setup), 'Needs setup');
  assert.match(locationTaxHelp(setup), /manual tax settings/);
  assert.equal(locationTaxStatus(), 'Needs setup');
  assert.equal(locationTaxStatus({ status: 'ready', mode: 'manual' }), 'Manual tax ready');
});
test('fleet and missing address guidance name the next action', () => {
  assert.equal(locationTaxStatus({ status: 'not_required' }), 'Not needed');
  assert.match(locationTaxHelp({ reason: 'address_required' }), /full shop address/);
  assert.equal(locationTaxHelp({ status: 'not_required' }), '');
});
test('settings navigation retains an exact encoded location', () => {
  const url = new URL(locationTaxesUrl('id&x'), 'http://localhost');
  assert.equal(url.searchParams.get('taxLocation'), 'id&x');
  assert.equal(url.searchParams.get('settingsTab'), 'taxes');
});

test('local fixture results are explicitly labelled test data', () => {
  const setup = { status: 'ready', testMode: true, mode: 'automatic' };
  assert.equal(locationTaxStatus(setup), 'Test tax ready');
  assert.match(locationTaxHelp(setup), /testing only/);
});

test('automatic setup presents the verified location rate without claiming billing readiness', () => {
  assert.equal(locationTaxRateLabel({ mode: 'automatic', taxRate: '8.25', status: 'needs_attention', reason: 'tax_rules_need_review' }), 'Location rate: 8.25%');
  assert.equal(locationTaxRateLabel({ mode: 'automatic', taxRate: '0', status: 'ready' }), 'Location rate: 0%');
  assert.equal(locationTaxRateLabel({ mode: 'automatic', status: 'needs_attention' }), '');
  assert.equal(locationTaxRateLabel({ mode: 'automatic', taxRate: '8.25', status: 'ready', testMode: true }), 'Test rate: 8.25%');
});

test('automatic setup explains actionable lookup and rule review states', () => {
  assert.match(locationTaxHelp({ reason: 'provider_unavailable' }), /retry lookup/i);
  assert.match(locationTaxHelp({ reason: 'address_needs_confirmation' }), /confirm.*address/i);
  assert.match(locationTaxHelp({ reason: 'tax_rules_need_review' }), /repair.*review/i);
  assert.equal(locationTaxHelp({ status: 'ready', mode: 'automatic' }), '');
});

test('expired lookup and unsupported repair policy explain the next step', () => {
  assert.equal(locationTaxHelp({ status: 'needs_attention', reason: 'rate_expired' }), 'Tax rate expired. Retry lookup.');
  assert.match(locationTaxHelp({ status: 'needs_attention', reason: 'tax_rules_need_review', taxRate: '8.25' }), /manual tax settings/i);
});

test('automatic mode is requested only for an explicit switch', () => {
  const location = { taxSetup: { version: 4, mode: 'manual' } };
  assert.deepEqual(locationTaxSetupPayload(location, '123 Main St'), { expectedVersion: 4, address: '123 Main St' });
  assert.deepEqual(locationTaxSetupPayload(location, '123 Main St', 'automatic'), { expectedVersion: 4, address: '123 Main St', mode: 'automatic' });
});

test('verified rate without commercial profile directs staff to finish setup', () => {
  const setup = { status: 'needs_attention', reason: 'commercial_profile_required', taxRate: '8.75' };
  assert.equal(locationTaxStatus(setup), 'Needs commercial setup');
  assert.equal(locationTaxHelp(setup), 'Finish commercial setup in More options before billing.');
  assert.equal(locationTaxRateLabel(setup), 'Location rate: 8.75%');
});

test('pending guidance names the visible next action concisely', () => {
  assert.equal(locationTaxHelp({ reason: 'provider_unavailable' }), 'Tax lookup unavailable. Retry lookup.');
  assert.equal(locationTaxHelp({ reason: 'provider_not_configured' }), 'Automatic tax unavailable. Open More options for manual tax settings.');
  assert.equal(locationTaxHelp({ reason: 'address_needs_confirmation' }), 'Confirm the address and save it again.');
  assert.equal(locationTaxHelp({ reason: 'rate_expired' }), 'Tax rate expired. Retry lookup.');
});

test('saved profile summaries show actual zero and compound rates without inventing a total', async () => {
  const { savedTaxRateSummary } = await import('./location-tax-model.js');
  assert.equal(savedTaxRateSummary({ components: [{ name: 'State', rate: '0', compound: false }] }), 'State: 0%');
  assert.equal(savedTaxRateSummary({ components: [{ name: 'State', rate: '5', compound: false }, { name: 'Local', rate: '2', compound: true }] }), 'View rates');
});

test('saved profiles remain visible without an address and disclose company scope', async () => {
  const { savedTaxSummary } = await import('./location-tax-model.js');
  assert.deepEqual(savedTaxSummary({ address: '', saved: { name: 'Shop tax', scope: 'company_default', validity: 'needs_review', components: [{ name: 'Sales tax', rate: '8.25' }] } }), { name: 'Shop tax', scope: 'Company default', status: 'Needs review', rates: 'Sales tax: 8.25%' });
  assert.equal(savedTaxSummary({ address: '' }), null);
});

test('an unavailable saved profile directs the user to select an active profile', () => {
  assert.equal(locationTaxHelp({ status: 'needs_attention', reason: 'tax_profile_unavailable' }), 'Choose an active profile in Change tax setup.');
  assert.equal(locationTaxHelp({ status: 'ready', reason: 'tax_profile_unavailable' }), '');
});
