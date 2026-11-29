import { useEffect, useState } from "react";
import { Button } from "../../components/ui/Button.jsx";
import { api } from "../../lib/api.js";

// Accounting availability includes Receiving. Exact physical positions decide
// whether goods can be picked; use that existing read model for put-away help.
export function PartReceivingStatus({ catalogPartId, locationId, uomCode, refreshKey, onPutAway, readOnly = false }) {
  const [state, setState] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    setState(null);
    api(`/api/office/inventory/parts/${encodeURIComponent(catalogPartId)}/locations/${encodeURIComponent(locationId)}/positions`, { signal: controller.signal })
      .then((value) => { if (!controller.signal.aborted) setState(value); })
      .catch(() => { /* Position errors remain actionable in Shelves and bins. */ });
    return () => controller.abort();
  }, [catalogPartId, locationId, refreshKey]);
  const positions = state?.positions || [];
  const receiving = positions.filter((entry) => entry.systemKey === "receiving")
    .reduce((sum, entry) => sum + Number(entry.quantity || 0), 0);
  if (!receiving || state?.reconciliationRequired) return null;
  const movable = positions.filter((entry) => entry.systemKey === "receiving" && entry.isActive && entry.canStore)
    .reduce((sum, entry) => sum + Math.max(0, Number(entry.available || 0)), 0);
  const ready = positions.filter((entry) => entry.isActive && entry.canStore && entry.isPickable && entry.usage === "storage")
    .reduce((sum, entry) => sum + Math.max(0, Number(entry.available || 0)), 0);
  const format = (value) => new Intl.NumberFormat(undefined, { maximumFractionDigits: 3 }).format(value);
  return <div className="inventory-part-receiving-status" role="status">
    <p>{format(receiving)} {uomCode} in receiving · {format(ready)} {uomCode} ready to pick</p>
    {!readOnly && movable > 0 ? <Button type="button" onClick={onPutAway}>Put away</Button> : null}
  </div>;
}
