import { explicitRecordQuery } from './ask-record-query.js';

const request = /^(?:(?:can|could|would|will) you )?(?:(?:please|pls|plz) )?(?:(?:show|shwo|showw|list|find|pull up|bring up|look up|fetch|get|give)(?: me)?|let me see|(?:can|could|may) i (?:see|get|have)|(?:i )?(?:need|want)(?: to (?:see|view))?|i['’]d like(?: to see)?) (.+)$/i;
const aliases = new Map([
  ['jobs','workorders'], ['wos','workorders'], ['workordes','workorders'], ['workoders','workorders'],
  ['workordrs','workorders'], ['pos','purchase orders'], ['purchases','purchase orders'],
  ['vendors','suppliers'], ['invoics','invoices'], ['invocies','invoices'], ['insepctions','inspections'],
  ['inspectons','inspections'], ['custmers','customers'], ['truks','trucks'], ['trailerss','trailers'],
]);

// Only an explicit identifier is safe to pass to the canonical parser's
// permissive name search. A date, filter or other clause is not a name.
function identity(subject,calendar) {
  const match=subject.match(/^([a-z ]+?) (?:number |#)?("[^"]+"|“[^”]+”|[a-z0-9][a-z0-9._/-]*)$/i);
  if (!match) return null;
  const [,noun,value]=match;
  if (!/^["“]/.test(value) && (!/\d/.test(value) || (/^(19|20)\d\d$/.test(value) && !subject.includes('#')))) return null;
  const result=explicitRecordQuery('find '+subject,calendar);
  const literal=value.replace(/^["“]|["”]$/g,'');
  if (result?.mode==='single' && result.query===literal) return result;
  if (result?.filters?.unit===literal && !result.query && !result.customer &&
    /^(?:(?:service|repair) history|inspections|work ?orders) for (?:unit|vehicle|truck|trailer)$/i.test(noun)) return result;
  return null;
}

export function conversationalRecord(text,calendar={}) {
  const value=String(text || '').trim().replace(/[?!.]+$/,'').replace(/,? (?:please|pls|plz)$/i,'')
    .replace(/^(?:please|pls|plz),? +/i,'').replace(/"[^"]*"|“[^”]*”|\s+/g,token=>token.trim() ? token : ' ');
  const match=request.exec(value);
  if (!match) return null;
  const body=match[1].replace(/^(?:a list of |the list of )?(?:all (?:of )?)?(?:the |my |our )?/i,'');
  if (/^[a-z ]+$/i.test(body)) {
    if (/\b(?:in|from|during)$|\b(?:amounts?|totals?|prices?|costs?)\b/i.test(body)) return null;
    const subject=body.toLowerCase().replace(/\b[a-z]+\b/g,word=>aliases.get(word) || word)
      .replace(/^(work ?orders|inspections|suppliers|purchase orders) (?:that are |which are |are )(?:still )?(open|closed|active|inactive|completed|assigned|cancelled|in progress|awaiting approval)$/, '$2 $1');
    const result=explicitRecordQuery('show '+subject,calendar);
    if (result?.mode==='list' && !result.query && !result.customer && !result.filters?.unit &&
        result.kind!=='vehicle_history') return result;
  }
  return identity(body,calendar);
}
