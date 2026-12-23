import { useEffect, useRef } from "react";
import { currentRouteParams, replaceRouteSearch } from "../../app/routes/route-state.js";
import "./labor-date-dialog.css";

export function LaborDateDialog({ workorderId, serial, controller }) {
  const dialog = useRef(null);
  const route = currentRouteParams();
  const date = route.get("laborDate");
  const selected = route.get("workorder") === workorderId && route.get("section") === "parts"
    && /^\d{4}-\d{2}-\d{2}$/.test(date);

  useEffect(() => {
    if (selected) dialog.current.showModal();
  }, [selected, date, workorderId]);

  if (!selected) return null;

  function dismiss() {
    const params = currentRouteParams();
    if (params.get("workorder") !== workorderId || params.get("laborDate") !== date) return;
    params.delete("laborDate");
    replaceRouteSearch(`?${params}`);
  }

  const entries = controller.view?.entries.filter(entry => entry.date === date) || [];
  const minutes = entries.reduce((sum, entry) => sum + Number(entry.minutes), 0);
  return <dialog className="labor-date-dialog" ref={dialog} onClose={dismiss} aria-labelledby="labor-date-title">
    <h2 id="labor-date-title">Labor · {serial}</h2>
    <p>{date}{entries.length > 0 && <strong> · {minutes} min</strong>}</p>
    {!controller.ready ? <p role="status">Loading time entries…</p>
      : controller.error ? <p role="alert">{controller.error}</p>
      : !entries.length ? <p>No time entries available for this date.</p>
      : entries.map(entry => <article key={entry.id}>
          <div><span>{entry.mechanicName || "Mechanic"}</span><strong>{entry.minutes} min</strong></div>
          {entry.note && <p>{entry.note}</p>}
        </article>)}
    <form method="dialog"><button type="submit">Close</button></form>
  </dialog>;
}
