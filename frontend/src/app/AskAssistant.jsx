import { createContext, lazy, Suspense, useCallback, useContext, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { ModalFrame } from "../components/ui/ModalFrame.jsx";
import { Check, MessageCircle01, Minus } from "@untitledui/icons";
import { AnchoredSelect } from "../components/forms/AnchoredSelect.jsx";
import "./ask-assistant.css";

const AskContext = createContext(null);
const AskWorkspace = lazy(() => import("../features/ask/AskWorkspace.jsx").then(module => ({ default: module.AskWorkspace })));
export function useAskCompanyRole(companyId) {
  return useContext(AskContext)?.memberships?.find(entry => entry.companyId === companyId)?.role;
}

export function AskAssistantProvider({ actor, children }) {
  const enabled = actor && !actor.isKiosk && !actor.kiosk;
  return (
    <AskContext.Provider value={enabled ? { memberships: actor.companyMemberships } : null}>
      {children}
      {enabled && <FloatingAsk key={actor.id} />}
    </AskContext.Provider>
  );
}

function getNewContext() {
  const workorderId = new URLSearchParams(window.location.search).get("workorder");
  return workorderId && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(workorderId) ? { kind: "workorder", id: workorderId } : undefined;
}

function FloatingAsk() {
  // A stable portal keeps the draft and the single running request alive while
  // the modal unmounts and releases its focus trap, scroll lock and backdrop.
  const [host] = useState(() => document.createElement("div"));
  const attach = useCallback(node => {
    if (node) {
      node.appendChild(host);
      const messages = host.querySelector(".ask-messages");
      if (messages && host.dataset.follow === "true") messages.scrollTop = messages.scrollHeight;
    }
    else {
      const messages = host.querySelector(".ask-messages");
      if (messages) host.dataset.follow = String(messages.scrollHeight - messages.scrollTop - messages.clientHeight < 80);
      host.remove();
    }
  }, [host]);
  const [ready, setReady] = useState(null);
  const [working, setWorking] = useState(false);
  const [link] = useState(() => {
    const params = new URLSearchParams(window.location.search);
    const ids = ["askCompany", "askChat", "askReport"].map(key => params.get(key));
    if (!ids.every(id => id && /^[a-zA-Z0-9_-]{1,80}$/.test(id))) return null;
    return { companyId: ids[0], chatId: ids[1], messageId: ids[2] };
  });
  const [open, setOpen] = useState(Boolean(link));
  const [scope, setScope] = useState(null);
  const [companyId, setCompanyId] = useState(link?.companyId || "");
  const [error, setError] = useState("");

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
  const LauncherIcon = ready ? Check : MessageCircle01;
  const indicator = working && <span className="ask-activity" aria-hidden="true" />;
  return (
    <>
      <button type="button" className="ask-assistant-launcher" aria-label="Ask" aria-busy={working}
        aria-describedby="ask-reply-status" title={working ? "Ask is working" : ready || "Ask"} aria-haspopup="dialog" aria-expanded={open}
        onClick={() => { setReady(null); setOpen(true); }}>
        {indicator || <LauncherIcon aria-hidden="true" />}
        {ready && !working && <span className="ask-ready" aria-hidden="true" />}
      </button>
      <span id="ask-reply-status" role="status" className="ask-reply-status">{!working && ready}</span>
      <ModalFrame isOpen={open} onOpenChange={setOpen} ariaLabel="Ask assistant"
        overlayClassName="ask-assistant-overlay" modalClassName="ask-assistant-modal" dialogClassName="ask-assistant-dialog">
        <div className="ask-window-actions">
          {indicator}
          <button type="button" className="ask-assistant-close" aria-label="Minimize Ask" title="Minimize Ask" onClick={() => setOpen(false)}>
            <Minus aria-hidden="true" />
          </button>
        </div>
        {scope?.companies?.length > 1 && <div className="ask-assistant-toolbar">
          <AnchoredSelect label="Company" value={companyId} onChange={setCompanyId}
            options={scope.companies.map(company => ({value:company.id,label:company.name}))} />
        </div>}
        {error ? <p role="alert">{error}</p> : !scope ? <p role="status">Loading Ask…</p> : null}
        {!error && <div className="ask-window-body" ref={attach} />}
      </ModalFrame>
      {scope && createPortal(
        <Suspense fallback={<p role="status">Loading Ask…</p>}>
          <AskWorkspace locations={scope.locations || []} companyId={companyId} getNewContext={getNewContext}
            initialReport={link} variant="panel" onWorkingChange={setWorking} onReplyReady={open ? undefined : setReady} />
        </Suspense>, host)}
    </>
  );
}
