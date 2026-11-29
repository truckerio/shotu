export function locationTaxStatus(setup) {
  if (setup?.status === 'ready' && setup.testMode) return 'Test tax ready';
  if (setup?.status === 'ready' && setup.mode === 'manual') return 'Manual tax ready';
  if (setup?.status === 'ready') return 'Automatic tax ready';
  if (setup?.status === 'not_required') return 'Not needed';
  if (setup?.reason === 'commercial_profile_required') return 'Needs commercial setup';
  if (setup?.status === 'configuring') return 'Setting up tax';
  return 'Needs setup';
}
export function locationTaxPostalCode(address) {
  return String(address || '').match(/,\s*[A-Za-z ]+\s+(\d{5})(?:-\d{4})?\s*(?:,\s*(?:US|USA|United States(?: of America)?))?\s*$/i)?.[1] || '';
}
export function locationTaxHelp(setup) {
  if (setup?.status === 'ready' && setup.testMode) return 'Test rate for testing only.';
  if (setup?.status === 'ready') return '';
  if (setup?.status === 'not_required') return '';
  if (setup?.reason === 'tax_profile_unavailable') return 'Choose an active profile in Change tax setup.';
  if (setup?.reason === 'address_required') return 'Enter the full shop address, including city, state and ZIP.';
  if (setup?.reason === 'provider_not_configured') return 'Automatic tax unavailable. Open More options for manual tax settings.';
  if (setup?.reason === 'provider_unavailable') return 'Tax lookup unavailable. Retry lookup.';
  if (setup?.reason === 'address_needs_confirmation') return 'Confirm the address and save it again.';
  if (setup?.reason === 'commercial_profile_required') return 'Finish commercial setup in More options before billing.';
  if (setup?.reason === 'rate_expired') return 'Tax rate expired. Retry lookup.';
  if (setup?.reason === 'tax_rules_need_review') return 'Repair tax rules need review. Open More options for manual tax settings.';
  if (setup?.status === 'configuring') return 'Tax setup is in progress.';
  return 'Check the address or open More options for manual tax settings.';
}
export function locationTaxRateLabel(setup) {
  if (setup?.taxRate == null || setup.taxRate === '') return '';
  return `${setup.testMode ? 'Test rate' : 'Location rate'}: ${setup.taxRate}%`;
}
export function locationTaxSetupPayload(location, address, mode, defaultTransactionContext) {
  return { expectedVersion: location.taxSetup?.version || 0, address, ...(mode ? { mode } : {}), ...(defaultTransactionContext ? { defaultTransactionContext } : {}) };
}
export function locationTaxesUrl(locationId = '') {
  const query = new URLSearchParams({ adminView: 'settings', settingsTab: 'taxes' });
  if (locationId) query.set('taxLocation', locationId);
  return `/?${query}`;
}

export function savedTaxRateSummary(profile) {
  const components = profile?.components || [];
  if (components.length !== 1 || components[0].compound) return components.length ? 'View rates' : '';
  const component = components[0];
  return component.rate == null || component.rate === '' ? '' : `${component.name}: ${component.rate}%`;
}

export function savedTaxSummary(location) {
  const profile = location?.saved;
  if (!profile) return null;
  return { name: profile.name, scope: profile.scope === 'company_default' ? 'Company default' : 'Location', status: profile.validity === 'needs_review' ? 'Needs review' : 'Saved', rates: savedTaxRateSummary(profile) };
}
