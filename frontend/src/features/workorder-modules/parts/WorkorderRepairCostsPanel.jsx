import { useRef, useState } from 'react';
import { Dropdown } from '../../../components/forms/Dropdown.jsx';
import { Checkbox } from '../../../components/ui/Checkbox.jsx';
import { api } from '../../../lib/api.js';
import './workorder-repair-costs.css';

export function WorkorderRepairCostsPanel({workorderId}) {
  const path = `/api/workorders/${encodeURIComponent(workorderId)}/repair-costs`;
  const [view,setView] = useState(null);
  const [kind,setKind] = useState('');
  const [evidenceId,setEvidenceId] = useState('');
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const [staleReviewError,setStaleReviewError] = useState('');
  const reviewNeedsReload = Boolean(staleReviewError);
  const [status,setStatus] = useState('');
  const request = useRef(null);

  async function load() {
    setBusy(true);
    setError('');
    try { setView(await api(path)); setStaleReviewError(''); }
    catch (failure) { setError(failure.message); }
    finally { setBusy(false); }
  }

  async function reloadEvidence() {
    setKind('');
    setEvidenceId('');
    setStatus('');
    request.current=null;
    await load();
  }

  async function save(event) {
    event.preventDefault();
    if (busy || !view || (kind==='review' && reviewNeedsReload)) return;
    const data = Object.fromEntries(new FormData(event.currentTarget));
    const command = {kind,version:view.version,evidenceReference:data.evidenceReference};
    if (kind==='review') {
      command.expectedSourceFingerprint = view.sourceFingerprint;
      command.coverage = Object.fromEntries(['parts','labor','vendor'].map(key=>[key,data[key]==='on']));
    } else if (kind==='vendor_reversal') {
      command.reversesId = evidenceId;
    } else {
      Object.assign(command,{amount:data.amount,currency:data.currency.toUpperCase()});
      if (kind==='labor') command.laborRevisionId = evidenceId;
      if (kind==='vendor_correction') command.correctsId = evidenceId;
      if (kind==='vendor_bill') Object.assign(command,{
        vendorName:data.vendorName,billReference:data.billReference,billLine:data.billLine,
        onlyOutsourcedServices:data.onlyOutsourcedServices==='on',
      });
    }
    const fingerprint = JSON.stringify(command);
    if (request.current?.fingerprint!==fingerprint) {
      request.current = {fingerprint,id:crypto.randomUUID()};
    }
    setBusy(true);
    setError('');
    setStatus('');
    try {
      setView(await api(path,{method:'POST',body:JSON.stringify({...command,requestId:request.current.id})}));
      request.current=null;
      setKind('');
      setStatus(kind==='review' ? 'Cost coverage review saved.' : 'Cost evidence saved. Review coverage when all evidence is ready.');
    } catch (failure) {
      if (failure.code==='REPAIR_COST_SOURCE_CHANGED') setStaleReviewError(failure.message);
      else setError(failure.message);
    } finally { setBusy(false); }
  }

  const reversed = new Set(view?.events.filter(item=>item.kind==='vendor_reversal').map(item=>item.reversesId));
  const corrections = new Map();
  for (const item of view?.events || []) {
    if (item.kind==='vendor_correction' && !corrections.has(item.correctsId)) corrections.set(item.correctsId,item);
  }
  const bills = view?.events.filter(item=>item.kind==='vendor_bill'&&!reversed.has(item.id)) || [];
  const review = view?.coverageCurrent && view.events[0]?.kind==='review' ? view.events[0].coverage : null;
  const labels = {labor:'Internal labor',vendor_bill:'Outside repair bill',vendor_correction:'Outside bill correction',vendor_reversal:'Outside bill reversal',review:'Coverage review'};

  const reloadMessage = error || staleReviewError;
  return <details className="workorder-repair-costs" onToggle={event=>{if (event.currentTarget.open && !view && !busy && !error) void load();}}>
    <summary>Actual repair costs</summary>
    {busy && !view ? <p role="status">Loading repair cost evidence…</p> : null}
    {reloadMessage ? <p role="alert">{reloadMessage} <button type="button" onClick={reloadEvidence} disabled={busy}>Reload evidence</button></p> : null}
    {status ? <p role="status">{status}</p> : null}
    {view && <>
      <p>{review
        ? `Reviewed cost coverage includes ${['parts','labor','vendor'].filter(key=>review[key]).map(key=>({parts:'parts',labor:'internal labor',vendor:'outside repairs'})[key]).join(', ') || 'no components confirmed'}.`
        : 'Cost coverage needs review. Recorded amounts can appear as known subtotals in Ask.'}</p>
      {view.events.length>0 && <ul>{view.events.map(item=><li key={item.id}>
        {labels[item.kind]}{item.amount===null ? '' : ` · ${item.amount} ${item.currency}`}{item.billReference ? ` · ${item.vendorName}, ${item.billReference}, line ${item.billLine}` : ''}{reversed.has(item.id) ? ' · Reversed' : corrections.has(item.id) ? ' · Corrected' : ''} · {item.evidenceReference}
      </li>)}</ul>}
      {view.writable && <div>
        <Dropdown aria-label="Cost evidence action" value={kind} onChange={event=>{setKind(event.currentTarget.value);setEvidenceId('');setError('');setStatus('');}} disabled={busy}>
          <option value="">Choose an action</option>
          <option value="labor" disabled={!view.labor.length}>Record internal labor cost</option>
          <option value="vendor_bill">Record outside repair bill line</option>
          <option value="vendor_correction" disabled={!bills.length}>Correct outside repair bill line</option>
          <option value="vendor_reversal" disabled={!bills.length}>Reverse outside repair bill line</option>
          <option value="review">Review cost coverage</option>
        </Dropdown>
      </div>}
      {view.writable && kind && <form key={kind} onSubmit={save}>
        <fieldset disabled={busy}>
          <legend>{labels[kind]}</legend>
          {kind==='labor' && <div>
            <Dropdown aria-label="Actual work-log entry" required value={evidenceId} onChange={event=>setEvidenceId(event.target.value)}>
              <option value="" disabled>Choose an entry</option>
              {view.labor.map(entry=><option key={entry.id} value={entry.id}>{entry.date} · {entry.mechanic} · {entry.minutes} minutes</option>)}
            </Dropdown>
          </div>}
          {kind==='vendor_bill' && <>
            <label>Vendor <input name="vendorName" required minLength={2} maxLength={240} /></label>
            <label>Posted bill number <input name="billReference" required minLength={2} maxLength={240} /></label>
            <label>Bill line identifier <input name="billLine" required maxLength={80} /></label>
            <label><Checkbox name="onlyOutsourcedServices" required /> This line covers outsourced repair services and excludes stock purchases.</label>
          </>}
          {(kind==='labor' || kind==='vendor_bill' || kind==='vendor_correction') && <>
            <label>{kind==='labor' ? 'Verified actual labor amount' : kind==='vendor_correction' ? 'Corrected net amount before tax' : 'Net bill line amount before tax'} <input name="amount" required inputMode="decimal" /></label>
            <label>Currency <input name="currency" required minLength={3} maxLength={3} placeholder="USD" /></label>
          </>}
          {(kind==='vendor_reversal' || kind==='vendor_correction') && <div>
            <Dropdown aria-label={kind==='vendor_reversal' ? 'Bill line to reverse in full' : 'Bill line to correct'} required
              value={evidenceId} onChange={event=>setEvidenceId(event.target.value)}>
              <option value="" disabled>Choose a bill line</option>
              {bills.map(bill=>{
                const effective = corrections.get(bill.id) || bill;
                return <option key={bill.id} value={bill.id}>{bill.vendorName} · {bill.billReference} · {bill.billLine} · {effective.amount} {effective.currency}</option>;
              })}
            </Dropdown>
          </div>}
          {kind==='review' && <>
            <p>Confirm each component after checking its records. Confirm components with no cost only when you verified none occurred.</p>
            <label><Checkbox name="parts" defaultChecked={review?.parts} /> All parts use is accounted for in actual inventory records.</label>
            <label><Checkbox name="labor" defaultChecked={review?.labor} /> All internal labor is accounted for in the work log and cost evidence.</label>
            <label><Checkbox name="vendor" defaultChecked={review?.vendor} /> All outside repair bill lines and reversals are accounted for.</label>
          </>}
          <label>{kind==='review' ? 'Review reference or reason' : 'Supporting document reference'} <input name="evidenceReference" minLength={2} maxLength={240} required /></label>
          <button type="submit" disabled={(kind==='review' && reviewNeedsReload) || (['labor','vendor_correction','vendor_reversal'].includes(kind)&&!evidenceId)}>{busy ? 'Saving…' : kind==='review' ? 'Save coverage review' : 'Save evidence'}</button>
        </fieldset>
      </form>}
    </>}
  </details>;
}
