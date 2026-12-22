import { effectiveCompanyContext, effectiveCompanyRole } from '../../auth/company-role.js';
import { PERMISSION } from '../../auth/permissions.js';
import { hasReportQualifiers } from './ask-record-query.js';
import { resolveProductModuleQueryScope } from '../access/product-module-access.service.js';
import { authorizeAskRepairCostAccess } from '../workorders/workorder-repair-costs.service.js';
import { withReportReadTransaction } from '../reports/reports.service.js';

// Curated guidance is intentionally limited to known product workflows.
const topics = [
  ['void_fill',/\b(fills?|def|bulk fluid)\b/i,/\b(void|correct|undo|reverse)\b/i,'In Stock, open the measured liquid part and choose Fill history, then Void entry. Voiding a fill issued from stock restores the full amount to its original stock position. Voiding a fill already recorded on a workorder removes the fill entry and keeps the original workorder usage and stock movement.',['Stock']],
  ['record_fill',/\b(fill|def|bulk fluid)s?\b/i,/\b(record|enter|log)\b/i,'In Stock, select the measured liquid part and choose Record fill. Choose Draw from stock to issue the measured amount from a stock position, or Already recorded on a Workorder to link it to approved usage without issuing the stock again. The Workorder option requires Parts access in that shop. Review the saved entry in Fill history.',['Stock']],
  ['repair_cost',/\b(repair|work ?order)\b/i,/\b(cost evidence|outside repair bill|actual(?: labor| repair)? costs?)\b/i,'On a closed workorder, open Parts and expand Actual repair costs. Record internal labor against the actual work-log entry, or record an outside repair bill line with its posted bill reference. Use Reverse outside repair bill line to correct a bill entry and Review cost coverage to confirm parts, labor, and outside repair evidence.',['Workorders']],
  ['ask_capabilities',/^(?:what can (?:ask|you) do|how (?:do|can) i use ask)\b/i,/./,'Ask can look up records in the chosen company and shops, run supported reports, or explain a product workflow. Try “Find workorder WO-123” or ask where to record a customer payment.',['Reports','Workorders']],

  ['service_plan_cancel',/\b(planned service|service plan|maintenance plan)\b/i,/\bcancel/i,'Open the workorder’s Upcoming work pane, find the plan and open Options. Choose Cancel plan, enter the reason and confirm. The plan remains in history; this does not remove parts or change an invoice.',['Workorders','Units']],
  ['service_plan',/\b(planned service|service plan|maintenance plan)\b/i,/\b(set|create|add|plan|how)/i,'Open a workorder for the vehicle and its Upcoming work pane, then choose Plan service. Enter the work, choose Next shop visit, a date or an available mileage trigger, and save. Link a plan to the next job when you intend to perform it; add parts and labor in the existing rows.',['Workorders','Units']],
  ['invoice_payment',/\bpayments?\b/i,/\b(invoic|work ?order|job)/i,'Open the workorder invoice payment panel and choose Record payment. Enter its amount and method, review the date and reference, then save. Review the remaining balance and payment history afterward.',['Workorders','Payments']],
  ['purchase_create',/\b(purchase orders?|po)\b/i,/\b(create|new|draft|place)\b/i,'Open Purchasing and choose New purchase order. Select the shop and supplier, add each part, quantity and known unit price with Add line. Choose Save draft to finish later or Save / Place Order to place it. Unknown prices may require approval.',['Purchasing']],
  ['direct_receipt',/\b(direct|no[- ]?(?:purchase order|po)|stock arrival|add inventory|add stock)\b/i,/\b(receipt|receiv|purchase|stock|inventor)/i,'In Stock, choose Add stock to open Add inventory. Select the shop and part, record the physically received quantity, condition, cost and exact storage destination, then give the reason for no purchase order. Confirm the goods arrived and choose Receive stock. If approval is required, stock is added only after approval; do not receive the same arrival twice.',['Stock']],
  ['part_removal',/\b(parts?|tires?)\b/i,/\b(remove|uninstall|take off)\b/i,'Open Units, select the vehicle and open Installed parts. Choose Remove part on the actual installed part or tire, select the removal reason and next route, and confirm the required ownership evidence. A removed part is not immediately available stock; receive and inspect it through Inventory Tasks.',['Units','Tasks']],
  ['part_return',/\b(parts?|tires?)\b/i,/\b(return|reuse)\b/i,'Open Inventory Tasks and select the part’s Removed-part custody task for its Returns & repairs workflow. Use Receive part when it physically reaches the shop, then inspect and route it. Only an authorized inspection and release to an exact shelf or bin makes eligible company-owned parts available stock.',['Tasks','Stock']],
  ['part_repair',/\b(?:returned|removed) (?:parts?|tires?)\b/i,/\b(repair|refurbish|complete)\b/i,'Open the removed part’s task in Inventory Tasks. After receipt and inspection, use Inspect and route for an allowed repair, then Start repair and Complete repair as each physical step happens. Inspect and release for reuse requires the allowed policy and an exact storage destination; completing repair alone does not put it in available stock.',['Tasks']],
  ['batch_cost',/\bbatch(?:es)?\b/i,/\b(price|pricing|cost|change|correct|edit)\b/i,'Open the part in Stock and select its shop. In Batches, choose Add cost or Edit cost for the exact batch, enter the unit cost, currency and reason, then choose Save cost. This correction affects future pricing; it does not rewrite the source invoice or existing workorder price snapshots. Selling rates use Set location rates or Set company rates instead.',['Stock']],
  ['part_compatibility',/\b(compatibility|compatible|fitment)\b/i,/\b(part|vehicle|truck|trailer|configur|set|check)/i,'Open the part’s Details in Stock. In Vehicle compatibility, search truck and trailer configurations, check the matching configurations and choose Save. These matches use vehicle configurations, not a unit number; verify fitment before selecting a part for a job.',['Stock']],
  ['customer_portal',/\b(customer|truck report)\b/i,/\b(portal|link|share|send)\b/i,'Open the workorder’s Documents and Customer link controls. Select Include truck report before creating the Customer link when that sharing is intended, then use Copy link or Open customer view. Email sending is optional. To change report sharing on an existing link, disable it and create a replacement with the intended scope.',['Workorders']],
  ['samsara_setup',/\bsamsara\b/i,/\b(connect|configur|set up|setup|sync|test|integration)/i,'Open Settings → Integrations → Samsara and choose Connect to complete the OAuth connection. Use Test connection, then Sync now and review the last successful sync. Existing API-token connections are server-managed; this page offers Connect with OAuth rather than an API-token editor.',['Samsara integration']],
  ['tax_provider',/\btax\b/i,/\b(provider|opentaxrate|api|integration|connection)\b/i,'There is no tax-provider credential editor in the app. A deployment administrator configures the provider connection outside this page. Once it is available, use Settings → Taxes to find and review the location’s tax setup.',['Taxes']],
  ['find_inspection',/\binspections?\b/i,/\b(open|find|search|status|results?)\b/i,'Open Inspections and search by inspection number or unit. Select the inspection to see its status and available results.',['Inspections']],
  ['create_inspection',/\binspections?\b/i,/\b(request|create|start|new)\b/i,'Choose Create inspection from the workspace’s Create actions. Select the unit and shop, then review the inspection and assignment options available to you.',['Inspections']],
  ['find_customer',/\bcustomers?\b/i,/\b(contact|address|find|search|look up|open)\w*\b/i,'Open Customers and use the directory search. Select the customer to review the recorded address and contacts.',['Customers']],
  ['find_unit',/\b(units?|truck|trailer|vehicle)s?\b/i,/\b(find|search|look up|open)\b/i,'Open Units and search by unit number, VIN, or plate. Check the exact identity before opening the unit.',['Units']],
  ['find_workorder',/\b(work ?orders?|jobs?)\b/i,/\b(find|search|look up|open)\b/i,'Use the Workorders search to find a record by workorder number or unit. Review the shop and status before opening the result.',['Workorders']],
  ['supplier_invoice_intake',/\b(invoice|bill)s?\b/i,/\b(upload|supplier|extract|vendor)\b/i,'Open Invoice intake, select the receiving shop and upload the supplier document. Review the extracted fields against the source before using the invoice for a receipt.',['Invoice intake','Purchasing']],
  ['report_export',/\b(reports?|results?)\b/i,/\b(csv|pdf|export|download)\b/i,'Run the report with the company, shop and dates you want. Use its CSV or PDF export action and wait for the download.',['Reports']],
  ['estimate_approval',/\bapproval/i,/\bestimat/i,'Prepare the estimate and review its customer, lines and totals. When approval is required, obtain it before moving the approved work into a workorder; the approval-free flow can proceed without that step.',['Create workorder','Customer documents']],
  ['workorder_invoice',/\b(invoic|payment)/i,/\b(work ?orders?|jobs?)/i,'Once the work is complete, open the workorder and choose Workorder tools → Documents → Review Invoice. Check the customer, line items, tax and total, then choose Issue final Invoice. If Review Invoice is missing, check for an existing invoice, required estimate updates or missing document editing access.',['Workorders','Customer documents']],
  ['service_preset',/\b(preset|template)/i,/\b(service|job|work)/i,'In the workorder create flow, select a service preset and choose Apply preset to populate its saved lines. Review the lines and pricing before saving.',['Create workorder','Service presets']],
  ['workorder_parts',/\b(parts?|labor|services?)\b/i,/\b(add|line|work ?order|job)\b/i,'In the workorder create flow, use the line-entry picker to add the required parts and services. Review quantities, rates and tax before saving.',['Create workorder']],
  ['tax_settings',/\btax\b/i,/\b(settings?|change|set|configure)\b/i,'Open Settings → Taxes, choose the shop and select Set up tax or Change tax setup. Enter its ZIP code and choose Find tax settings; supply the location address if requested. Review the proposed treatment and choose Use this setup. Saved part and labor categories use this location setup; review any unresolved tax before issuing a document.',['Taxes']],
  ['purchase_receiving',/\b(purchase|order)\b/i,/\b(receiv|deliver)/i,'Open Purchasing, select the purchase order and review the delivery quantities and details before posting the receipt. Check the resulting stock and receipt evidence afterward.',['Purchasing','Stock']],
  ['stock_count',/\b(stock|inventory)\b/i,/\b(count|adjust)/i,'Open Stock and select the relevant location and item. Use the count or adjustment workflow, review the quantity and reason, and confirm the result.',['Stock']],
  ['stock_transfer',/\b(stock|inventory)\b/i,/\btransfer/i,'Open Inventory transfers, choose the sending and receiving locations and items, then review the transfer before completing the applicable handoff steps.',['Inventory transfers']],
  ['purchase_report_source',/\breports?\b/i,/\b(source|come from|purchases?|receipts?)/i,'Purchase reports describe recorded posted purchase-order receipts in the selected company, shops and period. Missing history and unknown costs are not the same as zero.',['Reports','Purchasing']],
];
export const APP_HELP_TOPICS = topics.map(([id])=>id);

const links={
  'Create workorder':'/?view=create',
  'Workorders':'/?adminView=operations',
  'Customers':'/?view=customers',
  'Units':'/?view=units&adminView=units',
  'Inspections':'/?inspectionView=list&adminView=operations',
  'Invoice intake':'/?view=invoices&adminView=inventory&inventorySection=inbound',
  'Stock':'/?view=inventory&adminView=inventory&inventorySection=stock',
  'Purchasing':'/?view=inventory&adminView=inventory&inventorySection=purchases',
  'Reports':'/?view=inventory&adminView=inventory&inventorySection=reports',
  'Settings':'/?adminView=settings',
  'Taxes':'/?adminView=settings&settingsTab=taxes',
  'Samsara integration':'/?adminView=settings&settingsTab=integrations&integration=samsara',
  'Tasks':'/?view=inventory&adminView=inventory&inventorySection=tasks',
};
const officeHelp = new Set([
  'void_fill','record_fill','repair_cost','find_customer','find_unit','supplier_invoice_intake','report_export',
  'estimate_approval','workorder_invoice','service_preset','workorder_parts','invoice_payment',
  'purchase_receiving','purchase_create','direct_receipt','stock_count','stock_transfer','service_plan','service_plan_cancel','purchase_report_source',
  'part_removal','part_return','part_repair','batch_cost','part_compatibility','customer_portal',
]);
const adminHelp = new Map([['tax_settings','Shop tax settings'],['tax_provider','Tax provider setup'],['samsara_setup','Samsara integration setup']]);
const moduleHelp = {
  void_fill:['workorders','read'],record_fill:['workorders','read'],repair_cost:['workorders','write'],
  find_inspection:['inspections','read'],create_inspection:['inspections','write'],
  find_workorder:['workorders','read'],workorder_invoice:['workorders','read'],
  service_preset:['workorders','write'],workorder_parts:['workorders','write'],
  service_plan:['workorders','write'],service_plan_cancel:['workorders','write'],customer_portal:['workorders','read'],
};
const workflowQuestion=/^(?:how (?:do|can|should) (?:i|we)|where (?:do|can) (?:i|we))\b/i;
const askHelpQuestion=/^what can (?:ask|you) do[?.!]?$/i;
const processHelpQuestion=/^how (?:do|does) .+?\bwork(?:\s+(?:for|with|in|on)\s+.+)?[?.!]?$/i;
const groupedDataQuestion=/\b(?:by|per|across)\s+(?:each\s+)?(?:trucks?|vehicles?|units?|shops?|yards?|locations?|parts?|famil(?:y|ies)|days?|weeks?|months?|years?|customers?|suppliers?|status)\b|\b(?:total|compare|trend|breakdown|ranking|highest|lowest)\b/i;
const quantityQuestion=/^how\s+(?:many|much)\b/i;
const reportQuestion=text=>quantityQuestion.test(text) || ((groupedDataQuestion.test(text) || hasReportQualifiers(text)) && !workflowQuestion.test(text));
const unavailable=text=>({type:'unavailable',text,sources:[]});

function salesForecast(text) {
  return /\b(?:sales|revenue)\b/i.test(text) &&
    /\b(?:forecasts?|forecasting|predict(?:ed|ions?)?|projected|projections?|next (?:week|month|quarter|year)|will (?:our |my |the )?(?:sales|revenue) be)\b/i.test(text);
}

function findTopic(text,{classified=false,topic=null}={}) {
  if (salesForecast(text) || reportQuestion(text)) return null;
  if (!classified && !workflowQuestion.test(text) && !askHelpQuestion.test(text) && !processHelpQuestion.test(text)) return null;
  const found=topics.find(([,a,b])=>a.test(text) && b.test(text)) || (topic ? topics.find(([id])=>id===topic) : null) || null;
  if (found?.[0]==='repair_cost' && /^(?:what (?:are|were)|show|list|give me)\b/i.test(text)) return null;
  return found;
}

function renderHelp(text,found,{classified=false}={}) {
  if (salesForecast(text)) {
    return unavailable('Ask cannot forecast sales or revenue. For a historical comparison, try “Show issued invoice charges by customer last month”.');
  }
  if (found) return {type:'answer',text:found[3],sources:found[4].map(label=>({label,...(links[label] ? {href:links[label]} : {})}))};
  if (reportQuestion(text)) return classified
    ? {type:'clarification',text:'Which records or report should I use to answer that data question?',sources:[]}
    : null;
  if (classified || workflowQuestion.test(text)) {
    return unavailable('Verified instructions for that workflow are not available in Ask. Tell me which screen and action you’re working with, or ask about workorders, inspections, purchasing, stock, payments, or reports.');
  }
  return null;
}

export function answerAppHelp(question,options={}) {
  const text=String(question || '').trim();
  return renderHelp(text,findTopic(text,options),options);
}

export async function answerScopedAppHelp(question,scope,context,options={},dependencies={}) {
  const text=String(question || '').trim();
  const found=findTopic(text,options);
  if (!found) return renderHelp(text,found,options);

  const [topic]=found;
  const role=effectiveCompanyRole(context,scope.companyId);
  if (officeHelp.has(topic) && !['office','admin'].includes(role)) {
    return unavailable('This workflow requires Office or Admin access in the selected company.');
  }
  if (topic==='ask_capabilities' && role==='mechanic') return {
    type:'answer',text:'Ask can look up workorders and inspections you can access, check recorded status, and explain supported app workflows.',sources:[],
  };
  if (adminHelp.has(topic) && role!=='admin') return unavailable(`${adminHelp.get(topic)} requires Admin access.`);
  const company=effectiveCompanyContext(context,scope.companyId);
  if (topic==='repair_cost' && !company.permissions.has(PERMISSION.INVENTORY_COST_READ)) {
    return unavailable('Recording actual repair costs requires inventory cost access and Workorders editing access.');
  }
  const requirement=moduleHelp[topic];
  if (requirement) {
    const [moduleKey,capability]=requirement;
    const getScope=dependencies.resolveHelpModuleScope || resolveProductModuleQueryScope;
    const {locationIds}=await getScope(company,{moduleKey,capability});
    const eligible=scope.locationIds.filter(id=>locationIds.includes(id));
    if (!eligible.length) {
      const label=moduleKey==='inspections' ? 'Inspections' : 'Workorders';
      return unavailable(`This workflow requires ${capability==='write' ? 'editing' : 'read'} access to ${label} in the selected shops.`);
    }
    if (topic==='repair_cost') {
      try {
        await (dependencies.authorizeRepairHelp || ((repairScope,requestContext)=>
          withReportReadTransaction(dependencies,client=>authorizeAskRepairCostAccess(repairScope,requestContext,{client}))
        ))({companyId:scope.companyId,locationIds:eligible},company);
      } catch (error) {
        if (![403,404].includes(error?.statusCode)) throw error;
        return unavailable('Recording actual repair costs requires access to Parts and Diagnosis & Repair. Choose a shop where both sections are available.');
      }
    }
  }
  return renderHelp(text,found,options);
}
