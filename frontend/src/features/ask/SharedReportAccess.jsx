import { sharedReportSearch } from "../../app/routes/route-state.js";
import { useEffect, useState } from "react";
import { Button } from "../../components/ui/Button.jsx";
import { Dropdown } from "../../components/forms/Dropdown.jsx";
import { SecondaryDetailPanel } from "../../components/ui/SecondaryDetailPanel.jsx";
import { askRequest } from "./pinned-reports.js";

export const sharedReportsPath = "/shared-reports";
export const sharedReportPath = id => `${sharedReportsPath}/${encodeURIComponent(id)}`;
export const sharedJson = body => ({ method: "POST", body: JSON.stringify(body) });

export function sharedReportLink(id) {
  const url = new URL("/", window.location.origin);
  url.search = sharedReportSearch(id);
  return url.href;
}

export function notifySharedReportChange() {
  window.dispatchEvent(new Event("ask-shared-reports-changed"));
}

export function SharedReportAccess({ shared, ensureShared, onClose }) {
  const [report, setReport] = useState(shared);
  const [members, setMembers] = useState(null);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState("view");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const id = report?.id;
  const existingId = shared?.id;

  useEffect(() => {
    if (!existingId) return;
    const controller = new AbortController();
    askRequest(`${sharedReportPath(existingId)}/access`, { signal: controller.signal }).then(payload => {
      if (!controller.signal.aborted) setMembers(payload.members || []);
    }).catch(failure => {
      if (!controller.signal.aborted) setError(failure.message);
    });
    return () => controller.abort();
  }, [existingId]);

  async function mutate(action) {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const current = report || await ensureShared();
      setReport(current);
      const path = `${sharedReportPath(current.id)}/access`;
      await action(path);
      const payload = await askRequest(path);
      setMembers(payload.members || []);
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }

  function grant(event) {
    event.preventDefault();
    void mutate(async path => {
      const result = await askRequest(path, sharedJson({ email: email.trim(), role, notify: event.nativeEvent.submitter?.value !== "link" }));
      setNotice({
        accepted: "Invitation accepted by the mail service.",
        failed: "Access granted. Email could not be sent. You can copy the link below.",
        not_configured: "Access granted. Email is unavailable. You can copy the link below.",
        none: "Access granted. Copy the link below to share it.",
      }[result.delivery] || "Access updated.");
      if (result.delivery !== "failed" && result.delivery !== "not_configured") setEmail("");
    });
  }

  return <SecondaryDetailPanel open eyebrow="Reports" title="Share report" size="compact" onOpenChange={open => { if (!open && !busy) onClose(); }} closeDisabled={busy}>
    <form className="shared-report-form" onSubmit={grant}>
      <label>Teammate email<input type="email" autoComplete="email" maxLength={320} required value={email} onChange={event => setEmail(event.target.value)} /></label>
      <label>Access<Dropdown aria-label="Access" value={role} onChange={event => setRole(event.target.value)}>
        <option value="view">Can view</option><option value="edit">Can edit</option>
      </Dropdown></label>
      <div className="shared-report-buttons">
        <Button type="submit" variant="primary" disabled={busy}>Send email</Button>
        <Button type="submit" value="link" disabled={busy}>Grant access only</Button>
      </div>
    </form>
    {id ? <div className="shared-report-access">
      <label>Report link<input readOnly value={sharedReportLink(id)} onFocus={event => event.target.select()} /></label>
      <div className="shared-report-buttons"><Button disabled={busy} onClick={async () => {
        try { await navigator.clipboard.writeText(sharedReportLink(id)); setNotice("Link copied."); }
        catch { setNotice("Select the report link above to copy it."); }
      }}>Copy link</Button><a className="shared-report-open" href={sharedReportLink(id)}>Open shared report</a></div>
      {!!members?.length && <ul aria-label="People with access">{members.map(member => (
        <li key={member.userId}>
          <span>{member.email}</span>
          <Dropdown aria-label={`Access for ${member.email}`} disabled={busy} value={member.role} onChange={event => {
            const nextRole = event.target.value;
            void mutate(path => askRequest(path, sharedJson({ email: member.email, role: nextRole, notify: false })));
          }}><option value="view">Can view</option><option value="edit">Can edit</option></Dropdown>
          <Button disabled={busy} aria-label={`Remove access for ${member.email}`} onClick={() => void mutate(path => askRequest(`${path}/${encodeURIComponent(member.userId)}`, { method: "DELETE" }))}>Remove</Button>
        </li>
      ))}</ul>}
    </div> : null}
    {notice && <p role="status">{notice}</p>}
    {error && <p role="alert">{error}</p>}
  </SecondaryDetailPanel>;
}
