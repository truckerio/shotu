import { memo, useState } from "react";
import { inlineAnswer } from "../../../../src/server/modules/ask/ask-inline-answer.js";
import { RelatedRecords, RecordDocuments, PurchaseLinks, RecordSource } from "./AskReportView.jsx";

function Trend({ values }) {
  if (!values || values.length < 3 || !values.every(Number.isFinite)) return null;
  const min = Math.min(...values), span = Math.max(...values) - min;
  if (!span) return null;
  const points = values.map((n,i) => [4+232*i/(values.length-1),52-48*(n-min)/span].join(",")).join(" ");
  return <svg className="ask-inline-trend" viewBox="0 0 240 56" aria-hidden="true">
    <polyline points={points} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
  </svg>;
}

export const AskInlineAnswer = memo(function AskInlineAnswer({ message, question }) {
  const [limit, setLimit] = useState(5);
  const { result, runId } = message;
  const answer = inlineAnswer(result, question);
  const fallback = message.text || result?.text;
  if (!answer) return <>
    <p>{fallback}</p>
    {result?.type === "answer" && <RelatedRecords items={result.sources?.filter(item=>item.href || item.target)} runId={runId} />}
  </>;
  const { rows, columns, warnings, trend, targets, links } = answer;
  const link = (label, target) => target
    ? <RecordSource runId={runId} label={label} item={typeof target === "string" ? { href: target } : { target }} />
    : label;
  const records = result.type === "record_lookup" ? result.report.tables?.[0]?.rows : null;
  const single = rows.length === 1 && (targets ? columns[0] !== "Source" :
    columns.length <= 2 && rows[0].every(value => value && answer.text?.includes(value)));
  const summary = answer.text || fallback;
  const order = result.recordQuery?.kind === "purchase" && answer.fields?.includes("total");
  return <>
    <p className="ask-inline-summary">{single ? link(summary,targets?.[0] || links?.[0]) : summary}</p>
    {single && <RecordDocuments row={records?.[0]} />}
    {warnings.map((warning,i) => <p className="ask-inline-warning" key={i}>{warning}</p>)}
    <Trend values={trend} />
    {!single && rows.length > 0 && columns.length > 0 && <>
      <table className="ask-inline-table" data-wide={columns.length >= 3} data-orders={order || undefined} aria-label={result.report.title || "Results"}>
        <thead><tr>{columns.map((name,i) => <th key={i} scope="col">{name}</th>)}</tr></thead>
        <tbody>{rows.slice(0,limit).map((row,i) => <tr key={i}>
          {row.map((cell,j) => <td data-label={columns[j]} data-field={answer.fields?.[j]} key={j}>{j === (columns[0] === "Source" ? 1 : 0) ? link(cell || "—",targets?.[i] || links?.[i]) : cell || "—"}{j === 0 && <RecordDocuments row={records?.[i]} />}</td>)}
        </tr>)}</tbody>
      </table>
      {rows.length > limit && <button type="button" className="ask-inline-more" onClick={() => setLimit(limit+20)}>
        {rows.length <= limit+20 ? "Show all "+rows.length : "Show next 20"}
      </button>}
      {limit > 5 && <button type="button" className="ask-inline-more" onClick={() => setLimit(5)}>Show less</button>}
    </>}
    <RelatedRecords items={result.report.recordLinks} moreRecords={result.report.moreRecords} runId={runId} visible={(targets || links || []).slice(0,limit)} />
    <PurchaseLinks orders={result.report.purchaseOrders} />
  </>;
});
