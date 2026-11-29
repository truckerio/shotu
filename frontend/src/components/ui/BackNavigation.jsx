import { ArrowLeft } from "@untitledui/icons";
import "./back-navigation.css";

export function BackNavigation({ href, onClick, children, disabled = false }) {
  const content = <><ArrowLeft aria-hidden="true" focusable="false" /><span>{children}</span></>;
  return href && !disabled
    ? <a className="back-navigation" href={href} onClick={onClick}>{content}</a>
    : <button className="back-navigation" type="button" onClick={onClick} disabled={disabled}>{content}</button>;
}
