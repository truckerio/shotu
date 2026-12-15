import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { OperationalDataCell, OperationalDataRow, OperationalDataTable } from "../../components/ui/OperationalDataTable.jsx";
import { workorderDetailSearch } from "../../app/routes/route-state.js";
import { api } from "../../lib/api.js";
import { ReportChart } from "../reports/ReportChart.jsx";
import { formatReportMoney } from "../reports/ReportChart.jsx";
import { drilldownPeriod } from "../reports/report-period.js";

const EVIDENCE_COLUMNS = [{ id: "workorder", label: "Workorder", isRowHeader: true }, { id: "used", label: "Used" }, { id: "part", label: "Part" }, { id: "source", label: "Recorded source" }];
const partLabel = (part) => [part.partNumber, part.manufacturer].filter((value, index, values) => value && values.indexOf(value) === index).join(" · ") || "Unknown part";
const sourceLabel = (source) => ({ aggregate: "Quantity use", serialized: "Installed part", serialized_pending_removed_consumed: "Fitted before removal" }[source] || "Recorded use");
function recordedCost(currency, value) {
  if (value === null || value === undefined || value === "") return "Unknown";
  const [integer, fraction = ""] = String(value).split(".");
  return formatReportMoney(currency, `${integer}.${fraction.replace(/0+$/, "").padEnd(2, "0")}`);
}

function usedAtLabel(value, timezone) {
  if (!value) return "Unknown";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Unknown";
  return new Intl.DateTimeFormat(undefined, { timeZone: timezone, dateStyle: "medium", timeStyle: "short" }).format(date);
}

export function StockUsageCharts({ locationId, period, timezone, currency, view, refreshKey }) {
  const [data, setData] = useState(null), [error, setError] = useState(""), [selected, setSelected] = useState(null), [evidence, setEvidence] = useState(null), [evidenceError, setEvidenceError] = useState(""), [evidencePage, setEvidencePage] = useState(1);
  const sequence = useRef(0), evidenceSequence = useRef(0);
  useEffect(() => {
    if (!locationId) return undefined;
    const controller = new AbortController(), current = ++sequence.current;
    setData(null); setError(""); setSelected(null); setEvidence(null); setEvidenceError("");
    const query = new URLSearchParams({ section: "usage", locationId, from: period.from, to: period.to, timezone, currency });
    api(`/api/office/inventory/reports?${query}`, { signal: controller.signal }).then((result) => { if (current === sequence.current) setData(result); }).catch((failure) => { if (current === sequence.current && failure.name !== "AbortError") setError(failure.message || "Could not load stock usage."); });
    return () => controller.abort();
  }, [currency, locationId, period.from, period.to, refreshKey, timezone]);
  const charts = useMemo(() => {
    if (!data) return [];
    const parts = view === "cost" ? data.highestPartsCost : data.mostUsedParts;
    const jobs = (value) => `${Number(value).toLocaleString()} job${Number(value) === 1 ? "" : "s"}`;
    const cost = view === "cost";
    return [{
      id: cost ? "stock-highest-cost" : "stock-most-used", kind: "bar",
      title: cost ? "Highest parts cost" : "Most used parts", actionLabel: "View workorders",
      currency: cost ? data.period?.currency || currency : "Jobs",
      formatValue: cost ? value => recordedCost(data.period?.currency || currency, value) : jobs,
      points: (parts || []).map(part => ({
        key: part.catalogPartId, label: partLabel(part), value: cost ? part.knownCostTotal : part.workorderCount,
        jobCount: cost ? part.workorderCount : undefined,
        valueStatus: cost && (part.unknownCostUsageCount || part.partialCostUsageCount || part.otherCurrencyUsageCount) ? "partial" : undefined,
      })),
    }, {
      id: "stock-usage-over-time", kind: "line", title: "Usage over time", currency: "Jobs",
      formatValue: jobs, actionLabel: "View workorders",
      points: (data.usageOverTime || []).map(point => ({
        key: point.periodStart, label: point.periodStart, value: point.workorderCount, point,
        grain: data.period?.bucket, range: drilldownPeriod({ key: point.periodStart, grain: data.period?.bucket }, period),
      })),
    }];
  }, [currency, data, view, period]);
  const openEvidence = useCallback((chart, point) => {
    const range = chart.id === "stock-usage-over-time" ? drilldownPeriod({ key: point.key, grain: data?.period?.bucket }, period) : null;
    const selection = chart.id === "stock-usage-over-time" ? { label: `Usage starting ${point.key}`, evidenceFrom: range?.from || point.key, evidenceTo: range?.to || point.key } : { label: point.label, catalogPartId: point.key };
    setSelected(selection); setEvidencePage(1);
  }, [data?.period?.bucket, period]);
  const loadEvidence = useCallback((selection, page = 1) => {
    setEvidence(null); setEvidenceError("");
    const { label, ...evidenceFilters } = selection;
    const query = new URLSearchParams({ section: "usage", locationId, from: period.from, to: period.to, timezone, currency, includeEvidence: "true", page: String(page), ...evidenceFilters });
    const controller = new AbortController(), current = ++evidenceSequence.current;
    api(`/api/office/inventory/reports?${query}`, { signal: controller.signal }).then((result) => { if (current === evidenceSequence.current) setEvidence(result.evidence || { items: [] }); }).catch((failure) => { if (current === evidenceSequence.current && failure.name !== "AbortError") setEvidenceError(failure.message || "Could not load contributing workorders."); });
    return () => controller.abort();
  }, [currency, locationId, period.from, period.to, timezone]);
  useEffect(() => { if (selected) return loadEvidence(selected, evidencePage); return undefined; }, [evidencePage, loadEvidence, selected]);
  if (error) return <p className="reports-error" role="alert">{error}</p>;
  if (!data) return <p className="reports-loading" role="status">Loading stock usage…</p>;
  const coverage = data.coverage || {};
  const evidenceColumns = view === "cost" ? [...EVIDENCE_COLUMNS, { id: "cost", label: "Recorded cost" }] : EVIDENCE_COLUMNS;
  return <section className="stock-usage-charts" aria-live="polite">
    <div className="stock-usage-notes">
      {coverage.legacyRemovalWithoutInstallEvidenceCount > 0 ? <p className="stock-usage-coverage">{coverage.legacyRemovalWithoutInstallEvidenceCount} removal {coverage.legacyRemovalWithoutInstallEvidenceCount === 1 ? "record is" : "records are"} not counted because installation history is missing.</p> : null}
      {view === "cost" ? <p className="stock-usage-coverage">Known {currency} recorded cost only · {coverage.unknownCostUsageCount ?? "Unknown"} unknown · {coverage.otherCurrencyUsageCount ?? "Unknown"} other-currency · {coverage.partialCostUsageCount ?? "Unknown"} partial usage records.</p> : null}
    </div>
    <div className="reports-charts">{charts.map((chart) => <ReportChart chart={chart} key={chart.id} onPointAction={openEvidence} />)}</div>
    {selected ? <section className="stock-usage-evidence"><header><h3>Recorded usage · {selected.label}</h3><button type="button" onClick={() => { setSelected(null); setEvidence(null); }}>Close details</button></header><p className="stock-usage-coverage">Dates shown in {data.period?.timezone || timezone}.</p>{evidenceError ? <p role="alert">{evidenceError}</p> : evidence ? <>{evidence.items?.length ? <OperationalDataTable ariaLabel="Recorded usage workorders" columns={evidenceColumns} className="inventory-report-table">{evidence.items.map((item, index) => <OperationalDataRow id={`${item.workorderId}-${index}`} key={`${item.workorderId}-${index}`}><OperationalDataCell label="Workorder"><a href={workorderDetailSearch(item.workorderId)}>{item.workorderSerial || item.workorderId}</a></OperationalDataCell><OperationalDataCell label="Used">{usedAtLabel(item.usedAt, timezone)}<small>{item.quantity ?? "Unknown"} {item.uomCode || ""}</small></OperationalDataCell><OperationalDataCell label="Part">{partLabel(item)}{item.description ? <small>{item.description}</small> : null}</OperationalDataCell><OperationalDataCell label="Recorded source">{sourceLabel(item.source)}{item.hasUnknownCost ? <small>Cost incomplete</small> : null}</OperationalDataCell>{view === "cost" ? <OperationalDataCell label="Recorded cost">{recordedCost(item.currency || currency, item.recordedCost)}{item.otherCurrencies?.length ? <small>Other currencies: {item.otherCurrencies.join(", ")}</small> : null}</OperationalDataCell> : null}</OperationalDataRow>)}</OperationalDataTable> : <p>No contributing workorder evidence for this selection.</p>}{evidence.pageCount > 1 ? <nav className="reports-pagination" aria-label="Recorded usage pages"><button type="button" disabled={evidence.page <= 1} onClick={() => setEvidencePage((page) => page - 1)}>Previous</button><span>Showing {evidence.items?.length || 0} of {evidence.total} usage records. This is a bounded evidence page.</span><button type="button" disabled={evidence.page >= evidence.pageCount} onClick={() => setEvidencePage((page) => page + 1)}>Next</button></nav> : null}</> : <p role="status">Loading contributing workorders…</p>}</section> : null}</section>;
}
