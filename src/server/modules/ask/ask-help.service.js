// Curated guidance is intentionally limited to known product workflows.
const topics = [
  [/\bapproval/i,/\bestimat/i,'Prepare the estimate and review its customer, lines and totals. When approval is required, obtain it before moving the approved work into a workorder; the approval-free flow can proceed without that step.',['Create workorder','Customer documents']],
  [/\b(invoic|payment)/i,/\b(work ?orders?|jobs?)/i,'Open the workorder and review its details before preparing the customer invoice. The available actions depend on the workorder status and your access.',['Workorders','Customer documents']],
  [/\b(preset|template)/i,/\b(service|job|work)/i,'In the workorder create flow, select a service preset and choose Apply to populate its saved lines. Review the lines and pricing before saving.',['Create workorder','Service presets']],
  [/\b(parts?|labor|services?)\b/i,/\b(add|line|work ?order|job)\b/i,'In the workorder create flow, use the line-entry picker to add the required parts and services. Review quantities, rates and tax before saving.',['Create workorder']],
  [/\btax\b/i,/\b(settings?|change|set|configure)\b/i,'Open Settings and review the shop tax configuration. Review the tax shown on the individual job before issuing a customer document.',['Settings','Create workorder']],
  [/\bpayments?\b/i,/\binvoic/i,'Open the invoice payment panel to record the payment, including its amount and method. Review the remaining balance and payment history after saving.',['Customer documents','Payments']],
  [/\b(purchase|order)\b/i,/\b(receiv|deliver)/i,'Open Purchasing, select the purchase order and review the delivery quantities and details before posting the receipt. Check the resulting stock and receipt evidence afterward.',['Purchasing','Stock']],
  [/\b(stock|inventory)\b/i,/\b(count|adjust)/i,'Open Stock and select the relevant location and item. Use the count or adjustment workflow, review the quantity and reason, and confirm the result.',['Stock']],
  [/\b(stock|inventory)\b/i,/\btransfer/i,'Open Inventory transfers, choose the sending and receiving locations and items, then review the transfer before completing the applicable handoff steps.',['Inventory transfers']],
  [/\b(planned service|service plan|maintenance plan)/i,/\b(set|create|add|plan|how)/i,'Open the unit’s service planning area, select the unit and configure the service plan and its interval. Review the next due information after saving.',['Units','Service plans']],
  [/\breports?\b/i,/\b(source|come from|purchases?|receipts?)/i,'Purchase reports describe recorded posted purchase-order receipts in the selected company, shops and period. Missing history and unknown costs are not the same as zero.',['Reports','Purchasing']],
];
export function answerAppHelp(question) {
  const text=String(question || '').trim();
  if (/^how\s+(?:many|much)\b/i.test(text)) return null;
  if (!/^(how|where|can i|what (?:is|are|does))\b/i.test(text)) return null;
  const found=topics.find(([a,b])=>a.test(text) && b.test(text));
  const links={'Create workorder':'/?view=create','Stock':'/?view=inventory','Purchasing':'/?view=inventory&inventorySection=inbound'};
  return found ? {type:'answer',text:found[2],sources:found[3].map(label=>({label,...(links[label] ? {href:links[label]} : {})}))} : null;
}
