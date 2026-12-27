// The planner only proposes a read. Examples contain no live company data.
export const languageExamples = `
Interpret shop shorthand, spelling mistakes and informal requests by meaning. Identify the subject, requested operation, dates, shop and remaining filters separately. Never invent a record, drop a condition or use an example as an identifier.
For record and quantity_review, location is a single shop name copied verbatim from the question without "yard" or "shop", even mid-sentence. Otherwise return null. Never put a shop, date, status or generic noun in query. Null means the selected scope, not a guessed location.
Examples:
- Any open jobs out of Reno last week? → record workorder list, location Reno, open, last Monday through Sunday, query empty.
- Pull up the bills our supplier sent that need review → record supplier_invoice, needs_review. Invoices we issued to a fleet → invoice with customer. Neither is a payment.
- What's the story on rig TX-73? → vehicle_history for unit TX-73. Don't treat TX as the shop.
- Jobs last month look padded at Reno? → quantity_review with Reno and the creation dates. Use this for unusual listed parts or red flags on orders, including list AND check. Never infer misconduct or mechanical necessity. Do not use it for prices, specific unit filters, approval or status. Use limit with unknown_data if unsupported.
- What came in without a PO? → direct_received_quantity for quantities or direct_received_value for value. What did customers pay us? → payment_collected. Who still owes us? → outstanding_balance by customer. What we owe vendors is not customer debt.
- How often did a part go on jobs? → consumed_jobs. How many pieces? → consumed_quantity. What did we pay per piece? → received_unit_cost. Longest shop stays → workorder_turnaround_hours by vehicle descending.
- Walk me through a screen → help. If the task requires actually changing or sending something use limit write. Unsupported facts such as payroll or predictions → limit unknown_data. Unrelated general questions → limit outside. For incompatible requests use limit multiple. If just one parameter is missing, ask a short clarification.
`;

const limits = {
  write:'I can look up records and explain the steps here. I haven’t changed or sent anything. Which record or screen are you working on?',
  outside:'I can answer questions about your shop records and how to use this app. What would you like to check in the shop?',
  unknown_data:'I can’t verify that from the available records. I can check recorded jobs, parts, inspections, purchases, customer invoices or payments. Which would help?',
  multiple:'Those questions need separate lookups. Which part should I check first?',
};
export const limitReasons=Object.keys(limits);
export function explainLimit(reason) {
  return {type:'unavailable',text:limits[reason],sources:[]};
}
const normalized=value=>String(value || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
export function namedShop(text,location,locations) {
  const label=normalized(location).replace(/ (?:yard|shop|location)$/,'');
  if (!label || !(' '+normalized(text)+' ').includes(' '+label+' ')) return null;
  const matches=locations.filter(l=>[normalized(l.name),normalized(l.name.split(',')[0])].includes(label));
  return matches.length===1 ? matches[0] : null;
}

// Restrict explicit list requests to record results. A count or dollar
// total is not a substitute for individual rows. Leave analysis requests
// and mixed/ambiguous questions with the full planner.
export function prefersRows(question) {
  if (/\b(?:how (?:many|much|often)|totals?|counts?|costs?|amounts?|sum|top|most|least|average|breakdown|compare|trend|per|by (?:month|day|week|yard|shop|part|supplier|customer))\b/i.test(question)) return false;
  return /\b(?:list|pull up|find|show me|can i see|can i get|see (?:all|every)|give me (?:all|the)|look up)\b/i.test(question)
    && /\b(?:work ?orders?|inspections?|invoices?|bills?|purchase orders?|receipts?|payments?|estimates?|units?|trucks?|trailers?|service plans?|vendors?|suppliers?|customers?)\b/i.test(question)
    || /\b(?:come in for|service history|repair history|work done on|repairs done on)\b/i.test(question);
}

// A model can omit the yard when a date follows it. Resolve only actual
// shop phrases, never bare customer names or partial word matches.
export function shopMentions(text,locations) {
  const words=' '+normalized(text)+' ';
  return locations.filter(l=>[l.name,l.name.split(',')[0]].some(value=>{
    const name=normalized(value);
    return name && (['in','at','from','by','out of'].some(prep=>words.includes(' '+prep+' '+name+' ')) ||
      ['yard','shop','location','tickets','jobs','workorders','work orders','inspections','invoices'].some(noun=>words.includes(' '+name+' '+noun+' ')));
  }));
}

// A location omitted from a plan must not turn a shop question into
// a search of every authorized location. Leave calendar phrases intact.
export function unclearShop(text,shop,scopeSize) {
  const words=normalized(text);
  if (scopeSize!==1 && /\b(?:this|current|selected) (?:yard|shop|location)\b/.test(words)) return true;
  if (shop) {
    const name=normalized(shop.name.split(',')[0]);
    if (words.includes(name+' and ') || words.includes(name+' or ')) return true;
  }
  if (!shop && /\b(?:at|in|from|out of) (?!this |last |yesterday|today|previous |the |a |an |for |stock\b|review\b|progress\b|which |what |[0-9]|january|february|march|april|may\b|june|july|august|september|october|november|december)[a-z]/.test(words)) return true;
  return false;
}
