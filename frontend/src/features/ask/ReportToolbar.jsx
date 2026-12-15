import { useState } from "react";
import { Pin01, Download01, DotsVertical, Share02, Mail01, Link01, Check } from "@untitledui/icons";
import { Button as AriaButton, Header, Menu, MenuItem, MenuSection, MenuTrigger, Popover } from "react-aria-components";
import { IconButton } from "../../components/ui/IconButton.jsx";
import { askRequest } from "./pinned-reports.js";
import { SharedReportAccess, notifySharedReportChange, sharedJson, sharedReportLink, sharedReportsPath } from "./SharedReportAccess.jsx";

// Drop/pull motion adapted from beUI; see pin-animation.NOTICE.txt.
function ReportPinIcon(props) { return <Pin01 {...props} data-report-pin="" />; }
export function ReportPinButton({ pinned = false, disabled, onClick }) {
  const [motion, setMotion] = useState("");
  return <IconButton icon={ReportPinIcon} label={pinned ? "Unpin report" : "Pin report"} aria-pressed={pinned}
    disabled={disabled} className={`ask-report-pin ${motion}`} onAnimationEnd={() => setMotion("")}
    onClick={() => { setMotion(pinned ? "is-pulling" : "is-inserting"); onClick?.(); }} />;
}

export function ReportMoreMenu({ disabled, onEdit }) {
  return <MenuTrigger><AriaButton className="shared-icon-button is-neutral" aria-label="More report options" title="More report options" isDisabled={disabled}><DotsVertical aria-hidden="true" /></AriaButton>
    <Popover className="ask-toolbar-popover" placement="bottom end"><Menu aria-label="Report options" className="ask-toolbar-menu"><MenuItem onAction={onEdit}>Edit report</MenuItem></Menu></Popover>
  </MenuTrigger>;
}

export function ReportToolbar({ runId, busy, onPin, pinned, pinBusy, onEdit, exportPending, onDownload, csvHref, canShare, shared }) {
  const [accessOpen, setAccessOpen] = useState(false);
  const [localShare, setLocalShare] = useState(null);
  const [copying, setCopying] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const currentShare = shared || localShare;
  const canInvite = Boolean(canShare && !shared || currentShare?.role === "owner");
  const sharing = Boolean(canShare || shared);
  const label = sharing ? "Share report" : "Export report";

  async function ensureShared() {
    if (currentShare) return currentShare;
    const result = await askRequest(sharedReportsPath, sharedJson({ runId }));
    setLocalShare(result.shared);
    notifySharedReportChange();
    return result.shared;
  }

  async function copy() {
    setCopying(true);
    setNotice("");
    setError("");
    try {
      const current = await ensureShared();
      const link = sharedReportLink(current.id);
      try {
        await navigator.clipboard.writeText(link);
        setNotice("Link copied. Only people with access can open it.");
      } catch {
        setNotice("Copy the link below. Only people with access can open it.");
      }
    } catch (failure) {
      setError(failure.message);
    } finally {
      setCopying(false);
    }
  }

  return <div className="ask-report-toolbar" role="group" aria-label="Report actions">
    {onPin ? <ReportPinButton pinned={pinned} disabled={busy || pinBusy} onClick={onPin} /> : null}
    <MenuTrigger>
      <AriaButton className={`shared-icon-button is-neutral${sharing ? " ask-share-trigger" : ""}`} aria-label={label} title={label} isDisabled={busy} aria-busy={exportPending || undefined}>
        {sharing ? <Share02 aria-hidden="true" /> : <Download01 aria-hidden="true" />}
      </AriaButton>
      <Popover className={`ask-toolbar-popover${sharing ? " ask-share-popover" : ""}`} placement="bottom end">
        <Menu aria-label={label} className="ask-toolbar-menu">
          <MenuSection>
            {sharing && <Header>Export</Header>}
            <MenuItem href={csvHref}>Export CSV</MenuItem>
            <MenuItem isDisabled={exportPending} aria-busy={exportPending || undefined} onAction={() => onDownload("pdf")}>Export PDF</MenuItem>
            <MenuItem isDisabled={exportPending} aria-busy={exportPending || undefined} onAction={() => onDownload("xlsx")}>Export Excel</MenuItem>
          </MenuSection>
          {sharing && <MenuSection aria-label="Share">
            {canInvite && <MenuItem textValue="Email" onAction={() => setAccessOpen(true)}><Mail01 aria-hidden="true" />Email</MenuItem>}
            <MenuItem textValue="Copy link" isDisabled={copying} onAction={copy}><Link01 aria-hidden="true" />Copy link</MenuItem>
            {canInvite && currentShare && <MenuItem onAction={() => setAccessOpen(true)}>Manage access</MenuItem>}
          </MenuSection>}
        </Menu>
      </Popover>
    </MenuTrigger>
    {onEdit ? <ReportMoreMenu disabled={pinBusy} onEdit={onEdit} /> : null}
    {accessOpen && <SharedReportAccess shared={currentShare} ensureShared={ensureShared} onClose={() => setAccessOpen(false)} />}
    {(notice || error) && <div className="ask-share-feedback">
      {notice && <div role="status"><Check aria-hidden="true" />{notice}</div>}
      {notice.startsWith("Copy the link") && currentShare && <input aria-label="Report link" readOnly value={sharedReportLink(currentShare.id)} onFocus={event => event.target.select()} />}
      {notice && currentShare && !shared && <a href={sharedReportLink(currentShare.id)}>Open shared report</a>}
      {error && <p role="alert">{error}</p>}
    </div>}
  </div>;
}
