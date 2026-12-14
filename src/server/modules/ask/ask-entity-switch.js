// A narrow follow-up command can identify its literal target without trusting
// the provider's entity kind. Other questions keep the normal planner path.
export function reportEntitySwitchDirective(question, prior, capabilities) {
  if (!prior) return null;
  const match=String(question || '').trim().replace(/[.!?]+$/,'').match(/^switch(?: (?:the )?(supplier|vendor|shop|yard|location))? to (.+)$/i);
  if (!match) return null;
  let kind=match[1]?.toLowerCase(), text=match[2].trim();
  const prefix=!kind && text.match(/^(?:the )?(supplier|vendor|shop|yard|location)\s+(.+)$/i);
  if (prefix) { kind=prefix[1].toLowerCase(); text=prefix[2].trim(); }
  text=text.replace(/(?:,\s*|\s+and\s+)(?:keep|retain|use) (?:the )?same (?:day|dates?|date range|period)$/i,'').trim();
  // A second instruction needs normal interpretation, including any date change.
  if (/(?:,\s*|\s+and\s+)(?:keep|retain|use|show|change|clear|remove|include|exclude)\b/i.test(text)) return null;
  if (/^".*"$|^“.*”$|^'.*'$/u.test(text)) text=text.slice(1,-1).trim();
  if (!text || text.length>160) return null;
  if (kind) return {kind:['supplier','vendor'].includes(kind)?'supplier':'location',text};
  const metrics=prior.metrics || [prior.metric];
  const suppliers=Boolean(prior.filters?.supplierId) || metrics.some(metric=>capabilities?.[metric]?.dimensions?.includes('supplier'));
  return suppliers ? {kind:null,text} : null;
}

export function implicitSwitchKind(directive, suppliers, authorizedLocations) {
  const name=directive.text.toLocaleLowerCase('en-US');
  const location=authorizedLocations.some(item=>item.name.toLocaleLowerCase('en-US').includes(name));
  if (location && suppliers.choices.length) return null;
  return location ? 'location' : 'supplier';
}
