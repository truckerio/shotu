import { useEffect, useMemo, useState } from "react";
import { Button } from "../../../components/ui/Button.jsx";
import { api } from "../../../lib/api.js";
import { commercialProfileInitialScope } from "../../customer-documents/commercial-profile-navigation.js";
import { CommercialProfileSettings } from "../commercial/CommercialProfileSettings.jsx";
import "./business-setup.css";

export function BusinessSetupBilling({ locations = [], location, companyId: requestedCompany, onBack, onPublished, embedded = false, preferences, onTaxes }) {
  const legacy = commercialProfileInitialScope(locations, window.location.search);
  const companyId = embedded ? requestedCompany : legacy.companyId;
  const locationId = embedded ? location?.id : legacy.locationId;
  const shop = embedded ? location : locations.find(row => row.id === locationId);
  const invalidScope = embedded && (!companyId || !locationId || (shop.companyId || shop.company_id) !== companyId);
  const scopeKey = `${companyId}:${locationId}`;
  const [loaded, setLoaded] = useState(null);
  const data = loaded?.scope === scopeKey ? loaded.data : null;
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  useEffect(() => {
    if (!companyId || invalidScope) return;
    const controller = new AbortController();
    setLoaded(null); setError("");
    api(`/api/admin/business-setup?${new URLSearchParams({ companyId, ...(locationId ? { locationId } : {}) })}`, { signal: controller.signal })
      .then(value => { if (!controller.signal.aborted) setLoaded({ scope: scopeKey, data: value }); })
      .catch(reason => { if (!controller.signal.aborted) setError(reason.message); });
    return () => controller.abort();
  }, [companyId, locationId, scopeKey, reload, invalidScope]);
  const identity = useMemo(() => {
    const company = data?.setup?.shopIdentity || data?.defaults;
    // The company's mailing address may be in a different tax jurisdiction.
    return locationId ? { ...company, address: shop?.address?.trim() || "" } : company;
  }, [data, locationId, shop?.address]);
  if (invalidScope) return <p role="alert">Select a shop in this company.</p>;
  return <>
    <div className={embedded ? "commercial-guided-back" : "admin-content business-setup-billing-back"}>
      {onBack && <Button onClick={onBack}>Back to business setup</Button>}
      {!locationId ? <p className="business-setup-note">Company-wide billing defaults. Existing location settings stay in place.</p> : null}
      {error ? <><p role="alert">{error}</p><Button onClick={() => setReload(value => value + 1)}>Retry setup</Button></> : !data ? <p role="status">Loading billing settings…</p> : null}
    </div>
    {data && <CommercialProfileSettings key={scopeKey} scopeLocked
      locations={embedded ? [shop] : locations.filter(row => (row.company_id || row.companyId) === companyId && (!locationId || row.id === locationId))}
      fixedScope={{companyId,locationId}} initialShopIdentity={identity} guidedShop={embedded ? shop : null}
      onPublished={onPublished} preferences={preferences} onTaxes={onTaxes} />}
  </>;
}
