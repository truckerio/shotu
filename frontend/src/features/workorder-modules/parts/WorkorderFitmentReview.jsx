import { useEffect, useState } from "react";
import { Button } from "../../../components/ui/Button.jsx";
import { api } from "../../../lib/api.js";

export function WorkorderFitmentReview({ workorderId }) {
  const [result, setResult] = useState(null);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const endpoint = `/api/office/workorders/${encodeURIComponent(workorderId)}/part-fitment`;

  useEffect(() => {
    const controller = new AbortController();
    api(endpoint, { signal: controller.signal }).then((data) => {
      if (!controller.signal.aborted) setResult(data);
    }).catch((failure) => {
      if (!controller.signal.aborted) setError(failure.message || "Could not load installed part compatibility.");
    });
    return () => controller.abort();
  }, [endpoint]);

  async function confirm(catalogPartId) {
    setPending(true);
    setError("");
    try {
      setResult(await api(endpoint, { method: "POST", body: JSON.stringify({ catalogPartId }) }));
    } catch (failure) {
      setError(failure.message || "Could not confirm fit.");
    } finally {
      setPending(false);
    }
  }

  if (!result?.parts?.length && !error) return null;

  return (
    <details>
      <summary>Installed part compatibility</summary>
      {error ? <p role="alert">{error}</p> : null}
      <ul>
        {result?.parts?.map((part) => (
          <li key={part.catalogPartId}>
            <strong>{part.partNumber} · {part.manufacturer}</strong>
            <div>{part.label}</div>
            {part.confirmed ? <span role="status">Confirmed fit</span> : <span>Previously used</span>}
            {!part.confirmed && result.canConfirm ? (
              <Button type="button" disabled={pending} onClick={() => confirm(part.catalogPartId)}>
                Confirm fit for this configuration
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
    </details>
  );
}
