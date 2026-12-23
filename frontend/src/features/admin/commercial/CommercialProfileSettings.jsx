import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DotsVertical } from "@untitledui/icons";
import { Button as AriaButton, Menu, MenuItem, MenuTrigger, Popover } from "react-aria-components";
import { Dropdown } from "../../../components/forms/Dropdown.jsx";
import { PageHeader } from "../../../components/layout/PageHeader.jsx";
import { Button } from "../../../components/ui/Button.jsx";
import { api } from "../../../lib/api.js";
import { CustomerDocumentRenderer } from "../../customer-documents/CustomerDocumentRenderer.jsx";
import { automaticBinding, sampleDocument } from "./guided-profile.js";
import { CustomerDocumentReports } from "./CustomerDocumentReports.jsx";
import { commercialProfileInitialScope } from "../../customer-documents/commercial-profile-navigation.js";
import { TaxProfileSetup } from "./TaxProfileSetup.jsx";
import { profileForScope, taxRequestKey } from "./tax-setup-model.js";
import "./commercial-profile.css";

function commandKey() { return globalThis.crypto?.randomUUID?.() || `commercial-${Date.now()}-${Math.random()}`; }
function companiesFrom(locations) { return [...new Map(locations.map((l) => [l.company_id || l.companyId, l.company_name || l.companyName || "Company"]).filter(([id]) => id)).entries()].map(([id, name]) => ({ id, name })); }
const TAX_TYPES = [["labor", "Labor"], ["part", "Parts"], ["shop_supply", "Shop supplies"], ["fee", "Fees"], ["core_charge", "Core charges"], ["credit", "Credits"]];
function blank() { return { legalName: "", tradeName: "", address: "", phone: "", email: "", registrationIdentifiers: {}, logoUrl: "", accentColor: "", estimateTerms: "", invoiceTerms: "", warrantyTerms: "", footerTerms: "", authorizationText: "", currency: "USD", taxProfileVersionId: "", maxOfficePercentage: "0", lineTaxPolicy: {}, estimatePrefix: "EST-", estimateDigits: "6", invoicePrefix: "INV-", invoiceDigits: "6", estimateValidityDays: "", expectedVersion: 0, profileId: null }; }
function fromProfile(profile = {}) { const identity = profile.shopIdentity || {}; const terms = profile.documentTerms || {}; const discount = profile.discountPolicy || {}; const numbering = profile.documentNumbering || {}; return { ...blank(), legalName: identity.legalName || "", tradeName: identity.tradeName || "", address: identity.address || "", phone: identity.phone || "", email: identity.email || "", registrationIdentifiers: identity.registrationIdentifiers || {}, logoUrl: identity.logoUrl || "", accentColor: identity.accentColor || "", estimateTerms: terms.estimate || "", invoiceTerms: terms.invoice || "", warrantyTerms: terms.warranty || "", footerTerms: terms.footer || "", authorizationText: profile.authorizationText || "", currency: profile.defaultCurrency || "USD", taxProfileVersionId: profile.taxProfileVersionId || "", maxOfficePercentage: discount.maxOfficePercentage || "0", lineTaxPolicy: profile.lineTaxPolicy || {}, estimatePrefix: numbering.estimate?.prefix || "EST-", estimateDigits: String(numbering.estimate?.digits || 6), invoicePrefix: numbering.invoice?.prefix || "INV-", invoiceDigits: String(numbering.invoice?.digits || 6), estimateValidityDays: profile.estimateValidityDays == null ? "" : String(profile.estimateValidityDays), expectedVersion: profile.version || 0, profileId: profile.profileId || profile.profile_id || null }; }

function ProfileSection({ title, summary, required = false, initiallyOpen = false, children }) {
  return <details className="commercial-profile-section" open={initiallyOpen}>
    <summary><span><h2>{title}</h2><small>{summary}</small></span>{required ? <span className="commercial-profile-required">Required</span> : null}</summary>
    <div className="commercial-profile-section-fields">{children}</div>
  </details>;
}

function seedProfile(profile, identity) {
  const result = fromProfile(profile || undefined);
  if (!identity || (profile && !profile.informationalOnly && profile.profileId)) return result;
  return { ...result, logoUrl: identity.logoUrl || result.logoUrl, legalName: identity.legalName || result.legalName, address: identity.address ?? result.address, phone: identity.phone || result.phone, email: identity.email || result.email };
}

export function CommercialProfileSettings({ locations = [], initialShopIdentity = null, scopeLocked = false, fixedScope, guidedShop, preferences, onPublished, onTaxes }) {
  const binding = automaticBinding(guidedShop);
  const [sampleType, setSampleType] = useState("estimate");
  const approvedId = guidedShop?.saved?.scope === "location" ? guidedShop.saved.profileVersionId : "";
  const guidedBlocked = guidedShop && !binding && (!approvedId || guidedShop.taxSetup?.mode === "automatic" ||
    (guidedShop.taxSetup?.status !== "ready" && guidedShop.taxSetup?.reason !== "commercial_profile_required"));
  const pendingPublish = useRef(null);
  const [taxSaving, setTaxSaving] = useState(false);
  const [taxAvailability, setTaxAvailability] = useState({ scope: "", available: false });
  const [loadedScope, setLoadedScope] = useState("");
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [showReports, setShowReports] = useState(false);
  const [compactView, setCompactView] = useState("form");
  const companies = useMemo(() => companiesFrom(locations), [locations]);
  const initialScope = fixedScope || commercialProfileInitialScope(locations, typeof window === "undefined" ? "" : window.location.search);
  const [companyId, setCompanyId] = useState(initialScope.companyId); const [locationId, setLocationId] = useState(initialScope.locationId); const [draft, setDraft] = useState(blank); const [state, setState] = useState("loading"); const [error, setError] = useState(""); const [message, setMessage] = useState("");
  useEffect(() => {
    if (!companyId && initialScope.companyId) {
      setCompanyId(initialScope.companyId);
      setLocationId(initialScope.locationId);
    }
  }, [companyId, initialScope.companyId, initialScope.locationId]);
  useEffect(() => {
    if (!companyId) { setState("blocked"); return; }
    let active = true;
    setState("loading"); setError(""); setMessage("");
    const params = new URLSearchParams({ companyId, ...(locationId ? { locationId } : {}) });
    const load = profile => {
      if (!active) return;
      const scoped = profileForScope(profile, locationId);
      const seeded = seedProfile(scoped, initialShopIdentity);
      if (approvedId) seeded.taxProfileVersionId = approvedId;
      if (preferences && (!scoped || scoped.informationalOnly)) {
        seeded.authorizationText = preferences.authorizationText || seeded.authorizationText;
        seeded.invoiceTerms = preferences.invoiceTerms || seeded.invoiceTerms;
      }
      setDraft(seeded);
      setLoadedScope(`${companyId}:${locationId}`);
      setState("ready");
    };
    api(`/api/customer-documents/profile?${params}`).then(({ profile }) => load(profile)).catch(reason => {
      if (!active) return;
      if (reason.status === 404) load(null);
      else { setError(reason.message || "Commercial profile could not be loaded."); setState("error"); }
    });
    return () => { active = false; };
  }, [companyId, locationId, initialShopIdentity, approvedId, preferences]);
  const taxScope = `${companyId}:${draft.currency}`;
  const updateTaxAvailability = useCallback((available, id) => setTaxAvailability({ scope: taxScope, available, id }), [taxScope]);
  const taxAvailable = taxAvailability.scope === taxScope && taxAvailability.id === draft.taxProfileVersionId && taxAvailability.available;
  const scopeReady = loadedScope === `${companyId}:${locationId}` && state === "ready";
  const update = (key, value) => setDraft((current) => ({ ...current, [key]: value }));
  const validDiscount = /^(?:0|[1-9]\d?|100)(?:\.\d{1,4})?$/.test(draft.maxOfficePercentage.trim());
  const validDigits = (value) => /^([4-9]|1[0-2])$/.test(value);
  const validValidityDays = !draft.estimateValidityDays || /^(?:[1-9]|[1-9]\d|[12]\d{2}|3[0-5]\d|36[0-5])$/.test(draft.estimateValidityDays);
  const taxMissing = guidedBlocked || (binding
    ? draft.taxProfileVersionId !== binding.id || draft.currency !== "USD"
    : !taxAvailable || !draft.taxProfileVersionId.trim() || TAX_TYPES.some(([key]) => !draft.lineTaxPolicy[key]) || Object.values(draft.lineTaxPolicy).includes("not_configured"));
  const missing = taxSaving || !scopeReady || taxMissing || !companyId || !draft.legalName.trim() || (guidedShop && !draft.address.trim()) || draft.authorizationText.trim().length < 2 || !draft.taxProfileVersionId.trim() || !validDiscount || !draft.estimatePrefix.trim() || !draft.invoicePrefix.trim() || !validDigits(draft.estimateDigits) || !validDigits(draft.invoiceDigits) || !validValidityDays;
  async function publish(event) { event.preventDefault(); if (missing) return; setState("saving"); setError(""); try { const payload = { companyId, locationId: locationId || null, profileId: draft.profileId, expectedVersion: draft.expectedVersion, shopIdentity: { legalName: draft.legalName.trim(), tradeName: draft.tradeName.trim() || null, address: draft.address.trim() || null, phone: draft.phone.trim() || null, email: draft.email.trim() || null, registrationIdentifiers: draft.registrationIdentifiers, logoUrl: draft.logoUrl.trim() || null, accentColor: draft.accentColor.trim() || null }, documentTerms: { estimate: draft.estimateTerms, invoice: draft.invoiceTerms, warranty: draft.warrantyTerms, footer: draft.footerTerms }, authorizationText: draft.authorizationText.trim(), discountPolicy: { maxOfficePercentage: draft.maxOfficePercentage.trim(), reasonRequired: true }, lineTaxPolicy: draft.lineTaxPolicy, ...(binding ? { automaticSetupVersion: binding.version, lineTaxPolicy: null } : {}), documentNumbering: { estimate: { prefix: draft.estimatePrefix.trim(), digits: Number(draft.estimateDigits) }, invoice: { prefix: draft.invoicePrefix.trim(), digits: Number(draft.invoiceDigits) } }, estimateValidityDays: draft.estimateValidityDays ? Number(draft.estimateValidityDays) : null, defaultCurrency: draft.currency, taxProfileVersionId: draft.taxProfileVersionId.trim() }; pendingPublish.current = taxRequestKey(pendingPublish.current, payload, commandKey); const result = await api("/api/admin/customer-document-profiles", { method: "POST", body: JSON.stringify({ ...payload, idempotencyKey: pendingPublish.current.key }) }); pendingPublish.current = null; setDraft(fromProfile(result.profileVersion || result.profile)); setState("ready"); setMessage("Commercial profile published. Existing documents keep their original version."); onPublished?.(result.profileVersion || result.profile); } catch (reason) { setState("ready"); setError(reason.message || "Commercial profile could not be published."); } }
  const advancedMissing = !validDiscount || !draft.estimatePrefix.trim() || !draft.invoicePrefix.trim() || !validDigits(draft.estimateDigits) || !validDigits(draft.invoiceDigits) || !validValidityDays;
  const projection = sampleDocument(draft, sampleType, locationId, preferences);
  const scopeLocations = locations.filter((location) => (location.company_id || location.companyId) === companyId);
  const numberingMissing = !draft.estimatePrefix.trim() || !draft.invoicePrefix.trim() || !validDigits(draft.estimateDigits) || !validDigits(draft.invoiceDigits) || !validValidityDays;
  const busy = state === "loading" || state === "saving";
  return (
    <section className="commercial-profile-settings" data-guided={guidedShop ? "true" : undefined} aria-label="Commercial profile workspace">
      <PageHeader title={guidedShop ? "Shop documents" : "Customer commercial profile"} actions={
        <Button variant="primary" type="submit" form="commercial-profile-form" disabled={missing || state === "loading" || state === "saving"}>
          {state === "saving" ? "Publishing…" : "Publish profile"}
        </Button>
      } />
      {error ? <p role="alert">{error}</p> : null}
      {message ? <p role="status">{message}</p> : null}
      <div className="commercial-profile-compact-views" role="group" aria-label="Profile view">
        <Button type="button" variant={compactView === "form" ? "primary" : "secondary"} aria-pressed={compactView === "form"} onClick={() => setCompactView("form")}>Form</Button>
        <Button type="button" variant={compactView === "preview" ? "primary" : "secondary"} aria-pressed={compactView === "preview"} onClick={() => setCompactView("preview")}>Preview</Button>
      </div>
      <div className="commercial-profile-grid" data-compact-view={compactView}>
        <form id="commercial-profile-form" onSubmit={publish} aria-busy={busy}
          onInvalidCapture={(event) => { event.target.closest("details")?.setAttribute("open", ""); if (event.target.closest("#commercial-profile-advanced")) setShowAdvanced(true); }}>
          <header className="commercial-profile-card-heading"><h2>Profile details</h2>
            <MenuTrigger>
              <AriaButton type="button" className="commercial-profile-more" aria-label="More profile options"><DotsVertical aria-hidden="true" /></AriaButton>
              <Popover className="commercial-profile-menu-popover" placement="bottom end">
                <Menu aria-label="Profile options" className="commercial-profile-menu">
                  <MenuItem id="advanced" onAction={() => setShowAdvanced((value) => !value)}>{showAdvanced ? "Hide advanced settings" : "Show advanced settings"}</MenuItem>
                  <MenuItem id="documents" onAction={() => setShowReports((value) => !value)}>{showReports ? "Hide issued documents" : "View issued documents"}</MenuItem>
                </Menu>
              </Popover>
            </MenuTrigger>
          </header>
          <div className="commercial-profile-form-scroll" role="region" aria-label="Profile form" tabIndex={0}>
            <fieldset className="commercial-profile-edit-fields" disabled={state === "saving"} aria-label="Profile settings">
            {!scopeLocked ? <div className="commercial-profile-scope">
              {companies.length > 1 ? <label>Company<Dropdown aria-label="Profile company" disabled={state === "saving" || taxSaving} value={companyId} onChange={(event) => { setCompanyId(event.target.value); setLocationId(""); }}>{companies.map((company) => <option key={company.id} value={company.id}>{company.name}</option>)}</Dropdown></label> : null}
              <label>Location<Dropdown aria-label="Profile location" disabled={state === "saving" || taxSaving} value={locationId} onChange={(event) => setLocationId(event.target.value)}><option value="">Company default</option>{scopeLocations.map((location) => <option key={location.id || location.location?.id} value={location.id || location.location?.id}>{location.name || location.location?.name}</option>)}</Dropdown></label>
            </div> : null}
          {guidedShop && <p className="commercial-guided-summary"><strong>{guidedShop.name}</strong><br/>Service location · {guidedShop.address || "Address needed"}</p>}
          <ProfileSection title="Shop details" summary={draft.tradeName || draft.legalName || "Not configured"} required={!draft.legalName.trim()} initiallyOpen>
            <label>Legal name<input required value={draft.legalName} onChange={(event) => update("legalName", event.target.value)} /></label>
            <label>Trade name<input value={draft.tradeName} onChange={(event) => update("tradeName", event.target.value)} /></label>
            <label>Address<textarea aria-label="Address" rows="2" value={draft.address} onChange={(event) => update("address", event.target.value)} /></label>
            {guidedShop && draft.address !== guidedShop.address && <p>The document address differs from the service location. {guidedShop.address && <Button type="button" onClick={() => update("address", guidedShop.address)}>Use shop address</Button>}</p>}
            <label>Phone<input type="tel" value={draft.phone} onChange={(event) => update("phone", event.target.value)} /></label>
            <label>Email<input type="email" value={draft.email} onChange={(event) => update("email", event.target.value)} /></label>
            <label>Authorization<textarea required rows="3" value={draft.authorizationText} onChange={(event) => update("authorizationText", event.target.value)} /></label>
          </ProfileSection>
          {guidedBlocked ? <div className="commercial-guided-summary">Review this shop’s taxes before publishing. {onTaxes && <Button type="button" onClick={onTaxes}>Review taxes</Button>}</div>
            : binding ? <p className="commercial-guided-summary"><strong>{guidedShop.saved.name}</strong><br/>Uses approved automatic taxes for this shop.</p>
            : <ProfileSection title="Tax settings" summary={taxMissing ? "Required before publishing" : "Configured · edit tax treatment"} required={taxMissing} initiallyOpen={taxMissing}>
            <TaxProfileSetup key={taxScope} companyId={companyId} currency={draft.currency} selectedId={draft.taxProfileVersionId} onSelect={(value) => update("taxProfileVersionId", value)} onAvailabilityChange={updateTaxAvailability} onBusyChange={setTaxSaving} />
            {TAX_TYPES.map(([key, label]) => <label key={key}>{label}<Dropdown value={draft.lineTaxPolicy[key] || ""} onChange={(event) => update("lineTaxPolicy", { ...draft.lineTaxPolicy, [key]: event.target.value })}><option value="">Unconfigured — choose before publishing</option>{(key === "credit" ? ["zero_rated", "exempt", "out_of_scope"] : ["exclusive", "inclusive", "zero_rated", "exempt", "out_of_scope"]).map((value) => <option key={value} value={value}>{value.replaceAll("_", " ")}</option>)}</Dropdown></label>)}
          </ProfileSection>}
          <div id="commercial-profile-advanced" hidden={!showAdvanced}>
          <h2 className="commercial-profile-advanced-title">Advanced settings</h2>
          <ProfileSection title="Pricing" summary={`${draft.currency} · Discount limit ${draft.maxOfficePercentage}%`} required={!validDiscount}>
            <label>Currency<input required disabled={taxSaving || state === "saving"} value={draft.currency} maxLength="3" onChange={(event) => update("currency", event.target.value.toUpperCase())} /></label>
            <label>Maximum office discount %<input required inputMode="decimal" value={draft.maxOfficePercentage} aria-invalid={!validDiscount} onChange={(event) => update("maxOfficePercentage", event.target.value)} /></label>
          </ProfileSection>
          <ProfileSection title="Document numbering" summary={`${draft.estimatePrefix} / ${draft.invoicePrefix}`} required={numberingMissing}>
            <fieldset className="commercial-profile-numbering"><legend>Estimate numbering</legend>
              <label>Prefix<input aria-label="Estimate prefix" required maxLength="20" value={draft.estimatePrefix} onChange={(event) => update("estimatePrefix", event.target.value)} /></label>
              <label>Digits<input required inputMode="numeric" value={draft.estimateDigits} onChange={(event) => update("estimateDigits", event.target.value)} /></label>
            </fieldset>
            <fieldset className="commercial-profile-numbering"><legend>Invoice numbering</legend>
              <label>Prefix<input aria-label="Invoice prefix" required maxLength="20" value={draft.invoicePrefix} onChange={(event) => update("invoicePrefix", event.target.value)} /></label>
              <label>Digits<input required inputMode="numeric" value={draft.invoiceDigits} onChange={(event) => update("invoiceDigits", event.target.value)} /></label>
            </fieldset>
            <label>Estimate validity (days)<input inputMode="numeric" placeholder="No expiry" value={draft.estimateValidityDays} aria-invalid={!validValidityDays} onChange={(event) => update("estimateValidityDays", event.target.value)} /></label>
          </ProfileSection>
          <ProfileSection title="Document text" summary="Optional terms, warranty and footer">
            <label>Estimate terms<textarea rows="3" value={draft.estimateTerms} onChange={(event) => update("estimateTerms", event.target.value)} /></label>
            <label>Invoice terms<textarea rows="3" value={draft.invoiceTerms} onChange={(event) => update("invoiceTerms", event.target.value)} /></label>
            <label>Warranty terms<textarea rows="3" value={draft.warrantyTerms} onChange={(event) => update("warrantyTerms", event.target.value)} /></label>
            <label>Footer<textarea rows="3" value={draft.footerTerms} onChange={(event) => update("footerTerms", event.target.value)} /></label>
          </ProfileSection>
          </div>
          {showReports ? <section className="commercial-profile-reports"><CustomerDocumentReports companyId={companyId} locationId={locationId} /></section> : null}
          {missing ? <p className="commercial-profile-feedback" role="status">Complete the required shop and tax settings.{advancedMissing ? <> <button type="button" onClick={() => setShowAdvanced(true)}>Review advanced settings</button></> : null}</p> : null}
            </fieldset>
          </div>
        </form>
        <aside aria-label="Document preview">
          <header className="commercial-profile-card-heading commercial-sample-header">
            <h2>Document preview</h2>
            <div role="group" aria-label="Sample document">
              {["estimate","invoice"].map(type => <Button key={type} type="button" aria-pressed={sampleType === type}
                variant={sampleType === type ? "primary" : "secondary"} onClick={() => setSampleType(type)}>{type === "estimate" ? "Estimate" : "Invoice"}</Button>)}
            </div>
          </header>
          <p className="commercial-sample-note">Sample only. Actual tax and totals use the workorder’s items.</p>
          <div className="commercial-profile-preview-scroll" role="region" aria-label="Preview document" tabIndex={0}><CustomerDocumentRenderer projection={projection} /></div>
        </aside>
      </div>
    </section>
  );
}
