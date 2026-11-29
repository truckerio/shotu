import { useEffect, useState } from "react";
import { api } from "../../lib/api.js";

export function PartConfigurationHistory({ catalogPartId, configurationKey }) {
  const [result, setResult] = useState(null);
  const unmatched = configurationKey === "unmatched";

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ configurationKey });
    api(`/api/office/inventory/parts/${encodeURIComponent(catalogPartId)}/compatibility-history?${params}`, { signal: controller.signal })
      .then(({ history, workorders = [] }) => {
        if (!controller.signal.aborted) setResult({ history, workorders });
      })
      .catch((error) => {
        if (!controller.signal.aborted) setResult({ error: error.message || "Could not load history." });
      });
    return () => controller.abort();
  }, [catalogPartId, configurationKey]);

  const orders = result?.history ? [
    ...result.history.map((order) => ({ ...order, source: "Odoo service order" })),
    ...result.workorders.map((order) => ({ ...order, source: "Workorder" })),
  ].sort((a, b) => (b.completedAt || b.recordedAt || "").localeCompare(a.completedAt || a.recordedAt || "")) : [];

  const entries = orders.length ? <ul className="inventory-configuration-history-orders">
    {orders.map((order) => {
      const date = order.completedAt || order.recordedAt;
      const odoo = order.source === "Odoo service order";
      return <li key={`${order.source}:${order.orderId}`}>
        <div><strong>{order.source} {order.reference}</strong>{date ? <> · {String(date).slice(0, 10)}</> : null}</div>
        <div>{order.unitName ? `Unit ${order.unitName}` : "Fleet vehicle unavailable"}{order.vehicleUnmapped ? " · Fleet match needed" : null}</div>
        <div>{odoo
          ? "Listed on service order · Installation unverified"
          : order.confirmed ? "Confirmed fit" : "Previously used"}</div>
        {odoo && order.delivered ? <div>Delivery recorded</div> : null}
        {odoo && order.eligiblePartLine === false ? <div>No positive delivery recorded</div> : null}
        {odoo && !order.completedAt ? <div>Completion date unavailable</div> : null}
      </li>;
    })}
  </ul> : null;

  if (unmatched) {
    if (result?.error) return <p role="alert">{result.error}</p>;
    return entries ? <details className="inventory-unmatched-history">
      <summary>Unmatched history</summary>
      {entries}
    </details> : null;
  }

  return (
    <section className="inventory-configuration-history" aria-label="History">
      {!result ? <p role="status">Loading history…</p> : null}
      {result?.error ? <p role="alert">{result.error}</p> : null}
      {result?.history && !orders.length ? <p>No history for this configuration.</p> : null}
      {entries}
    </section>
  );
}
