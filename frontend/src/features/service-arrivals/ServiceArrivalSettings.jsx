import { useEffect, useId, useRef, useState } from 'react';
import { api } from '../../lib/api.js';
import { Button } from '../../components/ui/Button.jsx';
import { Dropdown } from "../../components/forms/Dropdown.jsx";
import { Checkbox } from '../../components/ui/Checkbox.jsx';
import './service-arrivals.css';

export function ServiceArrivalSettings({companyId,locations=[]}) {
  const [chosen,setChosen]=useState('');
  const locationId=locations.length===1 ? locations[0].id : chosen;
  const [loaded,setLoaded]=useState(null), [busy,setBusy]=useState(false), [message,setMessage]=useState('');
  const scope=`${companyId}:${locationId}`; const scopeRef=useRef(scope); scopeRef.current=scope;
  const shopId=useId();
  const savedSettings=useRef(null);
  const settings=loaded?.scope===scope ? loaded.value : null;
  useEffect(()=>{ let cancelled=false; setLoaded(null); setBusy(false); setMessage(''); if(!companyId||!locationId)return;
    api(`/api/service-arrivals/settings?${new URLSearchParams({companyId,locationId})}`).then(result=>{if(!cancelled){const value={...result.settings,latitude:result.settings.latitude ?? result.settings.lat ?? '',longitude:result.settings.longitude ?? result.settings.lng ?? ''};savedSettings.current=value;setLoaded({scope,value});}}).catch(error=>{if(!cancelled)setMessage(error.message);});
    return ()=>{cancelled=true;};
  },[companyId,locationId]);
  const update=(key,value)=>setLoaded(current=>current?.scope===scope ? {...current,value:{...current.value,[key]:value}} : current);
  async function save(event) { event.preventDefault(); if(!settings||busy)return; const requestedScope=scope; setBusy(true); setMessage('');
    const coordinate=value=>String(value).trim()==='' ? null : Number(value);
    try {
      const result=await api('/api/service-arrivals/settings',{method:'PUT',body:JSON.stringify({companyId,locationId,enabled:settings.enabled,latitude:coordinate(settings.latitude),longitude:coordinate(settings.longitude),radiusMeters:Number(settings.radiusMeters),dwellSeconds:Number(settings.dwellSeconds),freshnessSeconds:Number(settings.freshnessSeconds)})});
      if(scopeRef.current===requestedScope){savedSettings.current=result.settings;setLoaded({scope:requestedScope,value:result.settings});setMessage('Saved');}
    } catch(error) { if(scopeRef.current===requestedScope)setMessage(error.message); } finally {if(scopeRef.current===requestedScope)setBusy(false);} }
  return <section className="service-arrival-settings" aria-label="Service arrival alerts"><h3>Service arrival alerts</h3>
    <p>Use a confirmed shop boundary and fresh vehicle GPS to flag upcoming work. Updates may be delayed.</p>
    {locations.length!==1 ? <div className="service-arrival-field"><label htmlFor={shopId}>Shop</label><Dropdown id={shopId} aria-label="Shop" value={locationId} onChange={event=>setChosen(event.target.value)}><option value="">Choose shop</option>{locations.map(location=><option key={location.id} value={location.id}>{location.name}</option>)}</Dropdown></div> : null}
    {settings ? <form onSubmit={save} className="service-arrival-form">
      <label className="service-arrival-check"><Checkbox checked={settings.enabled} onChange={event=>event.target.checked ? update('enabled',true) : setLoaded({scope,value:{...savedSettings.current,enabled:false}})} /> Enable arrival alerts for this shop</label>
      <fieldset className="service-arrival-boundary" hidden={!settings.enabled} disabled={!settings.enabled}>
      <p>Confirm the center of this shop. Coordinates are used only for arrival alerts.</p>
      <div className="service-arrival-coordinates"><label>Latitude <input type="number" min="-90" max="90" step="any" required={settings.enabled} value={settings.latitude ?? ''} onChange={event=>update('latitude',event.target.value)} /></label><label>Longitude <input type="number" min="-180" max="180" step="any" required={settings.enabled} value={settings.longitude ?? ''} onChange={event=>update('longitude',event.target.value)} /></label></div>
      <label className="service-arrival-field">Radius (meters) <input type="number" min="30" max="2000" required value={settings.radiusMeters} onChange={event=>update('radiusMeters',event.target.value)} /></label>
      <details><summary>Advanced timing</summary><div className="service-arrival-coordinates"><label>Minimum dwell (seconds) <input type="number" min="60" max="3600" required value={settings.dwellSeconds} onChange={event=>update('dwellSeconds',event.target.value)} /></label><label>Maximum GPS age (seconds) <input type="number" min="300" max="7200" required value={settings.freshnessSeconds} onChange={event=>update('freshnessSeconds',event.target.value)} /></label></div></details>
      </fieldset>
      <Button type="submit" variant="primary" disabled={busy}>{busy?'Saving…':'Save'}</Button>
    </form>:null}
    {message?<p role="status">{message}</p>:null}
  </section>;
}
