import { Checkbox } from "../../../components/ui/Checkbox.jsx";
import { useEffect, useRef, useState } from "react";
import { FormCard } from "../../../components/forms/FormCard.jsx";
import { FormField } from "../../../components/forms/FormField.jsx";
import { ActionFooter } from "../../../components/forms/ActionFooter.jsx";
import { Dropdown } from "../../../components/forms/Dropdown.jsx";
import { Button } from "../../../components/ui/Button.jsx";
import { api } from "../../../lib/api.js";
import { taxRequestKey } from "../commercial/tax-setup-model.js";
import "./billing-preferences.css";

const terms = ["Due on receipt", "Net 15", "Net 30"];
const wording = {
  estimate: "Customer approval of the estimate is required before repairs begin.",
  authorized: "Only work already authorized by the customer may proceed without a new estimate."
};
const path = "/api/admin/business-setup/preferences";
const amountProps = {inputMode:"decimal", pattern:"[0-9]{1,7}([.][0-9]{1,4})?", maxLength:12, title:"Enter a positive amount or zero, with up to four decimal places."};

export default function BillingPreferences(props) {
  return <PreferenceForm key={props.companyId} {...props} />;
}

function PreferenceForm({ companyId, locations, onDone, onRefresh, onBusyChange }) {
  const [draft,setDraft] = useState(null);
  const [eligible,setEligible] = useState(null);
  const [custom,setCustom] = useState(false);
  const [overrides,setOverrides] = useState(false);
  const [fill,setFill] = useState(false);
  const [saving,setSaving] = useState(false);
  const [error,setError] = useState("");
  const [reload,setReload] = useState(0);
  const retry = useRef(null);
  const live = useRef(false);
  const writing = useRef(false);
  useEffect(()=>{
    const controller = new AbortController();
    live.current = true;
    setDraft(null); setError(""); setFill(false);
    api(path+"?"+new URLSearchParams({companyId}),{signal:controller.signal}).then(data=>{
      if(controller.signal.aborted) return;
      const value = data.preferences || {
        version:0, laborRate:"", locationLaborRates:{}, partsPricing:"saved", markupPercent:"",
        invoiceTerms:data.defaults?.invoiceTerms || terms[0],
        authorizationMode:"estimate", authorizationText:data.defaults?.authorizationText || wording.estimate
      };
      setEligible(data.eligible);
      setDraft(value);
      setCustom(!terms.includes(value.invoiceTerms));
      setOverrides(Boolean(Object.keys(value.locationLaborRates).length));
    }).catch(e=>{if(!controller.signal.aborted) setError(e.message || "Could not load preferences.");});
    return ()=>{live.current=false;controller.abort();};
  },[companyId,reload]);

  const update = changes=>{setDraft(current=>({...current,...changes}));setFill(false);};
  const rates = overrides ? Object.fromEntries(Object.entries(draft?.locationLaborRates || {}).filter(([id,rate])=>rate && locations.some(shop=>shop.id===id))) : {};
  const laborCount = eligible?.labor * (draft?.laborRate ? eligible.shops : Object.keys(rates).length);
  const partCount = draft?.partsPricing==="markup" ? eligible.parts : 0;
  const reviewable = eligible?.shops === locations.length && locations.every(l=>!l.currency || l.currency==="USD");
  const canFill = reviewable && (laborCount>0 || partCount>0);
  async function save(e) {
    e.preventDefault();
    if(writing.current) return;
    const {version,...fields}=draft;
    if (fields.invoiceTerms.trim().length<2 || fields.authorizationText.trim().length<2) {
      setError("Enter payment terms and authorization wording.");return;
    }
    const payload = { ...fields,companyId,expectedVersion:version,locationLaborRates:rates,
      ...(canFill && fill ? {fillMissing:eligible.token} : {}) };
    retry.current=taxRequestKey(retry.current,payload,()=>crypto.randomUUID());
    writing.current=true;onBusyChange?.(true);setSaving(true);setError("");
    try {
      const result=await api(path,{ method:"PUT",body:JSON.stringify({...payload,idempotencyKey:retry.current.key}) });
      if(!live.current) return;
      setDraft(result.preferences); setFill(false);
      await onRefresh?.();
      if(live.current) onDone?.(result.preferences);
    }catch(e){if(live.current)setError(e.message || "Could not save preferences.");}
    finally { writing.current=false; onBusyChange?.(false); if(live.current)setSaving(false); }
  }
  return <FormCard title="Billing preferences" description="Choose starting values for new customer billing profiles. Published documents and approval rules stay unchanged.">
    {error && <div role="alert">{error} <Button type="button" disabled={saving} onClick={()=>setReload(n=>n+1)}>Reload saved preferences</Button></div>}
    {!draft ? !error && <p role="status">Loading preferences…</p> :
      <form className="operational-form billing-preferences" onSubmit={save}>
        <fieldset className="business-setup-fields" disabled={saving}>
          <div className="operational-form-grid">
            <FormField label="Hourly labor rate (USD)" hint="Leave blank to keep current rates.">
              <input {...amountProps} value={draft.laborRate} onChange={e=>update({laborRate:e.target.value})}/>
            </FormField>
            <FormField label="Parts pricing">
              <Dropdown aria-label="Parts pricing" value={draft.partsPricing} disabled={saving} onChange={e=>update({partsPricing:e.target.value,markupPercent:""})}>
                <option value="saved">Use saved selling prices</option><option value="markup">Cost plus markup</option><option value="manual">Set prices manually</option>
              </Dropdown>
            </FormField>
            {draft.partsPricing==="markup" && <FormField label="Markup (%)" required><input {...amountProps} value={draft.markupPercent} onChange={e=>update({markupPercent:e.target.value})}/></FormField>}
          </div>
          {locations.length>1 && <label className="billing-choice"><Checkbox checked={!overrides} onChange={e=>{setOverrides(!e.target.checked);setFill(false);}}/>Use the same labor rate at all shops</label>}
          {overrides && <div className="operational-form-grid">{locations.map(shop=><FormField key={shop.id} label={shop.name}>
            <input {...amountProps} placeholder={draft.laborRate || "Keep current"} value={draft.locationLaborRates[shop.id] || ""} onChange={e=>update({locationLaborRates:{...draft.locationLaborRates,[shop.id]:e.target.value}})}/>
          </FormField>)}</div>}
          <div className="operational-form-grid">
            <FormField label="Payment terms">
              <Dropdown aria-label="Payment terms" value={custom?"custom":draft.invoiceTerms} disabled={saving} onChange={e=>{setCustom(e.target.value==="custom");update({invoiceTerms:e.target.value==="custom"?"":e.target.value});}}>
                {terms.map(label=><option key={label} value={label}>{label}</option>)}<option value="custom">Custom</option>
              </Dropdown>
            </FormField>
            <FormField label="Customer authorization">
              <Dropdown aria-label="Customer authorization" value={draft.authorizationMode} disabled={saving} onChange={e=>update({authorizationMode:e.target.value,authorizationText:wording[e.target.value]})}>
                <option value="estimate">Require estimate approval</option><option value="authorized">Allow preauthorized repairs</option>
              </Dropdown>
            </FormField>
            {custom && <FormField label="Custom terms" required><textarea maxLength={2000} rows={2} value={draft.invoiceTerms} onChange={e=>update({invoiceTerms:e.target.value})}/></FormField>}
          </div>
          <FormField label="Authorization on customer documents" required>
            <textarea rows={2} maxLength={2000} value={draft.authorizationText} onChange={e=>update({authorizationText:e.target.value})}/>
          </FormField>
          {canFill && <label className="billing-choice"><Checkbox checked={fill} onChange={e=>setFill(e.target.checked)}/>
            Fill missing prices now ({laborCount} hourly rates across shops, {partCount} company stock items)</label>}
          <p className="business-setup-note">Existing prices always stay in place. {canFill ? "The optional fill only applies to current unpriced items." : "Manage individual prices from the catalog."} Manual prices are entered on the workorder.</p>
          <ActionFooter><Button variant="primary" type="submit" disabled={saving}>{saving?"Saving…":fill && canFill?"Save and fill missing prices":"Save and continue"}</Button></ActionFooter>
        </fieldset>
      </form>}
  </FormCard>;
}
