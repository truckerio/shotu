import { useCallback, useEffect, useState } from "react";

export async function askRequest(path, options = {}) {
  const response = await fetch(`/api/ask${path}`, { credentials: "same-origin", cache: "no-store", ...options, headers: { accept: "application/json", ...(options.body ? { "content-type": "application/json" } : {}), ...options.headers } });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = body.error?.message || body.message || (typeof body.error === "string" ? body.error : "Could not complete this request.");
    throw Object.assign(new Error(message), { status: response.status });
  }
  return body;
}
export function usePinnedReports(companyId) {
  const [state, setState] = useState({ companyId, pins: [], error: "", loading: Boolean(companyId) });
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision(value => value + 1), []);
  useEffect(() => { window.addEventListener("ask-pins-changed", refresh); return () => window.removeEventListener("ask-pins-changed", refresh); }, [refresh]);
  useEffect(() => {
    const controller = new AbortController();
    setState(current => ({ companyId, pins: current.companyId === companyId ? current.pins : [], error: "", loading: Boolean(companyId) }));
    if (companyId) askRequest(`/pins?companyId=${encodeURIComponent(companyId)}`, { signal: controller.signal }).then(payload => {
      if (!controller.signal.aborted) setState({ companyId, pins: payload.pins || [], error: "", loading: false });
    }).catch(error => { if (!controller.signal.aborted) setState({ companyId, pins: [], error: error.message, loading: false }); });
    return () => controller.abort();
  }, [companyId, revision]);
  return { ...(state.companyId === companyId ? state : { pins: [], error: "", loading: Boolean(companyId) }), refresh };
}
