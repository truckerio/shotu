import "./customer-payments.css";

const statusText = {
  not_recorded: "Payment not recorded",
  unpaid: "Unpaid",
  part_paid: "Part paid",
  paid: "Paid",
  credit_owed: "Credit owed",
  voided: "Invoice voided",
};

export function paymentMoney(value, currency) {
  return new Intl.NumberFormat(undefined, { style: "currency", currency }).format(value);
}

export function CustomerPaymentSummary({ summary }) {
  if (!summary) return null;
  const { status, currency, invoiceTotal, received, balanceDue, creditOwed, historyConfirmed } = summary;
  return <div className="customer-payment-summary">
    <p className="customer-payment-status">{status === "not_recorded" && received !== null ? "Payment history unconfirmed" : statusText[status]}</p>
    <dl className="customer-payment-totals">
      <div><dt>Invoice total</dt><dd>{paymentMoney(invoiceTotal, currency)}</dd></div>
      {received !== null ? <div><dt>{historyConfirmed ? "Net received" : "Recorded receipts"}</dt><dd>{paymentMoney(received, currency)}</dd></div> : null}
      {creditOwed !== null
        ? <div><dt>Credit owed</dt><dd>{paymentMoney(creditOwed, currency)}</dd></div>
        : balanceDue !== null ? <div><dt>Balance due</dt><dd>{paymentMoney(balanceDue, currency)}</dd></div> : null}
    </dl>
  </div>;
}
