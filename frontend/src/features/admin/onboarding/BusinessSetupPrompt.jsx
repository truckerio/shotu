import { useEffect, useState } from "react";
import { Button } from "../../../components/ui/Button.jsx";
import { api } from "../../../lib/api.js";
import { businessSetupUrl, shopProgress } from "./business-setup-model.js";

export function BusinessSetupPrompt({ locations = [] }) {
  const scope = JSON.stringify(locations.map(x => [x.company_id || x.companyId, x.id]));
  const [pending, setPending] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    const options = { signal: controller.signal };
    const companies = [...new Set(JSON.parse(scope).map(([id]) => id).filter(Boolean))];
    Promise.all(companies.map(async companyId => {
      try {
        const {setup, billing} = await api("/api/admin/business-setup?" + new URLSearchParams({companyId}), options);
        if (setup?.operatingMode === "fleet_only") return setup.status === "completed" ? null : companyId;
        if (setup && setup.status !== "completed") return companyId;
        const result = await api("/api/admin/location-taxes?" + new URLSearchParams({companyId}), options);
        const shops = result.locations.filter(row => row.companyId === companyId);
        if (!shops.length) return billing.ready ? null : companyId;
        return shopProgress(shops).complete ? null : companyId;
      } catch { return null; }
    })).then(results => {
      if (!controller.signal.aborted) setPending({ scope, companyId: results.find(Boolean) });
    });
    return () => controller.abort();
  }, [scope]);
  if (pending?.scope !== scope || !pending.companyId) return null;
  return <Button className="business-setup-prompt" type="button" onClick={() => window.location.assign(businessSetupUrl(pending.companyId))}>Finish business setup</Button>;
}
