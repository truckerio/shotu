import { createContext, lazy, Suspense, useContext, useEffect, useState } from "react";
import { ModalFrame } from "../components/ui/ModalFrame.jsx";
import { Button } from "../components/ui/Button.jsx";
import { AnchoredSelect } from "../components/forms/AnchoredSelect.jsx";
import "./ask-assistant.css";

const AskContext = createContext(null);
const AskWorkspace = lazy(() => import("../features/ask/AskWorkspace.jsx").then(module => ({ default: module.AskWorkspace })));
export function useAskCompanyRole(companyId) {
  return useContext(AskContext)?.memberships?.find(entry => entry.companyId === companyId)?.role;
}

export function useOpenAskAssistant() {
  const assistant = useContext(AskContext);
  return assistant ? () => assistant.setOpen(true) : null;
}

export function AskAssistantButton() {
  const openAsk = useOpenAskAssistant();
  if (!openAsk) return null;
  return <Button className="ask-assistant-launcher" onClick={openAsk} aria-haspopup="dialog">Ask</Button>;
}

export function AskAssistantProvider({ actor, children }) {
  const [open, setOpen] = useState(false);
  const [scope, setScope] = useState(null);
  const [companyId, setCompanyId] = useState("");
  const [error, setError] = useState("");
  const workorderId = open ? new URLSearchParams(window.location.search).get("workorder") : null;
  const context = workorderId && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(workorderId) ? { kind: "workorder", id: workorderId } : undefined;
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setError("");
    fetch("/api/ask/context", { credentials: "same-origin" }).then(async response => {
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message || "Ask is unavailable.");
      if (!cancelled) { setScope(body); setCompanyId(current => body.companies?.some(company => company.id === current) ? current : body.companies?.[0]?.id || ""); }
    }).catch(error => { if (!cancelled) setError(error.message); });
    return () => { cancelled = true; };
  }, [open]);
  const enabled = actor && !actor.isKiosk && !actor.kiosk;
  return <AskContext.Provider value={enabled ? { setOpen, memberships: actor.companyMemberships } : null}>{children}{enabled ? <ModalFrame isOpen={open} onOpenChange={setOpen} ariaLabel="Ask assistant" overlayClassName="ask-assistant-overlay" modalClassName="ask-assistant-modal" dialogClassName="ask-assistant-dialog">
    <div className="ask-assistant-toolbar">{scope?.companies?.length > 1 ? <AnchoredSelect label="Company" value={companyId} onChange={setCompanyId} options={scope.companies.map(company => ({value:company.id,label:company.name}))} /> : <span>Ask</span>}<Button onClick={() => setOpen(false)}>Close</Button></div>
    {error ? <p role="alert">{error}</p> : scope ? <Suspense fallback={<p role="status">Loading Ask…</p>}><AskWorkspace locations={scope.locations || []} companyId={companyId} context={context} variant="panel" /></Suspense> : <p role="status">Loading Ask…</p>}
  </ModalFrame> : null}</AskContext.Provider>;
}
