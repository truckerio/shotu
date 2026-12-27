import { explicitRecordQuery } from './ask-record-query.js';
import { reportAskServiceInternals } from '../reports/reports-ask.service.js';

const workOrders = /\b(?:work[ -]*(?:ord(?:ers|es|rs)|oders)|wos|jobs)\b/;
const dates = /\b(?:today|yesterday|(?:this|last) (?:week|month|year)|(?:last|past) [1-9]\d? days)\b/g;
const reviewWords = /\b(?:review|check|audit|verify|flag|unusual(?:ly)?|suspicious|excessive|excess|unnecessary|abnormal|outliers?|anomalies|extra|odd|wrong|too many|out of line|look(?:s)? off|problems?)\b/;
const filters = /\b(?:active|open|closed|completed|pending|cancelled|canceled|assigned|unassigned|status|in progress|customers?|units?|trucks?|trailers?|mechanics?|vehicles?|invoices?|odoo|costs?|prices?|total|count|compare|how many|spen[dt]|labou?r|paid|payments?|stock|delete|remove|cancel|edit|send|approve)\b/;
const normalize = text => text.toLowerCase().replace(/['’]s\b/g,'').replace(/[,?.!—–]/g,' ').replace(/\s+/g,' ').trim();
const calendarText = text => normalize(text || '')
  .replace(/\b(?:month to date|mtd)\b/g,'this month').replace(/\b(?:week to date|wtd)\b/g,'this week')
  .replace(/\b(?:year to date|ytd)\b/g,'this year').replace(/\bcurrent\b/g,'this').replace(/\bprevious\b/g,'last')
  .replace(/\b(?:past|last) (?:two|2) weeks\b/g,'past 14 days')
  .replace(/\bmnth\b/g,'month').replace(/\bchek\b/g,'check').replace(/\bpls\b/g,'please');

export function unsupportedReviewFilters(text) {
  return filters.test(calendarText(text).split(/\b(?:like|for example|such as|e g)\b/)[0]);
}

function creationPeriod(phrase, now, timezone) {
  const { localToday, shift } = reportAskServiceInternals;
  const today = localToday(now, timezone);
  if (phrase === 'today' || phrase === 'yesterday') {
    const day = phrase === 'today' ? today : shift(today,-1);
    return { from:day, to:day };
  }
  if (phrase === 'last year') {
    const year=Number(today.slice(0,4))-1;
    return {from:year+'-01-01',to:year+'-12-31'};
  }
  const rolling=phrase.match(/(\d+) days$/);
  if (rolling) return {from:shift(today,1-Number(rolling[1])),to:today};
  return explicitRecordQuery('show workorders '+phrase,{now,timezone}).filters.period;
}

function locationIds(locations,name) {
  return locations.filter(l=>l.name && name &&
    [normalize(l.name),normalize(l.name.split(',')[0])].includes(name)).map(l=>l.id);
}

// Only consume a list or parts review when its entire scope is understood.
// In particular, an example quantity isn't a unit number or a record search.
export function parseWorkorderRequest(text, locations, {timezone='UTC',now=new Date(),selectedCount=locations.length}={}) {
  const value = calendarText(text);
  if (!workOrders.test(value)) return null;
  const review = reviewWords.test(value);
  const question = review ? value.split(/\b(?:like|for example|such as)\b/)[0] : value;
  const command = /^(?:(?:can|could|would) you )?(?:please )?(?:show|list|find|get|pull|review|check|audit|verify|flag|which)\b/;
  if (!command.test(value) && !(review && /\b(?:any|anything|what|which|did|look over|look for)\b/.test(question))) return null;
  if (filters.test(question)) return null;
  const periods = question.match(dates) || [];
  const example = value.slice(question.length);
  if (selectedCount!==1 && /\bthis (?:yard|shop|location)\b/.test(question)) {
    return {clarification:'Which shop should I review? Include its name and the creation period.'};
  }
  if (example.match(dates) || /\b(?:in|[12]\d{3}|yard|shop|location|at|from|by|unit|customer)\b/.test(example)) {
    return {clarification:'Please put the shop and creation period before the example so I can apply the right filters.'};
  }
  if (!review && !/\b(?:yard|shop|location|by|at|all)\b/.test(question)) return null;
  if (!review && (!periods.length || explicitRecordQuery(value,{now,timezone}))) return null;
  if (periods.length !== 1) return {clarification:'Which one date range should I use for workorder creation?'};

  let remaining = question.replace(dates,' ').replace(workOrders,' ')
    .replace(/\b(?:can|could|would|you|please|show|me|mw|list|find|get|pull|up|which|all|the|our|were|was|created?|made|opened|entered|during|in|from|at|by|for|this|shop|location|yard)\b/g,' ');
  if (review) remaining = remaining.replace(new RegExp(reviewWords,'g'),' ')
    .replace(/\b(?:and|then|if|they|them|are|right|correct|looks?|any|that|have|with|their|parts?|usage|quantities|quantity|counts?|errors?|mistakes?|anything|there|do|did|we|use|used|had|on|over|about|what|of|high|see|number|listed)\b/g,' ');
  remaining = normalize(remaining);
  const ids = locationIds(locations,remaining);
  if ((remaining && ids.length !== 1) || (!remaining && /\b(?:yard|shop|location)\b/.test(question) && !/\bthis (?:yard|shop|location)\b/.test(question))) {
    if (!review && !/\b(?:by|at|yard|shop|location)\b/.test(question)) return null;
    return {clarification:'Which single shop should I use? Include its full name, the creation period and whether to review parts quantities.'};
  }
  return { locationIds:ids.length ? ids : null, period:creationPeriod(periods[0],now,timezone), review };
}

export function workorderFollowup(text,latest,locations,calendar) {
  const prior=latest?.recordAccess;
  const period=latest?.recordQuery?.filters?.period;
  if (!prior?.createdList || !period) return null;
  const value=calendarText(text);
  const subject=value.replace(/^(?:and |what about |how about |(?:do the )?same (?:thing )?(?:for|at) )/,'');
  const base={locationIds:prior.locationIds,period,review:prior.createdList==='review'};
  if (/^(?:review|audit|check) (?:them|these|those)(?: for (?:unusual |excessive |extra )?(?:parts|quantities|part quantities))?$/.test(value)) return {...base,review:true};
  const periods=subject.match(dates) || [];
  if (subject===value && periods[0]!==subject) return null;
  if (periods.length>1) return {clarification:'Which one date range should I use for workorder creation?'};
  if (periods.length) base.period=creationPeriod(periods[0],calendar.now,calendar.timezone);
  const name=normalize(subject.replace(dates,' ').replace(/\b(?:for|at|the|in)\b/g,' '));
  if (!name && periods.length) return base;
  const matches=locationIds(locations,name.replace(/ (yard|shop|location)$/,''));
  if (matches.length===1) return {...base,locationIds:matches};
  if (matches.length || /\b(?:yard|shop|location)\b/.test(name)) return {clarification:'Which shop should I use? Include the full location name.'};
  return null;
}
