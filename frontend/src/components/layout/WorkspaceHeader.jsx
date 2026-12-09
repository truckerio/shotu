import { ProfileMenu } from "../account/ProfileMenu.jsx";
import { AskAssistantButton } from "../../app/AskAssistant.jsx";
import "./workspace-header.css";

export function WorkspaceHeader({ actor, children, className = "", locale = "en" }) {
  return (
    <header className={`workspace-header ${className}`.trim()}>
      <ProfileMenu actor={actor} compactOnPhone locale={locale} />
      <AskAssistantButton />
      {children ? <div className="workspace-header-actions">{children}</div> : null}
    </header>
  );
}
