import { useEffect, useRef, useState } from "react";
import { BusinessAddressField } from "../../../components/forms/BusinessAddressField.jsx";
import { FormCard } from "../../../components/forms/FormCard.jsx";
import { FormField } from "../../../components/forms/FormField.jsx";
import { Button } from "../../../components/ui/Button.jsx";
import { api } from "../../../lib/api.js";
import { LocationTaxForm } from "../taxes/TaxesPage.jsx";
import { locationTaxPostalCode } from "../taxes/location-tax-model.js";
import { taxRequestKey } from "../commercial/tax-setup-model.js";
import { BusinessSetupBilling } from "./BusinessSetupBilling.jsx";
import BillingPreferences from "./BillingPreferences.jsx";
import ShopTaxReview from "./ShopTaxReview.jsx";
import { canBill, shopProgress, taxSelected } from "./business-setup-model.js";

function setupView() {
  const params = new URLSearchParams(window.location.search);
  return { screen:params.get("setupPage") || "home", id:params.get("setupShop") || "" };
}

function ShopAddress({ companyId, shop, onSaved, onBusy }) {
  const [name,setName] = useState("");
  const [address,setAddress] = useState(shop?.address || "");
  const [error,setError] = useState("");
  const [saving,setSaving] = useState(false);
  const pending = useRef(null);
  async function submit(event) {
    event.preventDefault();
    if (saving) return;
    const next = address.trim();
    if (shop && (!locationTaxPostalCode(next) || !/^[^,]*\d[^,]*,\s*[A-Za-z][^,]*,/.test(next))) {
      setError("Enter a street number, city, state and ZIP code."); return;
    }
    setSaving(true); onBusy(true); setError("");
    try {
      // Create without an address so the legacy creation endpoint cannot activate tax automatically.
      const payload = shop ? { address:next, addressGuard:{ address:shop.address || "", version:shop.taxSetup.version } }
        : { companyId, name:name.trim(), type:"shop" };
      if (!shop) {
        pending.current = taxRequestKey(pending.current, payload, () => crypto.randomUUID());
        payload.idempotencyKey = pending.current.key;
      }
      const result = await api("/api/admin/locations" + (shop ? "/" + shop.id : ""), {
        method:shop ? "PATCH" : "POST", body:JSON.stringify(payload)
      });
      await onSaved(shop ? null : result.location.id);
    } catch (reason) { setError(reason.message); }
    finally { setSaving(false); onBusy(false); }
  }
  return <FormCard title={shop?.name || "Add a shop"} description={shop ? "Use the physical address where repairs take place." : "Create the shop first, then add its service address."}>
    <form className="operational-form" onSubmit={submit}>
      {shop ? <BusinessAddressField scope={shop.id} value={address} onChange={setAddress} request={api} disabled={saving} /> :
        <FormField label="Shop name" required><input required minLength={2} maxLength={120} value={name} onChange={event=>setName(event.target.value)} /></FormField>}
      {shop?.saved && <p>Changing this address will require another tax review. Issued documents stay unchanged.</p>}
      {error && <p role="alert">{error}</p>}
      <Button variant="primary" type="submit" disabled={saving || (shop ? address.trim() === shop.address : name.trim().length < 2)}>{saving ? "Saving…" : shop ? "Save shop address" : "Create shop"}</Button>
    </form>
  </FormCard>;
}

export function SetupWorkspace({ companyId, identity, completed, onEdit, onFinish, onDefer, onAdvanced, onBusy, busy, error, conflict, onReload }) {
  const [view,setView] = useState(setupView);
  const [shops,setShops] = useState(null);
  const [preferences,setPreferences] = useState(null);
  const [failure,setFailure] = useState("");
  const serial = useRef(0);
  const heading = useRef(null);
  function go(screen, id = "") {
    const url = new URL(window.location.href);
    for (const [key,value] of [["setupPage",screen === "home" ? "" : screen],["setupShop",id]]) {
      if (value) url.searchParams.set(key,value); else url.searchParams.delete(key);
    }
    window.history.replaceState(window.history.state,"",url);
    setView({screen,id});
    heading.current?.scrollIntoView({block:"start"});
    heading.current?.focus({preventScroll:true});
  }
  async function load() {
    const request = ++serial.current;
    const query = "?" + new URLSearchParams({companyId});
    try {
      const [rows, prefs] = await Promise.all([api("/api/admin/location-taxes"+query),api("/api/admin/business-setup/preferences"+query)]);
      if (request !== serial.current) return;
      setShops(rows.locations.filter(shop=>shop.companyId===companyId));
      setPreferences(prefs.preferences);
      setFailure("");
    } catch (reason) {
      if (request === serial.current) setFailure(reason.message);
      throw reason;
    }
  }
  const refresh = () => load().catch(()=>{});
  useEffect(() => {
    refresh();
    const sync = () => setView(setupView());
    window.addEventListener("popstate",sync);
    return () => { serial.current++; window.removeEventListener("popstate",sync); };
  },[companyId]);
  if (failure) return <FormCard title="Could not refresh setup"><p role="alert">{failure}</p><Button onClick={refresh}>Retry</Button></FormCard>;
  if (!shops) return <p role="status">Checking shops…</p>;
  const {total,addressed,taxed,ready,next,complete} = shopProgress(shops,preferences);
  const shop = shops.find(row=>row.id===view.id);
  const counts = n => n+" of "+total;
  const stages = [
    ["business","Business information",identity.legalName],
    ["shops","Shops and locations",counts(addressed)+" addresses entered"],
    ["taxes","Shop taxes",counts(taxed)+" saved"],
    ["preferences","Billing preferences",preferences ? "Saved" : "Choose defaults"],
    ["documents","Estimates and invoices",counts(ready)+" ready to bill"],
    ["review","Final review",complete ? "Ready" : counts(ready)+" shops ready"]
  ];
  const returnTo = screen => <Button disabled={busy} onClick={()=>go(screen)}>Back to {screen==="home" ? "setup" : screen}</Button>;
  function panel() {
    switch(view.screen) {
      case "shops":
        return <FormCard title="Shops and locations" description="A missing address only holds up that shop. Automatic tax lookup will check each address.">
          {shops.map(row=><div className="setup-row" key={row.id}><div><strong>{row.name}</strong><small>{row.address || "Address needed"}</small></div>
            <Button aria-label={(row.address ? "Edit address for " : "Add address for ")+row.name} onClick={()=>go("address",row.id)}>{row.address ? "Edit" : "Add address"}</Button></div>)}
          <div className="setup-actions"><Button onClick={()=>go("add")}>Add location</Button><Button variant="primary" disabled={!addressed} onClick={()=>go("taxes")}>Continue with {addressed} {addressed===1?"shop":"shops"}</Button></div>
        </FormCard>;
      case "add":
      case "address":
        if (view.screen==="address" && !shop) break;
        return <ShopAddress key={view.id} companyId={companyId} shop={view.screen==="add"?null:shop} onBusy={onBusy} onSaved={async id=>{await load(); go(id?"address":"shops",id);}} />;
      case "taxes":
        return <ShopTaxReview locations={shops} onEdit={row=>go(row.address?"tax":"address",row.id)} onRefresh={load} onBusyChange={onBusy} onDone={()=>go("preferences")}/>;
      case "tax":
        if (!shop) break;
        return <LocationTaxForm key={shop.id} location={shop} onSaved={refresh}/>;
      case "preferences":
        return <BillingPreferences onBusyChange={onBusy} companyId={companyId} locations={shops} onRefresh={load} onDone={()=>go("documents")} />;
      case "documents":
        return <FormCard title="Estimates and invoices" description="Check the address and sample documents before publishing each shop’s billing settings.">
          {shops.map(row=><div className="setup-row" key={row.id}><div><strong>{row.name}</strong><small>{row.address || "Address needed"}</small><small>{canBill(row) ? "Ready to bill" : taxSelected(row) ? "Publish billing profile" : "Taxes need review"}</small></div>
            <Button aria-label={(row.address?"Preview ":"Add address for ")+row.name} onClick={()=>go(row.address?"document":"address",row.id)}>{row.address?"Preview":"Add address"}</Button></div>)}
          <div className="setup-actions"><Button variant="primary" onClick={()=>go("review")}>Final review</Button></div>
        </FormCard>;
      case "document":
        if (!shop) break;
        return <BusinessSetupBilling key={shop.id} embedded companyId={companyId} location={shop} locations={shops} preferences={preferences}
          onTaxes={()=>go("tax",shop.id)} onPublished={refresh} />;
      case "review":
        return <FormCard title="Final review" description={counts(ready)+" shops ready for customer billing. Workorders can continue at all shops."}>
          {shops.map(row=><div className="setup-row" key={row.id}><div><strong>{row.name}</strong>
            <small>Tax {taxSelected(row)?"saved":"pending"} · Billing {canBill(row)?"ready":"pending"}</small></div>
            {!canBill(row) && <Button aria-label={"Complete setup for "+row.name} onClick={()=>go(!row.address?"address":taxSelected(row)?"document":"tax",row.id)}>Continue</Button>}</div>)}
          {!complete && <p>Unfinished shops will stay pending. Finishing here won’t turn billing on for them.</p>}
          <div className="setup-actions"><Button variant="primary" disabled={busy} onClick={onFinish}>{complete ? "Finish setup" : ready ? "Finish with "+ready+" ready" : "Return to workorders"}</Button></div>
        </FormCard>;
      case "home":
        return <>
          <FormCard title={completed ? (complete ? "Setup complete" : "Business details saved") : "Customer billing"} description={counts(ready)+" shops ready for customer billing"}>
            {completed && <p role="status">Fleet maintenance ready.</p>}
            {completed && !complete && <p>Customer billing is still pending at {total-ready} shops.</p>}
            {complete && <p>Customer billing ready. Your saved document and tax settings are unchanged.</p>}
            {stages.map(([id,label,detail])=><button key={id} type="button" aria-label={label} className="setup-row setup-link" disabled={busy}
              onClick={()=>id==="business"?onEdit():go(id)}><strong>{label}</strong><span>{detail} ›</span></button>)}
            <div className="setup-actions">
              {!complete && !completed && <Button disabled={busy} onClick={onDefer}>Set up later</Button>}
              <Button variant="primary" disabled={busy} onClick={()=>go(next)}>Continue setup</Button>
            </div>
          </FormCard>
          <details className="setup-advanced"><summary>Advanced settings</summary>
            <p>Manage a manual company default or a selected location. Existing shop overrides take priority.</p>
            <Button disabled={busy} onClick={onAdvanced}>Set up billing</Button>
          </details>
        </>;
    }
    return <p role="alert">This shop is unavailable. Return to setup and choose another shop.</p>;
  }
  return <div ref={heading} tabIndex={-1} className="guided-setup">
    {view.screen !== "home" && <div className="setup-actions">{returnTo(view.screen==="tax"?"taxes":["address","add"].includes(view.screen)?"shops":view.screen==="document"?"documents":"home")}
      {view.screen!=="document" && view.screen!=="review" && <Button disabled={busy} onClick={()=>go("review")}>Review progress</Button>}</div>}
    {error && <p role="alert">{error}</p>}{conflict && <Button onClick={onReload}>Reload saved setup</Button>}
    {panel()}
  </div>;
}
