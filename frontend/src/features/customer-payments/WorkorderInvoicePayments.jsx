import { useEffect, useRef, useState } from "react";
import { api } from "../../lib/api.js";
import { Button } from "../../components/ui/Button.jsx";
import { DatePicker } from "../../components/forms/DatePicker.jsx";
import { Dropdown } from "../../components/forms/Dropdown.jsx";
import { downloadCustomerDocument } from "../customer-documents/customer-document-export.js";
import { CustomerPaymentSummary, paymentMoney } from "./CustomerPaymentSummary.jsx";

const methods = {
  cash: "Cash",
  card: "Card",
  bank_transfer: "Bank transfer",
  check: "Check",
  other: "Other",
};
const titles = {
  receipt: "Record payment",
  refund: "Record refund",
  reversal: "Correct receipt",
  opening_confirmed: "Confirm payment history",
};
const entryTitles = {
  receipt: "Payment received",
  refund: "Refund recorded",
  reversal: "Receipt corrected",
  opening_confirmed: "History reconciled",
};

function PaymentForm({ form, payer, currency, calendarDate, busy, needsRefresh, onChange, onCancel, onSave }) {
  const startingField = useRef(null);
  useEffect(() => { startingField.current?.focus(); }, []);
  const { kind, fields } = form;
  const asksAmount = kind === "receipt" || kind === "refund";
  const asksDate = kind !== "opening_confirmed";
  const dateLabel = kind === "reversal" ? "Correction date" : kind === "refund" ? "Refund date" : "Date received";
  const incomplete = (asksAmount && !fields.method) || (asksDate && !fields.date);
  const change = ({ target }) => onChange(target.name, target.value);
  return <form className="customer-payment-form" aria-label={titles[kind]} onSubmit={onSave}>
    <h3>{titles[kind]}</h3>
    <fieldset disabled={busy}>
      {asksAmount ? <>
        <label>Amount ({currency})<input ref={startingField} name="amount" inputMode="decimal" required
          pattern="[0-9]+([.][0-9]{1,4})?" maxLength={19} value={fields.amount} onChange={change} /></label>
        <label>Method<Dropdown aria-label="Method" name="method" required disabled={busy} value={fields.method} onChange={change}>
          <option value="">Select method</option>
          {Object.entries(methods).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </Dropdown></label>
      </> : null}
      {asksDate ? <label>{dateLabel}
        <DatePicker aria-label={dateLabel} autoFocus={!asksAmount} name="date" required disabled={busy} max={calendarDate}
          value={fields.date} onChange={change} />
      </label> : null}
      {kind === "receipt" ? <details>
        <summary>Payer and reference</summary>
        <label>Payer (optional)<input name="payer" placeholder={payer} maxLength={240} value={fields.payer} onChange={change} /></label>
        <label>Reference (optional)<input name="reference" maxLength={120} value={fields.reference} onChange={change} /></label>
      </details> : null}
      {kind === "refund" ? <label>Reference (optional)<input name="reference" maxLength={120} value={fields.reference} onChange={change} /></label> : null}
      {kind === "opening_confirmed" ? <p>Confirm that you reviewed prior records and entered all payments and refunds for this invoice.</p> : null}
      {kind === "reversal" ? <p>This corrects the original receipt. Record any replacement payment separately.</p> : null}
      {kind !== "receipt" ? <label>Reason<textarea ref={asksDate ? undefined : startingField} name="reason" required rows={2}
        maxLength={500} value={fields.reason} onChange={change} /></label> : null}
    </fieldset>
    <div className="customer-payment-actions">
      <Button variant="primary" type="submit" disabled={busy || needsRefresh || incomplete}>{busy ? "Saving…" : titles[kind]}</Button>
      <Button variant="secondary" type="button" onClick={onCancel} disabled={busy}>Cancel</Button>
    </div>
  </form>;
}

function PaymentEntry({ entry, adjustments, currency, canManage, working, onStart, onExport }) {
  const isReceipt = entry.kind === "receipt";
  const refunded = adjustments.reduce((sum, adjustment) => sum + toTenThousandths(adjustment.amount), 0n);
  const refundable = isReceipt && refunded < toTenThousandths(entry.amount);
  return <li>
    <details>
      <summary>{entryTitles[entry.kind]}{entry.kind !== "opening_confirmed" ? ` · ${paymentMoney(entry.amount, currency)}` : ""}
        {entry.date ? <> · <time dateTime={entry.date}>{entry.date}</time></> : null}
      </summary>
      <dl className="customer-payment-details">
        {entry.payer ? <div><dt>Payer</dt><dd>{entry.payer}</dd></div> : null}
        {entry.method ? <div><dt>Method</dt><dd>{methods[entry.method]}</dd></div> : null}
        {entry.reference ? <div><dt>Reference</dt><dd>{entry.reference}</dd></div> : null}
        {entry.reason ? <div><dt>Reason</dt><dd>{entry.reason}</dd></div> : null}
        <div><dt>Recorded by</dt><dd>{entry.actorName || entry.actorId}</dd></div>
        <div><dt>Recorded at</dt><dd><time dateTime={entry.recordedAt}>{new Date(entry.recordedAt).toLocaleString()}</time></dd></div>
        <div><dt>Invoice revision</dt><dd>{entry.revisionNumber}</dd></div>
      </dl>
      {isReceipt ? <div className="customer-payment-actions">
        <Button variant="secondary" type="button" disabled={working} onClick={() => onExport(entry.id)}>Receipt PDF</Button>
        {canManage && refundable ? <Button variant="secondary" type="button" disabled={working} onClick={(event) => onStart("refund", event, entry)}>Record refund</Button> : null}
        {canManage && refunded === 0n ? <Button variant="secondary" type="button" disabled={working} onClick={(event) => onStart("reversal", event, entry)}>Correct receipt</Button> : null}
      </div> : null}
    </details>
  </li>;
}

function toTenThousandths(amount) {
  const [whole, fraction = ""] = amount.split(".");
  return BigInt(whole + fraction.padEnd(4, "0"));
}

export function WorkorderInvoicePayments({ revisionId, canWrite, active = true }) {
  const endpoint = `/api/customer-documents/revisions/${encodeURIComponent(revisionId)}/payments`;
  const [history, setHistory] = useState(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [reload, setReload] = useState(0);
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState(false);
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const [form, setForm] = useState(null);
  const submission = useRef(null);
  const requestInFlight = useRef(false);
  const historyRequest = useRef(null);
  const returnFocus = useRef(null);
  const summaryRef = useRef(null);

  useEffect(() => {
    if (!active) return;
    const cancellation = new AbortController();
    historyRequest.current = cancellation;
    setLoading(true);
    api(endpoint, { signal: cancellation.signal }).then((next) => {
      if (historyRequest.current !== cancellation) return;
      setHistory(next);
      setNeedsRefresh(false);
    }).catch((failure) => {
      if (historyRequest.current === cancellation) {
        setNeedsRefresh(true);
        setError(failure.message);
      }
    }).finally(() => {
      if (historyRequest.current === cancellation) setLoading(false);
    });
    return () => {
      if (historyRequest.current === cancellation) historyRequest.current = null;
      cancellation.abort();
    };
  }, [active, endpoint, reload]);

  function start(kind, event, receipt) {
    returnFocus.current = event.currentTarget;
    submission.current = null;
    setNotice("");
    setError("");
    setForm({
      kind, receiptId: receipt?.id,
      fields: {
        amount: (kind === "receipt" && history.summary.balanceDue && /[1-9]/.test(history.summary.balanceDue))
          ? history.summary.balanceDue : "",
        method: "", date: history.calendarDate, payer: "", reference: "", reason: "",
      },
    });
  }

  function closeForm() {
    setForm(null);
    submission.current = null;
    setError("");
    requestAnimationFrame(() => {
      const previous = returnFocus.current;
      if (previous?.isConnected && !previous.disabled) previous.focus();
      else summaryRef.current?.focus();
    });
  }

  async function save(event) {
    event.preventDefault();
    if (requestInFlight.current || loading || needsRefresh || !form || !history?.current) return;
    requestInFlight.current = true;
    setWorking(true);
    setError("");
    const { kind, fields, receiptId } = form;
    const entry = { kind, currency: history.summary.currency, receiptId };
    if (kind !== "opening_confirmed") entry.date = fields.date;
    if (kind !== "receipt") entry.reason = fields.reason.trim();
    if (kind === "receipt" || kind === "refund") {
      entry.amount = fields.amount.trim();
      entry.method = fields.method;
      entry.reference = fields.reference.trim() || undefined;
    }
    if (kind === "receipt") entry.payer = fields.payer.trim() || undefined;
    const signature = JSON.stringify(entry);
    if (submission.current?.signature !== signature) {
      submission.current = { signature, expectedVersion: history.version, idempotencyKey: crypto.randomUUID() };
    }
    const { expectedVersion, idempotencyKey } = submission.current;
    try {
      const next = await api(endpoint, { method: "POST", body: JSON.stringify({ ...entry, expectedVersion, idempotencyKey }), timeoutMs: 15000 });
      historyRequest.current?.abort();
      historyRequest.current = null;
      setLoading(false);
      setHistory(next);
      closeForm();
      setNotice(kind === "receipt" ? "Payment recorded." : kind === "refund" ? "Refund recorded." : kind === "reversal" ? "Correction recorded." : "Payment history confirmed.");
    } catch (failure) {
      if (failure.code === "CUSTOMER_PAYMENT_STALE") {
        submission.current = null;
        setNeedsRefresh(true);
      }
      setError(failure.details?.issues?.[0]?.message && failure.code === "CUSTOMER_PAYMENT_VALIDATION_ERROR"
        ? failure.details.issues[0].message : failure.message);
    } finally {
      requestInFlight.current = false;
      setWorking(false);
    }
  }

  async function exportPdf(receiptId) {
    if (requestInFlight.current) return;
    requestInFlight.current = true;
    setWorking(true);
    setError("");
    try {
      await downloadCustomerDocument(null, { method: "GET", endpoint: `${endpoint}/export${receiptId ? `?receiptId=${encodeURIComponent(receiptId)}` : ""}` });
    } catch (failure) {
      setError(failure.message);
    } finally {
      requestInFlight.current = false;
      setWorking(false);
    }
  }

  const canRecord = canWrite && history?.canRecord;
  const canManage = canRecord && history?.canManage;
  return <section className="workorder-invoice-payments" aria-label="Invoice payments" tabIndex={-1} ref={summaryRef}>
    {loading && !history ? <p role="status">Loading payments…</p> : null}
    {history?.current ? <CustomerPaymentSummary summary={history.summary} /> : null}
    {history && !history.current ? <p role="status">Open the current Invoice to see payment activity.</p> : null}
    {error ? <p role="alert">{error}</p> : null}
    {error && (!history || needsRefresh) ? <Button variant="secondary" type="button" disabled={loading} onClick={() => {
      setError(""); setReload((attempt) => attempt + 1);
    }}>Refresh payment history</Button> : null}
    {notice ? <p role="status">{notice}</p> : null}
    {history?.current ? <>
      {canRecord && !form ? <div className="customer-payment-actions">
        <Button variant="primary" type="button" onClick={(event) => start("receipt", event)} disabled={working || loading}>Record payment</Button>
      </div> : null}
      {form && canRecord ? <PaymentForm key={form.kind} form={form} payer={history.defaultPayer} currency={history.summary.currency}
        calendarDate={history.calendarDate} busy={working} needsRefresh={needsRefresh || loading}
        onChange={(name, value) => setForm((previous) => ({ ...previous, fields: { ...previous.fields, [name]: value } }))}
        onCancel={closeForm} onSave={save} /> : null}
      {history.entries.length || canManage ? <details className="customer-payment-history">
        <summary>Payment history{history.entries.length ? ` (${history.entries.length})` : ""}</summary>
        {history.entries.length ? <ul>
          {history.entries.map((entry) => <PaymentEntry key={entry.id} entry={entry}
            adjustments={history.entries.filter((candidate) => candidate.receiptId === entry.id)}
            currency={history.summary.currency} canManage={canManage && !form}
            working={working || loading} onStart={start} onExport={exportPdf} />)}
        </ul> : <p>No recorded payments.</p>}
        <div className="customer-payment-actions">
          <Button variant="secondary" type="button" disabled={working || loading} onClick={() => exportPdf()}>Statement PDF</Button>
          {canManage && !history.summary.historyConfirmed && !form
            ? <Button variant="secondary" type="button" disabled={working || loading}
              onClick={(event) => start("opening_confirmed", event)}>Confirm payment history</Button> : null}
        </div>
      </details> : null}
    </> : null}
  </section>;
}
