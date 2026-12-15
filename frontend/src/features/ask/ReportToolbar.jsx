import { useState } from "react";
import { Pin01, Download01, DotsVertical } from "@untitledui/icons";
import { Button as AriaButton, Menu, MenuItem, MenuTrigger, Popover } from "react-aria-components";
import { IconButton } from "../../components/ui/IconButton.jsx";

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
export function ReportToolbar({ runId, busy, onPin, pinned, pinBusy, onEdit, pdfPending, onPdf }) {
  return <div className="ask-report-toolbar" role="group" aria-label="Report actions">
    {onPin ? <ReportPinButton pinned={pinned} disabled={busy || pinBusy} onClick={onPin} /> : null}
    <MenuTrigger><AriaButton className="shared-icon-button is-neutral" aria-label="Export report" title="Export report" isDisabled={busy} aria-busy={pdfPending || undefined}><Download01 aria-hidden="true" /></AriaButton>
      <Popover className="ask-toolbar-popover" placement="bottom end"><Menu aria-label="Export report" className="ask-toolbar-menu">
        <MenuItem href={`/api/ask/runs/${encodeURIComponent(runId)}/export?format=csv`}>Export CSV</MenuItem>
        <MenuItem isDisabled={pdfPending} aria-busy={pdfPending || undefined} onAction={onPdf}>Export PDF</MenuItem>
      </Menu></Popover>
    </MenuTrigger>
    {onEdit ? <ReportMoreMenu disabled={pinBusy} onEdit={onEdit} /> : null}
  </div>;
}
