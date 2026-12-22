import { z } from 'zod';
import { PURCHASE_ORDER_STATUSES } from '../inventory/inventory-purchasing.schemas.js';
import { reportAskServiceInternals } from '../reports/reports-ask.service.js';

export const RECORD_KINDS = ['customer','vehicle','workorder','inspection','purchase','part','invoice','supplier_invoice','vehicle_history','supplier','estimate','payment','service_plan','stock_task','receipt','fill','serialized_unit'];
export const RECORD_STATUSES = [...new Set([
  'open','active','accepted','in_progress','mechanic_done','closed','odoo_entered','cancelled',
  'requested','assigned','completed','needs_action','not_completed','pending_approval',
  'pending','processing','needs_review','failed','reviewed','inactive','linked','resolved','inspection','repair','in_transit','recount','approved','released','scrapped','posted','reversed','receipt','refund','reversal','confirmed','voided','installed','removed','returned','in_stock','issued','void',...PURCHASE_ORDER_STATUSES,
])];
export const RECORD_STATUS_BY_KIND = {
  supplier:['active','inactive'],estimate:['issued','voided'],
  service_plan:['open','linked','resolved','cancelled'],
  stock_task:['inspection','repair','in_transit','received','awaiting_approval','recount','approved','released','scrapped','cancelled'],
  receipt:['posted','reversed'],payment:['receipt','refund','reversal'],fill:['confirmed','voided','needs_review'],
  serialized_unit:['pending','in_stock','issued','installed','removed','returned','scrapped','void'],
  workorder:['open','active','accepted','in_progress','mechanic_done','closed','odoo_entered','cancelled'],
  inspection:['requested','assigned','in_progress','completed','cancelled','needs_action','not_completed'],
  purchase:PURCHASE_ORDER_STATUSES,
  supplier_invoice:['processing','completed','needs_review','failed','reviewed'],
};
export const RECORD_DATE_BASIS = {
  estimate:'Estimate issue date',payment:'Payment occurrence date',service_plan:'Plan creation date',
  stock_task:'Stock task creation date',receipt:'Stock receipt posting date',fill:'Fill occurrence date',serialized_unit:'Serial creation date',
  workorder:'Workorder creation date',inspection:'Inspection request date',purchase:'Order creation date',
  invoice:'Invoice issue date',supplier_invoice:'Intake creation date',vehicle_history:'Recorded completion date',
};
const isDay=value=>{
  const date=new Date(value+'T00:00:00Z');
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0,10)===value && value>='1900-01-01';
};
const day=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isDay);
export const recordFiltersSchema=z.object({
  status:z.enum(RECORD_STATUSES).nullable(),
  period:z.object({from:day,to:day}).strict().refine(period=>period.from<=period.to).nullable(),
  unit:z.string().trim().min(1).max(120).nullable(),
}).strict();
export const recordQuerySchema = z.object({
  kind:z.enum(RECORD_KINDS),
  query:z.string().trim().max(120),
  mode:z.enum(['single','list']),
  customer:z.string().trim().min(1).max(120).nullable(),
  unitType:z.enum(['Truck','Trailer']).nullable().default(null),
  filters:recordFiltersSchema.nullable().default(null),
}).strict();

const aliases = {
  supplier:'supplier',vendor:'supplier',estimate:'estimate',payment:'payment',plannedservice:'service_plan',serviceplan:'service_plan',stocktask:'stock_task',stockreceipt:'receipt',fillentry:'fill',serializedunit:'serialized_unit',
  customer:'customer', vehicle:'vehicle', unit:'vehicle', truck:'vehicle', trailer:'vehicle',
  workorder:'workorder', job:'workorder', inspection:'inspection',
  purchaseorder:'purchase', po:'purchase', part:'part', invoice:'invoice', customerinvoice:'invoice', supplierinvoice:'supplier_invoice',vendorinvoice:'supplier_invoice',
};

const recordListNouns={
  customers:'customer',vehicles:'vehicle',units:'vehicle',trucks:'vehicle',trailers:'vehicle',
  workorders:'workorder','work orders':'workorder',jobs:'workorder',inspections:'inspection',
  'purchase orders':'purchase',pos:'purchase',parts:'part',invoices:'invoice','customer invoices':'invoice',
  'supplier invoices':'supplier_invoice','vendor invoices':'supplier_invoice',
  'service histories':'vehicle_history','repair histories':'vehicle_history','vehicle histories':'vehicle_history',
  suppliers:'supplier',vendors:'supplier',estimates:'estimate',payments:'payment','invoice payment':'payment','invoice payments':'payment',
  'planned services':'service_plan','service plans':'service_plan','stock tasks':'stock_task','stock receipts':'receipt',
  'fill entries':'fill','fluid fill':'fill','fluid fills':'fill','serialized units':'serialized_unit',
};

function literal(value) {
  return value.trim().replace(/^[“‘"']|[”’"']$/g,'').trim();
}

function periodFor(phrase,now,timezone) {
  if (!phrase) return null;
  const {localToday,shift,presetPeriod}=reportAskServiceInternals;
  const today=localToday(now,timezone);
  if (phrase==='today' || phrase==='yesterday') {
    const day=phrase==='today' ? today : shift(today,-1);
    return {from:day,to:day};
  }
  if (phrase==='last week' || phrase==='this week') {
    const dayOfWeek=new Date(today+'T00:00:00Z').getUTCDay();
    const monday=shift(today,-((dayOfWeek+6)%7));
    return phrase==='last week' ? {from:shift(monday,-7),to:shift(monday,-1)} : {from:monday,to:today};
  }
  const {from,to}=presetPeriod({preset:phrase.replaceAll(' ','_')},now,timezone);
  return {from,to};
}

export function unquotedText(question) {
  // Quoted search labels can contain words that otherwise describe a report.
  return String(question || '').replace(/"[^"\n]*"|“[^”\n]*”|‘[^’\n]*’|(?<![\p{L}\p{N}])'[^'\n]*'(?![\p{L}\p{N}])/gu,'');
}

export function hasReportQualifiers(question) {
  const text=unquotedText(question);
  return /\b(?:group(?:ed|ing)? by|broken down by|breakdown by)\b/i.test(text)
    || /\b(?:from|between|on|since|until|through|as of)\s+\d{4}-\d{2}-\d{2}\b/i.test(text)
    || /\b(?:consumed|supplied|purchased|received|used|installed|removed|sold|spent)\s+(?:in|at|by|for|from|last|this)\b/i.test(text);
}

function hasUnparsedIdentityModifiers(identity) {
  const text=unquotedText(identity);
  return hasReportQualifiers(text)
    || /\b(?:today|yesterday|tomorrow|year to date|month to date|quarter to date|ytd|mtd|qtd)\b|\b\d{4}-\d{2}(?:-\d{2})?\b/i.test(text)
    || /\b(?:last|next|this|past|prior|previous|current|coming)\s+(?:\d+\s+)?(?:day|week|month|quarter|year)s?\b/i.test(text)
    || /\b(?:since|until|before|after|through|between|during)\b|\b(?:on|from|as of)\s+(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|january|february|march|april|may|june|july|august|september|october|november|december|fiscal)\b/i.test(text)
    || /\b(?:by|per|across|over)\s+(?:each\s+)?(?:day|week|month|quarter|year|status|yard|shop|location|truck|vehicle|supplier|customer|part|family)s?\b|\b(?:total|sum|average|count|highest|lowest|most|least|compare|versus|trends?)\b/i.test(text);
}

export function explicitRecordQuery(question,{now=new Date(),timezone='UTC'}={}) {
  const value=String(question || '').trim().replace(/[?.]$/u,'');
  // A plain purchase list refers to purchase orders, with creation dates.
  // Keep monetary and receipt-qualified requests on the analytical planner.
  const orderList=value.replace(/ (?:with|including) (?:the )?(?:amounts?|prices?|totals?)(?: for each(?: purchase| order)?)?(?: and (?:the |a |grand )?totals?)?$/i,'');
  const purchases=orderList.match(/^(?:(?:show(?: me)?|list|find|pull up) (?:the |our |my |all )?purchases?(?: orders?)?|what (?:did (?:we|i) (?:buy|purchase)|have (?:we|i) (?:bought|purchased))) (?:in (?:the )?|during (?:the )?)?(today|yesterday|this month|thia month|last month|this week|last week|this year)$/i);
  if (purchases) {
    const phrase=purchases[1].toLowerCase().replace(/^thia /,'this ');
    return parseRecordQuery({kind:'purchase',query:'',mode:'list',customer:null,
      filters:{status:null,period:periodFor(phrase,now,timezone),unit:null}});
  }
  if (hasReportQualifiers(value)) return null;
  const listOnly=value.match(/^(?:show(?: me)?|list) (?:all )?(.+?)(?: records)?$/i);
  const listNoun=listOnly?.[1].toLowerCase();
  if(listNoun && Object.hasOwn(recordListNouns,listNoun)) {
    return parseRecordQuery({kind:recordListNouns[listNoun],query:'',mode:'list',customer:null,
      unitType:listNoun==='trucks'?'Truck':listNoun==='trailers'?'Trailer':null});
  }

  const owned=value.match(/^(?:(?:show|list|find)(?: me)? |which |what )?(vehicles|units|trucks|trailers)\s+(?:are\s+)?(?:for|owned by|belong(?:ing)? to)\s+(?:customer\s+)?(.+)$/i) ||
    value.match(/^(?:which|what)\s+(vehicles|units|trucks|trailers)\s+does\s+(.+?)\s+(?:own|have)$/i);
  if (owned) {
    if (hasUnparsedIdentityModifiers(owned[2])) return null;
    const unitType=/^trucks$/i.test(owned[1]) ? 'Truck' : /^trailers$/i.test(owned[1]) ? 'Trailer' : null;
    return parseRecordQuery({kind:'vehicle',query:'',mode:'list',customer:literal(owned[2]),unitType});
  }
  if (/^(?:show (?:me )?)?(?:its|this unit(?:['’]s)?|this vehicle(?:['’]s)?) (?:service |repair )?history$/i.test(value)) {
    return parseRecordQuery({kind:'vehicle_history',query:'',mode:'list',customer:null});
  }
  const targetedHistory=value.match(/^(?:(?:show|list|find)(?: me)? (?:the )?)?(?:(?:vehicle|unit|truck|trailer) )?(.+?)\s+(?:service|repair) history$/i)
    || value.match(/^(?:show|list|find)(?: me)? (?:the )?(?:service|repair) history (?:for|of) (?:the )?(?:(?:vehicle|unit|truck|trailer) )?(.+)$/i);
  if (targetedHistory && !/\b(?:inventory|part|purchase|stock|company|receipts?)\b/i.test(targetedHistory[1])) {
    if (hasUnparsedIdentityModifiers(targetedHistory[1])) return null;
    const target=literal(targetedHistory[1]).replace(/^show(?: me)?\s+/i,'');
    const unit=/^(?:its|it|this|that)(?:\s+(?:vehicle|unit|truck|trailer))?$/i.test(target) ? null : target;
    return parseRecordQuery({kind:'vehicle_history',query:'',mode:'list',customer:null,filters:{status:null,period:null,unit}});
  }
  const detailed=value.match(/^(?:(?:show(?: me)?|list|find) (?:the )?)?(?:(open|active|inactive|issued|voided|confirmed|posted|reversed|linked|resolved|inspection|repair|in transit|recount|approved|released|scrapped|refund|reversal|closed with discrepancy|closed|completed|requested|assigned|in progress|cancelled|draft|ordered|received|reviewed|partially received|pending approval|awaiting approval|needs review) )?(work ?orders|inspections|purchase orders|suppliers|estimates|payments|planned services|service plans|stock tasks|stock receipts|fill entries|serialized units|(?:customer |supplier |vendor )?invoices)(?:\s+(.*))?$/i) ||
    value.match(/^(?:show(?: me)?|list|find) (customer) (.+?) invoices(?: (last week|this week|last month|this month|this year))?$/i);
  if (detailed) {
    if (detailed[1]?.toLowerCase()==='customer') {
      if (hasUnparsedIdentityModifiers(detailed[2])) return null;
      return parseRecordQuery({kind:'invoice',query:'',mode:'list',customer:literal(detailed[2]),filters:{status:null,period:periodFor(detailed[3]?.toLowerCase(),now,timezone),unit:null}});
    }
    const noun=detailed[2].replace(/\s/g,'').toLowerCase();
    const kind=aliases[noun==='fillentries'?'fillentry':noun.slice(0,-1)];
    let suffix=detailed[3] || '';
    const purchaseTail=kind==='purchase' ? suffix.match(/^(pending approval|awaiting approval|closed with discrepancy)(?:\s+|$)/i) : null;
    const rawStatus=(detailed[1] || purchaseTail?.[1])?.toLowerCase().replaceAll(' ','_') || null;
    const status=kind==='workorder' && rawStatus==='completed' ? 'closed' : rawStatus;
    if (purchaseTail) suffix=suffix.slice(purchaseTail[0].length);
    const date=suffix.match(/(?:^|\s)(last week|this week|last month|this month|this year)$/i);
    const relation=(date ? suffix.slice(0,date.index) : suffix).trim().replace(/(?:^|\s)(?:during|from|in)$/i,'').trim();
    const linked=relation.match(/^for (?:the )?(customer|truck|trailer|unit|vehicle) (.+)$/i);
    if ((status || date || linked) && (!relation || linked)) {
      if (linked && hasUnparsedIdentityModifiers(linked[2])) return null;
      const account=linked?.[1].toLowerCase()==='customer';
      const unitType=linked?.[1].toLowerCase()==='truck' ? 'Truck' : linked?.[1].toLowerCase()==='trailer' ? 'Trailer' : null;
      return parseRecordQuery({kind,query:'',mode:'list',customer:account?literal(linked[2]):null,unitType,
        filters:{status,period:periodFor(date?.[1].toLowerCase(),now,timezone),unit:linked&&!account?literal(linked[2]):null}});
    }
  }
  const directQuestion=value.match(/^(?:what(?:'s| is) (?:the )?(?:current )?status of|who owns)\s+(?:the\s+)?(work\s*order|job|inspection|purchase\s*order|po|unit|vehicle|truck|trailer)\s+(?:#)?(.+)$/i);
  if (directQuestion) return explicitRecordQuery('find '+directQuestion[1]+' '+directQuestion[2]);
  const match=value.match(/^(find|search for|look up|show(?: me)?|open|list)\s+(?:the\s+)?(customer|vehicle|unit|truck|trailer|work\s*order|job|inspection|purchase\s*order|po|part|supplier(?!\s+invoice)|vendor(?!\s+invoice)|estimate|payment|planned\s+service|service\s+plan|stock\s+task|stock\s+receipt|fill\s+entr(?:y|ie)|serialized\s+unit|(?:customer\s+|supplier\s+|vendor\s+)?invoice)(s?)\b(?:\s+(?:number\s+|#)?(.+))?$/i);
  if (!match || hasUnparsedIdentityModifiers(match[4])
    || /^(?:cost(?:s| of)?|spend(?:ing)?|usage|quantit(?:y|ies)|history)\b/i.test(unquotedText(match[4]))) return null;
  const kind=aliases[match[2].replace(/\s/g,'').toLowerCase().replace(/^fillentrie$/,'fillentry')];
  const mode=match[3] || /^list$/i.test(match[1]) ? 'list' : 'single';
  const unitType=/^truck$/i.test(match[2]) ? 'Truck' : /^trailer$/i.test(match[2]) ? 'Trailer' : null;
  return parseRecordQuery({kind,query:literal(match[4] || ''),mode,customer:null,unitType});
}

export function parseRecordQuery(value) {
  const parsed=recordQuerySchema.safeParse(value);
  if (!parsed.success) return null;
  const {kind,customer,unitType,filters}=parsed.data;
  if (customer && !['vehicle','invoice','estimate','payment','service_plan'].includes(kind)) return null;
  if (unitType && !['vehicle','vehicle_history','inspection','workorder','service_plan','fill'].includes(kind)) return null;
  if (filters?.unit && !['vehicle_history','inspection','workorder','service_plan','fill'].includes(kind)) return null;
  if (filters?.period && !Object.hasOwn(RECORD_DATE_BASIS,kind)) return null;
  const status=kind==='purchase' && filters?.status==='pending_approval' ? 'awaiting_approval' : filters?.status;
  if (status && !RECORD_STATUS_BY_KIND[kind]?.includes(status)) return null;
  return filters ? {...parsed.data,filters:{...filters,status}} : parsed.data;
}
