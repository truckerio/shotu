import { createContext, lazy, Suspense, useContext, useEffect, useState } from "react";
import { ModalFrame } from "../components/ui/ModalFrame.jsx";
import { MessageCircle01, XClose } from "@untitledui/icons";
import { AnchoredSelect } from "../components/forms/AnchoredSelect.jsx";
import "./ask-assistant.css";

const AskContext = createContext(null);
const AskWorkspace = lazy(() => import("../features/ask/AskWorkspace.jsx").then(module => ({ default: module.AskWorkspace })));
export function useAskCompanyRole(companyId) {
  return useContext(AskContext)?.memberships?.find(entry => entry.companyId === companyId)?.role;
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
  return (
    <AskContext.Provider value={enabled ? { memberships: actor.companyMemberships } : null}>
      {children}
      {enabled && <>
        <button type="button" className="ask-assistant-launcher" aria-label="Ask" title="Ask"
          aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
          <MessageCircle01 aria-hidden="true" />
        </button>
        <ModalFrame isOpen={open} onOpenChange={setOpen} ariaLabel="Ask assistant"
          overlayClassName="ask-assistant-overlay" modalClassName="ask-assistant-modal" dialogClassName="ask-assistant-dialog">
          <button type="button" className="ask-assistant-close" aria-label="Close" onClick={() => setOpen(false)}>
            <XClose aria-hidden="true" />
          </button>
          {scope?.companies?.length > 1 && <div className="ask-assistant-toolbar">
            <AnchoredSelect label="Company" value={companyId} onChange={setCompanyId}
              options={scope.companies.map(company => ({value:company.id,label:company.name}))} />
          </div>}
          {error ? <p role="alert">{error}</p> : scope ? (
            <Suspense fallback={<p role="status">Loading Ask…</p>}>
              <AskWorkspace locations={scope.locations || []} companyId={companyId} context={context} variant="panel" />
            </Suspense>
          ) : <p role="status">Loading Ask…</p>}
        </ModalFrame>
      </>}
    </AskContext.Provider>
  );
}
