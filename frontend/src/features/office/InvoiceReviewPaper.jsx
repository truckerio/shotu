import { useState } from "react";
import { Button } from "../../components/ui/Button.jsx";
import { CurrencySelector } from "../../components/forms/CurrencySelector.jsx";
import { Dropdown } from "../../components/forms/Dropdown.jsx";
import { InvoiceDocumentViewer } from "./InvoiceDocumentViewer.jsx";
import { INVOICE_HEADER_FIELDS, invoiceFieldNeedsReview, parseReviewNumber } from "./invoice-extraction-model.js";
import "../inventory/purchase-order-document.css";
import "../inventory/inbound-invoice-document.css";
import "./invoice-review-paper.css";

const lineFields = [
  ["partNumber", "Part number"], ["quantity", "Quantity", "number"], ["unitPrice", "Unit price", "number"],
  ["lineTotal", "Amount", "number"], ["description", "Description"], ["unitOfMeasure", "Unit"],
];

function PaperField({ label, field, type, optional, onChange, lineNumber }) {
  const name = lineNumber ? `${label} line ${lineNumber}` : label;
  const props = { "aria-label": name, value: field?.value ?? "", onChange: event => onChange(event.target.value) };
  const attention = invoiceFieldNeedsReview(field, { optional });
  return <div className="invoice-paper-field" data-attention={attention}>
    <span>{label}</span>
    {type === "currency" ? <CurrencySelector {...props} /> : type === "select" ?
      <Dropdown {...props}><option value="invoice">Invoice</option><option value="credit_memo">Credit memo</option><option value="unknown">Unknown</option></Dropdown>
      : <input {...props} autoFocus={name === "Invoice number"} type={type || "text"} step={type === "number" ? "any" : undefined}
        title={field?.evidence} />}
  </div>;
}

export function InvoiceReviewPaper({ draft, fileName, sourceUrl, mimeType, busy, updateHeader, updateLine,
  addLine, removeLine, catalog, inventoryFacts, actions, error, message, reextract }) {
  const [original, setOriginal] = useState(false);
  const header = (key) => {
    const [, label, type, options] = INVOICE_HEADER_FIELDS.find(([name]) => name === key);
    return <PaperField key={key} field={draft[key]} label={key === "vendorName" ? "Supplier" : label}
      type={type} optional={options?.optional} onChange={value => updateHeader(key, type === "number" ? parseReviewNumber(value) : value)} />;
  };
  const evidence = (key, label, field) => <li key={key}><strong>{label}</strong> · {field?.confidence ?? 0}% {field?.evidence}</li>;
  return <fieldset className="invoice-paper-editor" disabled={busy} aria-label="Edit invoice">
    <header className="purchase-order-document-header">
      <div><p className="purchase-order-document-kicker">{draft.documentType?.value === "credit_memo" ? "Supplier credit memo" : "Supplier invoice"}</p>
        {header("invoiceNumber")}</div>
      <span className="inbound-invoice-state">Editing</span>
    </header>
    <div className="inbound-invoice-source">
      <span>{fileName}</span>
      {sourceUrl ? <button type="button" aria-expanded={original} onClick={() => setOriginal(!original)}>{original ? "Back to invoice" : "View original"}</button> : <span>Original file unavailable</span>}
    </div>
    {original ? <InvoiceDocumentViewer sourceUrl={sourceUrl} fileName={fileName} mimeType={mimeType} /> : null}
    <div hidden={original}>
      <div className="purchase-order-document-facts">{["vendorName", "invoiceDate", "purchaseOrderNumber", "currency"].map(header)}</div>
      <details className="invoice-paper-extra" open={draft.documentType?.value === "unknown" || undefined}>
        <summary>Document type and vendor account</summary>
        <div className="purchase-order-document-facts">{header("documentType")}{header("vendorAccount")}</div>
      </details>
      {draft.lines.map((line, index) => <div className="invoice-paper-row" key={line.id}>
        <div className="invoice-paper-cells">
          {lineFields.map(([name, label, type]) => <PaperField key={name} label={label} field={line[name]} type={type}
            lineNumber={index + 1} onChange={value => updateLine(line.id, name, value, type)} />)}
        </div>
        {inventoryFacts[index]?.offsetLineIndex != null ? <p>Offset with line {inventoryFacts[index].offsetLineIndex + 1} · excluded from inventory</p> : null}
        <button type="button" className="invoice-paper-remove" aria-label={`Remove line ${index + 1}`} onClick={() => removeLine(line.id)}>Remove</button>
        <details><summary>{line.catalogPartId ? "Inventory part matched" : "Match inventory part"}</summary>{catalog(line, index + 1)}</details>
      </div>)}
      {!draft.lines.length && <p>No items were read. Approving now confirms an invoice with no items.</p>}
      <Button type="button" onClick={addLine}>Add missing line</Button>
      <div className="inbound-invoice-totals">{["subtotal", "tax", "shipping", "total"].map(header)}</div>
      <details className="inbound-invoice-notes">
        <summary>Extraction evidence{draft.warnings?.length ? ` · ${draft.warnings.length} notes` : ""}</summary>
        <ul>{draft.warnings?.map((warning, index) => <li key={index}>{warning}</li>)}
          {INVOICE_HEADER_FIELDS.map(([name, label]) => evidence(name, label, draft[name]))}
          {draft.lines.map((line, index) => lineFields.map(([key, label]) => evidence(line.id + key, `Line ${index + 1} · ${label}`, line[key])))}
        </ul>
        {reextract}
      </details>
      {message && <p role="status">{message}</p>}
      {error && <p className="inbound-invoice-error" role="alert">{error}</p>}
      {actions}
    </div>
  </fieldset>;
}
