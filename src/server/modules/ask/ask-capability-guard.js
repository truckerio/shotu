// Only explicit requests for unrecorded or incomplete measures are intercepted.
export function unsupportedAskRequest(question) {
 const text=String(question || '').toLowerCase();
 const fills=/\b(?:fills?|filled|refills?|refilled|fuelings?|fuelled|fueling|dispens(?:e|ed|ing))\b/.test(text);
 // Match the counted thing, rather than unrelated quantity words elsewhere.
 const fillCount=/\b(?:how many|number of|count)(?:\s+(?!gallons?\b|liters?\b|litres?\b|quarts?\b|ounces?\b|quantity\b|volume\b|amount\b)[a-z0-9-]+){0,4}\s+(?:fills?|refills?|fill-ups?|fuelings?|dispensing events?)\b|\b(?:fill|refill|fueling|dispensing)(?:[- ]event)?\s+(?:counts?|frequency)\b/.test(text);
 const frequency=/\b(?:how many times|how often|frequency)\b/.test(text);
 if(fillCount || (frequency && fills)) return {type:'unavailable',text:'Individual physical fill events are not recorded, so I cannot count them. Recorded usage quantities can be reported by part, day, yard or truck.',sources:[]};
 const repair=/\b(?:repair|maintenance)\b/.test(text) && /\b(?:cost|costs|costed|expensive)\b/.test(text);
 const labor=/\b(?:internal|in-house|in house)\s+labor\b/.test(text);
 const outside=/\b(?:outside|external|third.party)\s+(?:vendors?|repairs?|bills?|costs?)\b/.test(text);
 if(repair && labor && outside) return {type:'unavailable',text:'Complete repair cost including internal labor and outside vendors is not available. Known parts cost and invoiced charges are available as separate reports.',sources:[]};
 return null;
}
