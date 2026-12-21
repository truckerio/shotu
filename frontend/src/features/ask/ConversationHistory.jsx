import { ChevronDown, Edit05, Pin01 } from "@untitledui/icons";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { askRequest } from "./pinned-reports.js";

const sections = ["Pinned", "Recents"];

function readCollapsed(key) {
  try {
    const saved = key && JSON.parse(localStorage.getItem(key));
    return sections.filter(name => saved?.includes(name));
  } catch { return []; }
}

function measureTitle(event) {
  const button = event.currentTarget;
  const viewport = button.querySelector(".ask-history-title");
  const text = viewport.firstElementChild;
  // The second copy begins one full title and a gap after the first.
  const width = text.getBoundingClientRect().width - parseFloat(getComputedStyle(text).paddingRight);
  button.style.setProperty("--history-duration", (width + 24) / 80 + "s");
  button.dataset.overflow = String(width > viewport.clientWidth + 1);
}

function ChatRow({ item, company, selected, onSelect, onPin, pending }) {
  const titleId = useId();
  const name = item.title?.trim();
  const title = (!name || /^new (conversation|chat)$/i.test(name) ? "Untitled chat" : name)
    + (company ? " · " + company : "");
  const action = item.pinnedAt ? "Unpin chat" : "Pin chat";
  return <div className="ask-chat-row" data-id={item.id}>
    <button type="button" className="ask-chat-pin" aria-label={action} title={action}
      aria-describedby={titleId} aria-pressed={Boolean(item.pinnedAt)} aria-disabled={pending}
      onClick={event => onPin(item, event.currentTarget)}>
      <Pin01 aria-hidden="true" />
    </button>
    <button type="button" className="ask-chat-select" title={title} aria-label={title}
      aria-current={selected ? "page" : undefined} onMouseEnter={measureTitle} onFocus={measureTitle}
      onClick={() => onSelect(item.id, item.companyId)}>
      <span className="ask-history-title" id={titleId}>
        <span className="ask-history-title-text" data-title={title}>{title}</span>
      </span>
    </button>
  </div>;
}

export function ConversationHistory({ ownerId, threads, activeId, companyName, onSelect, onNew, panel, children }) {
  const key = ownerId && "ask.history.collapsed." + ownerId;
  const [collapsed, setCollapsed] = useState(() => readCollapsed(key));
  const [pending, setPending] = useState(null);
  const [error, setError] = useState("");
  const nav = useRef(null);
  const moveFocus = useRef(null);
  const id = useId();
  function toggle(name) {
    const next = collapsed.includes(name) ? collapsed.filter(value => value !== name) : [...collapsed, name];
    setCollapsed(next);
    try { if (key) localStorage.setItem(key, JSON.stringify(next)); } catch { /* Session-only preference. */ }
  }
  async function pin(item, button) {
    if (pending) return;
    setPending(item.id);
    setError("");
    try {
      const { conversation } = await askRequest('/conversations/' + encodeURIComponent(item.id) + '/pin', {
        method: "POST", body: JSON.stringify({ pinned: !item.pinnedAt }),
      });
      if (document.activeElement === button) moveFocus.current = { button, id: item.id, pinned: !item.pinnedAt };
      window.dispatchEvent(new CustomEvent("ask-chat-pin", { detail: conversation }));
    } catch (err) {
      setError(err.message);
    } finally { setPending(null); }
  }
  useLayoutEffect(() => {
    const move = moveFocus.current;
    if (!move || move.button.isConnected) return;
    moveFocus.current = null;
    if (document.activeElement !== document.body) return;
    const target = Array.from(nav.current.querySelectorAll(".ask-chat-row")).find(row => row.dataset.id === move.id);
    (target?.querySelector(".ask-chat-pin") || nav.current.querySelectorAll(".ask-history-toggle")[move.pinned ? 0 : 1])?.focus();
  }, [threads]);
  useLayoutEffect(() => {
    const selected = nav.current.querySelector("[aria-current]");
    selected?.scrollIntoView({ block: "nearest" });
  }, [activeId, collapsed]);
  return <>
    <button type="button" className="ask-new-chat" onClick={onNew}><Edit05 aria-hidden="true" />{panel ? "New conversation" : "New chat"}</button>
    <nav ref={nav} className="ask-history" aria-label="Conversation history">
      {error && <p role="alert">{error}</p>}
      {threads && sections.map((name, index) => {
        const expanded = !collapsed.includes(name);
        const rows = threads.filter(item => Boolean(item.pinnedAt) === (index === 0));
        const field = index === 0 ? "pinnedAt" : "updatedAt";
        rows.sort((a,b) => Date.parse(b[field]) - Date.parse(a[field]));
        return <section key={name} className="ask-history-section">
          <button type="button" className="ask-history-toggle" aria-expanded={expanded} aria-controls={id+name}
            onClick={() => toggle(name)}>{name}<ChevronDown aria-hidden="true" /></button>
          <div id={id+name} hidden={!expanded}>
            {expanded && rows.map(item => <ChatRow key={item.id} item={item} selected={item.id === activeId}
              company={companyName(item)} onSelect={onSelect} onPin={pin} pending={Boolean(pending)} />)}
          </div>
        </section>;
      })}
      {children}
    </nav>
  </>;
}
