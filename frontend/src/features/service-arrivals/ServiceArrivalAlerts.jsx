import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api.js';
import { useAutomaticRefresh } from '../../hooks/useAutomaticRefresh.js';
import { Button } from '../../components/ui/Button.jsx';
import './service-arrivals.css';

export function ServiceArrivalAlerts({companyId,onReview}) {
  const [loaded,setLoaded]=useState(null), [message,setMessage]=useState('');
  const alerts=loaded?.companyId===companyId ? loaded.items : [];
  const generation=useRef(0), currentCompany=useRef(companyId); currentCompany.current=companyId;
  const refresh=useCallback(async ({signal}={})=>{
    if(!companyId)return;
    const requestGeneration=generation.current;
    try {
      const result=await api(`/api/service-arrivals/alerts?${new URLSearchParams({companyId})}`,{signal});
      if(!signal?.aborted && currentCompany.current===companyId && generation.current===requestGeneration){setLoaded({companyId,items:result.alerts});setMessage('');}
    } catch(error) {if(!signal?.aborted && currentCompany.current===companyId && generation.current===requestGeneration)setMessage(error.message);}
  },[companyId]);
  useEffect(()=>{generation.current+=1;setLoaded(null);setMessage('');const controller=new AbortController();void refresh({signal:controller.signal});return()=>controller.abort();},[refresh]);
  useAutomaticRefresh(refresh,{enabled:Boolean(companyId)});
  async function acknowledge(alert) {
    const requestedCompany=companyId;
    try {await api(`/api/service-arrivals/alerts/${encodeURIComponent(alert.id)}/acknowledge`,{method:'POST',body:JSON.stringify({companyId})});
      if(currentCompany.current===requestedCompany){generation.current+=1;setLoaded(current=>current?.companyId===requestedCompany ? {...current,items:current.items.filter(item=>item.id!==alert.id)} : current);}
    } catch(error){if(currentCompany.current===requestedCompany)setMessage(error.message);}
  }
  if(!alerts.length&&!message)return null;
  return <section aria-label="Service arrivals"><h3>Service arrivals</h3>{alerts.map(alert=><div className="service-arrival-alert" key={alert.id}><p>{alert.unitName} · {alert.kind==='presence'?'Presence detected':'Arrived'} · {alert.description}</p>{onReview && alert.sourceWorkorderId ? <Button type="button" onClick={()=>onReview(alert)}>Review work</Button>:null}{alert.canDismiss ? <Button type="button" onClick={()=>acknowledge(alert)}>Dismiss</Button> : null}</div>)}{message?<p role="status">{message}</p>:null}</section>;
}
