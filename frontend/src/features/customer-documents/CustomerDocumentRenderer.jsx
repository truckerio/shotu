import { useLayoutEffect, useRef, useState } from "react";
import { customerDocumentMoney, customerDocumentProjection, customerDocumentUnitPrice } from "./customer-document-model.js";
import "./customer-document.css";

export function terminalInvoiceLabel(status) {
  return { voided: "Invoice voided", superseded: "Invoice superseded" }[status] || "";
}

export function CustomerDocumentRenderer({ projection: source, invoiceStatus }) {
  const viewportRef = useRef(null);
  const paperRef = useRef(null);
  const [layout, setLayout] = useState({ scale: 1, height: 0 });
  useLayoutEffect(() => {
    const fit = () => {
      const scale = Math.min(1, viewportRef.current.clientWidth / 794);
      const height = paperRef.current.offsetHeight * scale;
      setLayout((current) => current.scale === scale && current.height === height ? current : { scale, height });
    };
    const observer = new ResizeObserver(fit);
    observer.observe(viewportRef.current);
    observer.observe(paperRef.current);
    fit();
    return () => observer.disconnect();
  }, []);
  const projection = customerDocumentProjection(source);
  const label = projection.type === "invoice" ? "Invoice" : "Estimate";
  const terminal = projection.type === "invoice" ? terminalInvoiceLabel(invoiceStatus) : "";
  return <div className="customer-document-viewport" ref={viewportRef}>
    {terminal ? <p role="status">{terminal}</p> : null}
    <div className="customer-document-page-frame" style={{ width: 794 * layout.scale, height: layout.height }}>
    <article ref={paperRef} style={{ transform: `scale(${layout.scale})` }} className="customer-document" aria-label={`${label} ${projection.number}`}>
    <header className="customer-document-header">
      <div><p className="customer-document-kicker">{label}</p><h1>{projection.number}{projection.revision ? ` · ${projection.revision}` : ""}</h1><p>{terminal ? "Historical copy" : projection.status.replaceAll("_", " ")}</p></div>
      <address>{/^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/]+=*$/.test(projection.shop.logoUrl || "") && <img src={projection.shop.logoUrl} alt="Shop logo" style={{maxWidth:120,maxHeight:64,objectFit:"contain"}}/>}<strong>{projection.shop.name || "Shop"}</strong>{projection.shop.address ? <span>{projection.shop.address}</span> : null}{projection.shop.phone ? <span>{projection.shop.phone}</span> : null}</address>
    </header>
    <section className="customer-document-identities" aria-label="Repair details"><div><h2>Prepared for</h2><p>{projection.customer.name || "—"}</p></div><div><h2>Unit</h2><p>{projection.unit.name || "—"}</p>{projection.unit.detail ? <small>{projection.unit.detail}</small> : null}</div></section>
    {projection.concern ? <section className="customer-document-concern"><h2>Repair request</h2><p>{projection.concern}</p></section> : null}
    <section className="customer-document-lines"><h2>{projection.type === "invoice" ? "Work performed" : "Proposed work"}</h2><div role="table" aria-label={`${label} line items`}><div className="customer-document-line customer-document-line-head" role="row"><span role="columnheader">Description</span><span role="columnheader">Qty</span><span role="columnheader">Unit price</span><span role="columnheader">Amount</span></div>{projection.lines.map((line) => <div className="customer-document-line" role="row" key={line.id}><span role="cell">{line.kind ? <small className="customer-document-line-kind">{line.kind === "labor" ? "Labour" : line.kind === "part" ? "Parts" : line.kind}</small> : null}{line.description}</span><span role="cell">{line.quantity} {line.unit}</span><span role="cell"><span className="customer-document-rate-label" aria-hidden="true">× </span>{customerDocumentUnitPrice(line, projection.currency)}</span><strong role="cell">{customerDocumentMoney(line.gross ?? line.amount, projection.currency)}</strong></div>)}</div></section>
    <section className="customer-document-total" aria-label="Document total"><dl><div><dt>Subtotal</dt><dd>{customerDocumentMoney(projection.subtotal, projection.currency)}</dd></div>{Number(projection.discount) ? <div><dt>Discount</dt><dd>−{customerDocumentMoney(projection.discount, projection.currency)}</dd></div> : null}<div><dt>{projection.type === "estimate" ? "Estimated tax" : "Tax"}</dt><dd>{customerDocumentMoney(projection.tax, projection.currency)}</dd></div><div className="customer-document-grand-total"><dt>{projection.type === "estimate" ? "Estimated total" : terminal ? "Original invoice total" : "Amount due"}</dt><dd>{customerDocumentMoney(projection.total, projection.currency)}</dd></div></dl></section>
    {projection.terms || projection.authorizationText || projection.warrantyText || projection.footer ? <footer className="customer-document-notes" aria-label="Terms and notes">
      <dl>{[["Terms", projection.terms], ["Authorization", projection.authorizationText], ["Warranty", projection.warrantyText]].filter(([, text]) => text).map(([title, text]) => <div key={title}><dt>{title}</dt><dd>{text}</dd></div>)}</dl>
      {projection.footer ? <p className="customer-document-thanks">{projection.footer}</p> : null}
    </footer> : null}
  </article>
    </div>
  </div>;
}
