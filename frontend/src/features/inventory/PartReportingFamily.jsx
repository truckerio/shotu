import { useRef, useState } from 'react';
import { Dropdown } from '../../components/forms/Dropdown.jsx';
import { Button } from '../../components/ui/Button.jsx';
import { api } from '../../lib/api.js';

export function PartReportingFamily({ catalogPartId }) {
  const [view, setView] = useState(null), [familyId, setFamilyId] = useState('');
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [status, setStatus] = useState('');
  const attempt = useRef(null);
  const path = `/api/office/inventory/parts/${encodeURIComponent(catalogPartId)}/reporting-family`;
  async function load() {
    setBusy(true); setError('');
    try { const value = await api(path); setView(value); setFamilyId(value.familyId || ''); }
    catch (failure) { setError(failure.message); }
    finally { setBusy(false); }
  }
  async function save(event) {
    event.preventDefault(); if (!view || busy) return;
    const command = { familyId: familyId || null, expectedVersion: view.version };
    const fingerprint = JSON.stringify(command);
    if (attempt.current?.fingerprint !== fingerprint) attempt.current = {fingerprint,id:crypto.randomUUID()};
    setBusy(true); setError(''); setStatus('');
    try {
      const result = await api(path, {method:'PATCH',body:JSON.stringify({...command,requestId:attempt.current.id})});
      setView(result); setFamilyId(result.familyId || ''); attempt.current = null; setStatus('Reporting group saved.');
    } catch (failure) { setError(failure.message); }
    finally { setBusy(false); }
  }
  return <details className="inventory-commercial-policy" onToggle={event => { if (event.currentTarget.open && !view && !busy && !error) void load(); }}>
    <summary>Reporting group</summary>
    <p>Group the same product across brands. Choose the actual product, such as DEF fluid—not its sensors or filters. This applies across this company’s shops; quantities keep their recorded units.</p>
    {view ? <form onSubmit={save}><label><span>Product family</span><Dropdown aria-label="Product family" value={familyId} disabled={busy || !view.canEdit} onChange={event => setFamilyId(event.target.value)}>
      <option value="">Unclassified</option>{view.families.map(family => <option value={family.id} key={family.id} disabled={view.physicalPart===false}>{family.label}</option>)}
    </Dropdown></label>{view.canEdit ? <Button type="submit" disabled={busy || familyId===(view.familyId || '')}>Save group</Button> : <p>An admin can edit company reporting groups.</p>}</form> : busy ? <p role="status">Loading reporting group…</p> : null}
    {view?.physicalPart===false ? <p>Labor and service entries are excluded from physical product groups.</p> : null}
    {error ? <p role="alert">{error} <Button onClick={load} disabled={busy}>Reload group</Button></p> : null}
    {status ? <p role="status">{status}</p> : null}
  </details>;
}
