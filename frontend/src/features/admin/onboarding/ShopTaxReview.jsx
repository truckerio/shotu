import { useEffect, useRef, useState } from 'react';
import { FormCard } from '../../../components/forms/FormCard.jsx';
import { Button } from '../../../components/ui/Button.jsx';
import { Checkbox } from '../../../components/ui/Checkbox.jsx';
import { api } from '../../../lib/api.js';
import { locationTaxPostalCode, savedTaxSummary } from '../taxes/location-tax-model.js';
import './shop-tax-review.css';

function rowKey(shop) {
  return JSON.stringify([shop.companyId, shop.id, shop.address, shop.currency, shop.taxSetup?.version, shop.saved?.profileVersionId]);
}

function eligible(shop) {
  const setup = shop.taxSetup;
  // New shops start with a versioned, empty automatic setup even before any rate is bound.
  const empty = !setup?.version || (setup.mode === 'automatic' && !setup.provider);
  return empty && !shop.saved && !shop.history?.length && !setup?.taxProfileVersionId && setup?.status !== 'ready'
    && shop.taxSetup?.status !== 'configuring' && shop.taxSetup?.status !== 'not_required'
    && (!shop.currency || shop.currency === 'USD') && !!locationTaxPostalCode(shop.address);
}

function treatment(value) {
  return value === 'taxable' ? 'Taxable' : value === 'non_taxable' ? 'Not taxable' : 'Needs review';
}

function RateDetails({ proposal }) {
  const { profile, repairRules, defaultTransactionContext } = proposal;
  const parts = profile.components;
  const total = parts.some(part => part.compound) ? null
    : Number(parts.reduce((sum, part) => sum + Number(part.rate), 0).toFixed(4));
  return <details>
    <summary>{total == null ? 'View rates' : total + '%'} · {profile.jurisdiction} · Suggested</summary>
    {parts.map((part, i) => <p key={i}>{part.name} {part.rate}%{part.compound ? ' on the previous subtotal' : ''}</p>)}
    {defaultTransactionContext === 'ordinary_retail_repair' && repairRules ? <>
      <p>Replacement parts · {treatment(repairRules.part?.replacement_part)}</p>
      <p>Ordinary repair labor · {treatment(repairRules.labor?.ordinary_repair)}</p>
      <p>Review shop supplies, fees, core charges and exceptions before billing.</p>
    </> : <p>Review tax treatment before billing.</p>}
  </details>;
}

async function lookup(shop, standard, signal) {
  const defaultTransactionContext = standard ? 'ordinary_retail_repair' : 'review_required';
  // The service reads its current address. Sending our copy could silently undo a concurrent shop edit.
  const { proposal } = await api('/api/admin/location-taxes/' + shop.id + '/setup/preview', {
    method: 'POST', signal: AbortSignal.any([signal, AbortSignal.timeout(35000)]),
    body: JSON.stringify({ kind: 'automatic', expectedVersion: shop.taxSetup?.version || 0, postalCode: locationTaxPostalCode(shop.address), defaultTransactionContext }),
  });
  if (proposal?.address !== shop.address || proposal.defaultTransactionContext !== defaultTransactionContext ||
      !proposal.capability || proposal.kind !== 'automatic' || !proposal.profile?.components?.length) {
    throw new Error('Shop details changed. Refresh and review this shop again.');
  }
  return { proposal, selected: false, key: crypto.randomUUID() };
}

export default function ShopTaxReview({ locations, onRefresh, onEdit, onDone, onBusyChange }) {
  const [standard, setStandard] = useState(false);
  const [results, setResults] = useState({});
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState('');
  const current = useRef(null);
  useEffect(() => () => current.current?.abort(), []);
  function put(shop, result) {
    setResults(previous => ({ ...previous, [rowKey(shop)]: result }));
  }
  const get = shop => results[rowKey(shop)] || {};
  const available = locations.filter(shop => eligible(shop) && !get(shop).saved);
  const pending = available.filter(shop => !get(shop).proposal);
  const reviewed = available.filter(shop => get(shop).selected);
  const hasPreview = available.some(shop => get(shop).proposal);
  const uncertain = available.some(shop => get(shop).retry);

  function discard() {
    current.current?.abort();
    current.current = null;
    setBusy('');
    setNotice('');
    setResults(previous => Object.fromEntries(Object.entries(previous).filter(([, row]) => row.saved || row.retry)));
  }

  async function find(shops) {
    if (current.current || !shops.length) return;
    const request = new AbortController();
    current.current = request;
    setBusy('preview');
    setNotice('');
    const queue = [...shops];
    async function worker() {
      while (queue.length && !request.signal.aborted) {
        const shop = queue.shift();
        put(shop, { loading: true });
        try {
          const suggestion = await lookup(shop, standard, request.signal);
          if (!request.signal.aborted) put(shop, suggestion);
        } catch (error) {
          const message = {
            address_needs_confirmation: 'Check the shop address.',
            provider_unavailable: 'Tax lookup unavailable. Retry or manage this shop.',
            provider_not_configured: 'Manage this shop to set up tax manually.',
            tax_rules_need_review: 'Review this shop’s repair rules individually.',
          }[error.code];
          if (!request.signal.aborted) put(shop, { error: message || error.message || 'Could not find tax settings.' });
        }
      }
    }
    await Promise.all([worker(), worker(), worker()]);
    if (!request.signal.aborted) {
      current.current = null;
      setBusy('');
    }
  }

  async function apply(shops) {
    if (current.current || !shops.length) return;
    const request = new AbortController();
    current.current = request;
    setBusy('apply');
    onBusyChange?.(true);
    setNotice('');
    let saved = 0;
    for (const shop of shops) {
      if (request.signal.aborted) return;
      const row = get(shop);
      try {
        const response = await api('/api/admin/location-taxes/' + shop.id + '/setup/apply', {
          method: 'POST', timeoutMs: 35000,
          body: JSON.stringify({ capability: row.proposal.capability, expectedVersion: shop.taxSetup?.version || 0, idempotencyKey: row.key }),
        });
        if (response.location?.id !== shop.id) throw new Error('Missing shop confirmation.');
        put(shop, { saved: true });
        saved++;
      } catch (error) {
        // A lost response can mean the save succeeded. Only retry the exact same approved request.
        if (!error.status || error.status >= 500) {
          put(shop, { ...row, selected: false, retry: true, error: 'Check the saved setup or retry to confirm.' });
        } else {
          put(shop, { error: error.message || 'Find tax settings again.' });
        }
      }
    }
    if (request.signal.aborted) return;
    try {
      await onRefresh();
      setNotice('Saved ' + saved + ' of ' + shops.length + '. Review billing separately.');
    } catch {
      setNotice('Could not refresh the shop list. Reload to check saved settings.');
    } finally {
      current.current = null;
      setBusy('');
      onBusyChange?.(false);
    }
  }

  return <FormCard title="Shop taxes" className="shop-tax-review" description="Review each suggested rate before applying it. Existing settings stay in place.">
    {available.length > 0 && <>
      <label className="shop-tax-choice">
        <Checkbox checked={standard} disabled={!!busy || uncertain} aria-label="Standard customer repairs"
          onChange={event => { discard(); setStandard(event.target.checked); }} />
        <span>Standard customer repairs<small>Use saved item categories for these repairs. Leave unchecked to require tax review before billing.</small></span>
      </label>
      <div className="shop-tax-controls">
        {pending.length > 0 && <Button type="button" variant={hasPreview ? 'secondary' : 'primary'} disabled={!!busy} onClick={() => find(pending)}>
          {busy === 'preview' ? 'Checking shops…' : hasPreview ? 'Check remaining shops' : 'Find taxes for all shops'}
        </Button>}
        {(busy === 'preview' || hasPreview) && !uncertain && <Button type="button" disabled={busy === 'apply'} onClick={discard}>Discard previews</Button>}
      </div>
    </>}
    <div aria-live="polite" role="status">{notice || (busy === 'apply' ? 'Saving reviewed shops…' : '')}</div>
    <ul aria-label="Tax settings by shop">
      {locations.map(shop => {
        const row = get(shop);
        const summary = savedTaxSummary(shop);
        const suggestion = eligible(shop) && row.proposal;
        return <li key={shop.id}>
          <div>
            <strong>{shop.name}</strong>
            <small>{shop.address || 'Address needed'}</small>
            {summary ? <p>{summary.name} · {summary.scope} · {shop.taxSetup?.reason === 'commercial_profile_required' ? 'Finish billing' : summary.status}</p>
              : row.saved ? <p>Tax setup saved.</p>
              : row.loading ? <p>Checking…</p>
              : suggestion ? <RateDetails proposal={suggestion} />
              : !eligible(shop) && shop.address ? <p>Review individually</p> : null}
            {row.error && <p role="alert">{row.error}</p>}
          </div>
          <div className="shop-tax-controls">
            {suggestion && !row.retry && <label className="shop-tax-choice">
              <Checkbox aria-label={'Review taxes for ' + shop.name} checked={row.selected} disabled={!!busy}
                onChange={event => put(shop, { ...row, selected: event.target.checked })} /> Reviewed
            </label>}
            {row.retry && <Button type="button" disabled={!!busy} aria-label={'Retry saving ' + shop.name} onClick={() => apply([shop])}>Retry save</Button>}
            {row.error && !row.retry && <Button type="button" disabled={!!busy} aria-label={'Retry lookup for ' + shop.name} onClick={() => find([shop])}>Retry</Button>}
            <Button type="button" disabled={!!busy} aria-label={'Manage taxes for ' + shop.name} onClick={() => onEdit(shop)}>
              {shop.address ? 'Manage' : 'Add address'}
            </Button>
          </div>
        </li>;
      })}
    </ul>
    <div className="shop-tax-controls">
      {hasPreview && <Button type="button" variant="primary" disabled={!reviewed.length || !!busy} onClick={() => apply(reviewed)}>
        Apply to {reviewed.length} reviewed {reviewed.length === 1 ? 'shop' : 'shops'}
      </Button>}
      <Button type="button" disabled={!!busy || !!reviewed.length} onClick={onDone}>Continue</Button>
    </div>
  </FormCard>;
}
