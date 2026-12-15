import { unquotedText } from './ask-record-query.js';

const rules = {
  low_stock: 'Use each part’s saved minimum, or enter a threshold for available stock (at or below)?',
  overdue_invoices: 'Use recorded invoice terms only, or enter fallback days for missing terms (for example, Net 30)?',
};
const shop = 'Which one shop should I check? Enter the shop name.';
function metricFor(text) {
  if (/\b(?:low[- ](?:on )?(?:stock|inventory)|(?:stock|inventory) (?:is |are |running )?low|running low on (?:parts|supplies))\b/i.test(text)) return 'low_stock';
  if (/\binvoices?\b/i.test(text) && /\b(?:overdue|past[- ]due)\b/i.test(text)) return 'overdue_invoices';
  return null;
}

// Numeric inputs come from the operator, never from a model-generated default.
export function attentionRequest(question, latest, prior) {
  const text = unquotedText(question).trim().replace(/\s+/g, ' ');
  const saved = latest?.type === 'clarification' && latest.clarificationContext;
  const prompt = saved?.exchanges?.at(-1)?.question;
  const answering = prompt === shop || Object.values(rules).includes(prompt);
  const explicit = metricFor(text);
  const termsReply = prompt === rules.overdue_invoices &&
    /^(?:use )?(?:(?:recorded|saved|existing) )?invoice terms(?: only)?(?: please)?[.!]?$/i.test(text);
  if (answering && !explicit && !termsReply && /\b(?:report|work ?orders?|inspections?|purchases?|invoices?|repairs?|customers?)\b/i.test(text)) return null;
  const original = answering && !explicit ? saved.originalQuestion : question;
  const metric = explicit || (answering && metricFor(unquotedText(original)))
    || (/^(?:use |try )?(?:net ?\d+|(?:at or below|threshold) \d+(?:\.\d+)?)\s*$/i.test(text) && prior?.metric);
  if (!Object.hasOwn(rules,metric)) return null;
  const clarification = message => ({type:'clarification',text:message,sources:[],clarificationContext:{
    originalQuestion:original.slice(0,2000),
    exchanges:[...(answering && !explicit ? saved.exchanges.slice(-2).map((e,i,arr)=>i===arr.length-1 ? {...e,answer:question}:e) : []),{question:message,answer:null}],
  }});
  const options = {metric};
  const stock = metric === 'low_stock';
  const pendingShop = prompt === shop && !explicit;
  const input = pendingShop ? saved.exchanges.findLast(e=>e.question===rules[metric])?.answer || original : text;
  const value = unquotedText(input).trim().replace(/[?!.]$/,'').replace(/\s+please$/i,'');
  if (/\b(?:under|less than|fewer than|above|over|greater than)\s+\d/i.test(value) || /\d\s+(?:or|and)\s+(?:net\s*)?\d/i.test(value)) {
    return {response:clarification(rules[metric])};
  }
  const savedRule = stock ? /\b(?:saved|configured|shop|default) (?:stock )?(?:minimums?|rules?|thresholds?|policies)\b/i : /\b(?:recorded|saved|existing|invoice) (?:invoice )?(?:terms|due dates?)\b/i;
  const amount = stock ? /(?:at or below|up to|or less than or equal to|threshold(?: of)?|<=)\s*(\d+(?:\.\d{1,3})?)(?=\s|$)/i
    : /\bnet\s*(\d{1,4})(?=\s|$)/i;
  const answer = stock ? /^(?:use )?(\d+(?:\.\d{1,3})?)(?: units?)?$/i : /^(?:use )?(\d{1,4})(?: days?)?$/i;
  const number = amount.exec(value)?.[1] ?? answer.exec(value)?.[1];
  if (number !== undefined && Number(number) <= (stock ? 999999999.999 : 3650)) {
    options[stock ? 'threshold' : 'netDays'] = Number(number);
  } else if (!savedRule.test(value) || /\bnet\s*\d|at or below|threshold of/i.test(value)) {
    return {response:clarification(rules[metric])};
  }
  return {options, askShop:()=>clarification(shop)};
}
