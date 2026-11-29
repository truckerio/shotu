import { useEffect, useState } from "react";
import { api } from "../../lib/api.js";

export function useVehicleConfigurations(enabled, companyId) {
  const [result, setResult] = useState({ configurations: [], error: "" });
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    setResult({ configurations: [], error: "" });
    const query = companyId ? `?${new URLSearchParams({ companyId })}` : "";
    api(`/api/office/inventory/compatibility-configurations${query}`, { signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted) setResult({ configurations: data.configurations || [], error: "" });
      })
      .catch((error) => {
        if (!controller.signal.aborted) setResult({ configurations: [], error: error.message || "Could not load vehicle configurations." });
      });
    return () => controller.abort();
  }, [enabled, companyId]);
  return result;
}
