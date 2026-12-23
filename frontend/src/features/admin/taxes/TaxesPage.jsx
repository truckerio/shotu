import { useEffect, useRef, useState } from 'react';
import { BackNavigation } from '../../../components/ui/BackNavigation.jsx';
import { isPlainPrimaryActivation } from '../../../components/ui/context-navigation.js';
import { PageHeader } from '../../../components/layout/PageHeader.jsx';
import { FormCard } from '../../../components/forms/FormCard.jsx';
import { BusinessAddressField } from '../../../components/forms/BusinessAddressField.jsx';
import { Dropdown } from '../../../components/forms/Dropdown.jsx';
import { Checkbox } from '../../../components/ui/Checkbox.jsx';
import { Button } from '../../../components/ui/Button.jsx';
import { api } from '../../../lib/api.js';
import { commercialProfileSetupUrl } from '../../customer-documents/commercial-profile-navigation.js';
import { TaxProfileSetup } from '../commercial/TaxProfileSetup.jsx';
import { taxRequestKey } from '../commercial/tax-setup-model.js';
import { locationTaxHelp, locationTaxPostalCode, locationTaxesUrl, savedTaxSummary, savedTaxRateSummary } from './location-tax-model.js';
import './location-taxes.css';

const noop = () => {};

function ProfileDetails({ profile }) {
  if (!profile) return null;
  return <div className="location-tax-profile">
    <strong>{profile.name}</strong>
    <p>{profile.scope === 'company_default' ? 'Company default' : 'Location'}{profile.jurisdiction ? ` · ${profile.jurisdiction}` : ''}{profile.testMode ? ' · Test rate' : ''}</p>
    {savedTaxRateSummary(profile) && savedTaxRateSummary(profile) !== 'View rates' ? <p>{savedTaxRateSummary(profile)}</p> : null}
    {profile.components?.length ? <details><summary>View rates</summary><ul>{profile.components.map((component, index) => <li key={`${component.name}-${index}`}>{component.name}: {component.rate}%{component.compound ? ' · Compounds on previous components' : ''}</li>)}</ul></details> : null}
  </div>;
}

export function LocationTaxForm({ location, onSaved }) {
  const [changing, setChanging] = useState(false);
  const [address, setAddress] = useState(location.address || '');
  const [postalCode, setPostalCode] = useState(() => locationTaxPostalCode(location.address));
  const [needsAddress, setNeedsAddress] = useState(false);
  const [profiles, setProfiles] = useState(null);
  const [selected, setSelected] = useState('');
  const [proposal, setProposal] = useState(null);
  const [busy, setBusy] = useState(false);
  const [creatingBusy, setCreatingBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [defaultTransactionContext, setDefaultTransactionContext] = useState(() => location.taxSetup?.defaultTransactionContext || 'review_required');
  const generation = useRef(0);
  const working = useRef(false);
  const pending = useRef(null);
  const summary = savedTaxSummary(location);
  useEffect(() => () => { generation.current += 1; }, []);
  function cancel() {
    generation.current += 1; setChanging(false); setAddress(location.address || ''); setPostalCode(locationTaxPostalCode(location.address)); setNeedsAddress(false); setSelected(''); setProposal(null); setError(''); setProfiles(null); setDefaultTransactionContext(location.taxSetup?.defaultTransactionContext || 'review_required'); pending.current = null;
  }
  async function start() {
    setChanging(true); setError(''); setMessage(''); setProfiles(null); setNeedsAddress(false); setAddress(location.address || ''); setPostalCode(locationTaxPostalCode(location.address)); setDefaultTransactionContext(location.taxSetup?.defaultTransactionContext || 'review_required');
    const request = ++generation.current;
    try {
      const result = await api(`/api/admin/location-taxes/${location.id}/profiles`);
      if (generation.current === request) setProfiles(result.profiles || []);
    } catch (reason) { if (generation.current === request) { setProfiles([]); setError(reason.message || 'Could not load available tax profiles.'); } }
  }
  async function preview(kind, profileVersionId) {
    if (working.current) return;
    if (kind === 'automatic' && !/^\d{5}$/.test(postalCode)) { setError('Enter a five-digit ZIP code.'); return; }
    working.current = true; setBusy(true); setError(''); setProposal(null); pending.current = null;
    const request = ++generation.current;
    try {
      const body = { kind, expectedVersion: location.taxSetup?.version || 0, defaultTransactionContext, ...(kind === 'automatic' ? { address, postalCode } : { profileVersionId }) };
      const result = await api(`/api/admin/location-taxes/${location.id}/setup/preview`, { method: 'POST', body: JSON.stringify(body) });
      if (generation.current === request) setProposal(result.proposal);
    } catch (reason) {
      if (generation.current === request) {
        const addressIssue = ['LOCATION_TAX_ADDRESS_REQUIRED','address_required','address_needs_confirmation'].includes(reason.code);
        if (addressIssue) setNeedsAddress(true);
        setError(addressIssue ? 'We could not confirm this address. Check the street number, city, state and ZIP code.'
          : ['provider_unavailable','provider_not_configured','tax_rules_need_review'].includes(reason.code)
            ? locationTaxHelp({ reason: reason.code }) : reason.message || 'Could not review this tax setup.');
      }
    }
    finally { working.current = false; if (generation.current === request) setBusy(false); }
  }
  function findTaxSettings() {
    setError('');
    if (!/^\d{5}$/.test(postalCode)) { setError('Enter a five-digit ZIP code.'); return; }
    if (locationTaxPostalCode(address) !== postalCode) { setNeedsAddress(true); return; }
    preview('automatic');
  }
  function editAddress(value) {
    setAddress(value); setError('');
    const zip = locationTaxPostalCode(value);
    if (zip) setPostalCode(zip);
  }
  async function saveAddress() {
    if (working.current || summary) return;
    const next = address.trim();
    if (!/^[^,]*\d[^,]*,\s*[A-Za-z][^,]*,\s*[A-Za-z ]+\s+\d{5}(?:-\d{4})?(?:,\s*(?:USA?|United States))?$/i.test(next) || !postalCode || locationTaxPostalCode(next) !== postalCode) {
      setError('Enter a street, city, state and matching ZIP code.'); return;
    }
    const request = ++generation.current;
    working.current = true; setBusy(true); setError(''); setMessage('');
    try {
      const result = await api(`/api/admin/locations/${location.id}`, { method: 'PATCH', body: JSON.stringify({ address: next, addressGuard: { address: location.address || '', version: location.taxSetup?.version || 0 } }) });
      if (generation.current !== request) return;
      onSaved({ ...location, address: result.location.address });
      setAddress(result.location.address); setNeedsAddress(false);
      setMessage('Shop address saved. Tax settings are unchanged.');
    } catch (reason) {
      if (generation.current === request) setError(reason.message || 'Could not save the shop address.');
    } finally { working.current = false; if (generation.current === request) setBusy(false); }
  }
  async function apply() {
    if (working.current || !proposal) return;
    working.current = true; setBusy(true); setError('');
    const request = ++generation.current;
    const payload = { capability: proposal.capability, expectedVersion: location.taxSetup?.version || 0 };
    pending.current = taxRequestKey(pending.current, payload, () => crypto.randomUUID());
    try {
      const result = await api(`/api/admin/location-taxes/${location.id}/setup/apply`, { method: 'POST', body: JSON.stringify({ ...payload, idempotencyKey: pending.current.key }) });
      if (generation.current === request) { pending.current = null; onSaved(result.location); setChanging(false); setProposal(null); setMessage('Tax setup saved.'); }
    } catch (reason) { if (generation.current === request) setError(reason.message || 'Could not save tax setup. Try again.'); }
    finally { working.current = false; if (generation.current === request) setBusy(false); }
  }
  const disabled = busy || creatingBusy;
  return <FormCard title={location.name}>
    {summary ? <><ProfileDetails profile={location.saved} /><p role="status">{summary.status}</p>{summary.status === 'Needs review' ? <p className="location-tax-help">{locationTaxHelp({ ...location.taxSetup, reason: location.saved.reason || location.taxSetup?.reason }) || 'Review this tax setup before billing.'}</p> : null}</> : <p>Tax isn’t set up.</p>}
    {location.address ? <p className="location-tax-help">{location.address}</p> : null}
    {!changing ? <p className="location-tax-help">{location.taxSetup?.defaultTransactionContext === 'ordinary_retail_repair' ? 'Standard customer repairs use saved item categories and this location’s tax setup.' : 'Customer repairs require tax review before billing.'}</p> : null}
    {message ? <p role="status">{message}</p> : null}
    {!changing ? <Button type="button" onClick={start}>{summary ? 'Change tax setup' : 'Set up tax'}</Button> : <section className="location-tax-change" aria-label="Change tax setup">
      {proposal ? <><h3>Review tax setup</h3>{summary ? <p>Current: {summary.name} · {summary.scope}</p> : null}<p>Proposed:</p><ProfileDetails profile={proposal.profile} />{proposal.address ? <p>{proposal.address}</p> : null}<p className="location-tax-help">{defaultTransactionContext === 'ordinary_retail_repair' ? 'Standard customer repairs will use saved item categories.' : 'Customer repairs will require review before billing.'}</p><div className="location-tax-actions"><Button type="button" variant="primary" disabled={disabled} onClick={apply}>{busy ? 'Saving…' : 'Use this setup'}</Button><Button type="button" disabled={disabled} onClick={cancel}>Cancel</Button></div></> : <>
        <h3>Find tax settings</h3>
        <label className="location-tax-confirmation"><Checkbox aria-label="Standard customer repairs at this shop" checked={defaultTransactionContext === 'ordinary_retail_repair'} disabled={disabled} onChange={(event) => setDefaultTransactionContext(event.target.checked ? 'ordinary_retail_repair' : 'review_required')} /><span>Standard customer repairs at this shop<small>Use saved item categories with this location’s tax setup. Leave unchecked to require review before billing.</small></span></label>
        <label>ZIP code<input aria-label="ZIP code" inputMode="numeric" autoComplete="postal-code" maxLength={5} value={postalCode} onChange={event => { setPostalCode(event.target.value); setError(''); }} disabled={disabled} /></label>
        {!needsAddress ? <><p className="location-tax-help">{address ? 'We’ll check the saved location address for this ZIP.' : 'Start with your location ZIP code.'}</p><Button type="button" disabled={disabled} onClick={findTaxSettings}>{busy ? 'Checking…' : 'Find tax settings'}</Button><Button type="button" disabled={disabled} onClick={() => setNeedsAddress(true)}>{address ? 'Change address' : 'Enter address'}</Button></> : <>
          <p className="location-tax-help">Enter the location address to confirm the applicable tax settings. ZIP alone is not enough.</p>
          <BusinessAddressField value={address} onChange={editAddress} request={api} scope={location.id} disabled={disabled} compact />
          {!summary && address.trim() !== (location.address || '') && <Button type="button" disabled={disabled} onClick={saveAddress}>Save shop address</Button>}
          <Button type="button" disabled={disabled} onClick={() => preview('automatic')}>{busy ? 'Checking…' : 'Check address'}</Button>
        </>}
        <h3>Use an existing tax profile</h3><label>Tax profile<Dropdown aria-label="Tax profile" value={selected} disabled={disabled || !profiles?.length} onChange={event => setSelected(event.target.value)}><option value="">Select a tax profile</option>{profiles?.map(profile => <option key={profile.profileVersionId} value={profile.profileVersionId}>{profile.name} · {profile.scope === 'company_default' ? 'Company default' : 'Location'}</option>)}</Dropdown></label>
        {profiles === null ? <p role="status">Loading tax profiles…</p> : !profiles.length ? <p>No available tax profiles.</p> : null}
        <Button type="button" disabled={disabled || !selected} onClick={() => preview('existing', selected)}>Review profile</Button>
        <details className="location-tax-options"><summary>More options</summary><p>Create a reusable manual tax profile, then review it before applying it to this location.</p><TaxProfileSetup creationOnly companyId={location.companyId} currency={location.currency || location.saved?.currency || ''} selectedId="" onSelect={id => { setSelected(id); preview('existing', id); }} onAvailabilityChange={noop} onBusyChange={setCreatingBusy} /><Button type="button" disabled={disabled} onClick={() => window.location.assign(commercialProfileSetupUrl(location.companyId, location.id))}>Manual tax settings</Button></details>
        <div className="location-tax-actions"><Button type="button" disabled={disabled} onClick={cancel}>Cancel</Button></div>
      </>}
      {error ? <p role="alert">{error}</p> : null}
    </section>}
    {!changing ? <details className="location-tax-options"><summary>More options</summary><p>Method: {location.saved?.mode === 'automatic' ? 'Automatic' : location.saved?.mode === 'manual' ? 'Manual' : 'Not set'}</p><Button type="button" onClick={() => window.location.assign(commercialProfileSetupUrl(location.companyId, location.id))}>Manual tax settings</Button>{location.history?.length ? <><h3>Previous tax setups</h3><ul>{location.history.map((item, index) => <li key={item.profileVersionId || index}><details><summary>{item.name || 'Tax setup'}{item.updatedAt ? ` · ${new Date(item.updatedAt).toLocaleDateString()}` : ''}</summary>{item.jurisdiction || item.currency ? <p>{[item.jurisdiction, item.currency].filter(Boolean).join(' · ')}</p> : null}{item.components?.length ? <ul>{item.components.map((component, componentIndex) => <li key={`${component.name}-${componentIndex}`}>{component.name}: {component.rate}%{component.compound ? ' · Compounds on previous components' : ''}</li>)}</ul> : null}</details></li>)}</ul></> : null}</details> : null}
  </FormCard>;
}

export function TaxesPage() {
  const [locations, setLocations] = useState(null);
  const [selectedId, setSelectedId] = useState(() => new URLSearchParams(window.location.search).get('taxLocation') || '');
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  useEffect(() => {
    const controller = new AbortController(); setError('');
    api('/api/admin/location-taxes', { signal: controller.signal }).then(result => { if (!controller.signal.aborted) setLocations(result.locations); }).catch(reason => { if (!controller.signal.aborted) setError(reason.message); });
    return () => controller.abort();
  }, [reload]);
  useEffect(() => { const sync = () => setSelectedId(new URLSearchParams(window.location.search).get('taxLocation') || ''); window.addEventListener('popstate', sync); return () => window.removeEventListener('popstate', sync); }, []);
  function select(id) { setSelectedId(id); window.history.replaceState(window.history.state, '', locationTaxesUrl(id)); }
  const selected = locations?.find(location => location.id === selectedId);
  return <section className="admin-content location-taxes-page" aria-label="Taxes workspace">
    <PageHeader title="Taxes" leading={selected ? <BackNavigation href={locationTaxesUrl()} onClick={event => { if (!isPlainPrimaryActivation(event)) return; event.preventDefault(); select(''); }}>Back to Taxes</BackNavigation> : <BackNavigation href="/?adminView=settings&settingsTab=integrations">Back to Settings</BackNavigation>} />
    {error ? <div role="alert"><p>{error}</p><Button onClick={() => setReload(value => value + 1)}>Reload tax settings</Button></div> : null}
    {!locations && !error ? <p role="status">Loading tax settings…</p> : null}
    {selected ? <LocationTaxForm key={selected.id} location={selected} onSaved={saved => setLocations(current => current.map(location => location.id === saved.id ? saved : location))} /> : locations ? <FormCard title="Locations">{!locations.length ? <p>Add a location to set up tax.</p> : <div className="location-tax-list">{locations.map(location => { const summary = savedTaxSummary(location); return <Button key={location.id} className="location-tax-row" aria-label={`Manage taxes for ${location.name}`} onClick={() => select(location.id)}><span><strong>{location.name}</strong><small>{location.address || 'Address not set'}</small></span><span>{summary ? summary.name : 'Tax isn’t set up'}{summary ? <small>{summary.scope} · {summary.status}{summary.rates ? ` · ${summary.rates}` : ''}</small> : null}</span></Button>; })}</div>}</FormCard> : null}
  </section>;
}
