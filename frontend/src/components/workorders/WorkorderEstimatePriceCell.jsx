import { formatWorkorderMoney } from "./workorder-pricing-model.js";
import { WorkorderPartCostLayers } from "./WorkorderPartPriceCell.jsx";

export function WorkorderEstimatePriceCell({ rate, compact = false, labor = false, costAllocations }) {
  const className = `used-part-field workorder-part-price workorder-estimate-price${labor ? " workorder-labor-price" : ""}${compact ? " is-compact" : ""}`;
  const unitPrice = (line) => `${formatWorkorderMoney(line.unitPrice, rate.currency)} / ${rate.unit}`;
  return <div className={className}>
    {rate.status === "unavailable" ? <small>Estimate price unavailable</small> : rate.multiple ? <>
      <small>Estimate rates for this item</small>
      <ul className="workorder-estimate-rate-list" aria-label="Quoted quantities and rates">{rate.lines.map((line) => (
        <li key={line.lineId}><span>{line.quantity} {rate.unit} × </span><span>{unitPrice(line)}</span></li>
      ))}</ul>
      <small>Quoted quantities are grouped by item.</small>
    </> : <><small>Estimate price</small><span>{unitPrice(rate.lines[0])}</span></>}
    <WorkorderPartCostLayers allocations={costAllocations} estimate />
  </div>;
}
