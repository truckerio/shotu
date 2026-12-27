// These are review cues, not vehicle specifications. Only compare quantities
// within this authorized result set, never listed quantities against usage.
const usage = new Set(['Used', 'Installed', 'Installed, pending approval']);
const units = new Map([['each','ea'], ['sets','set'], ['kits','kit']]);
function totals(lines) {
  const items = new Map();
  for (const line of lines || []) {
    const listed = line.status === 'Listed';
    if (!listed && !usage.has(line.status)) continue;
    const part = line.part?.trim();
    const name = [part, line.description].filter(Boolean).join(' ');
    const code = line.unit?.trim().toLowerCase();
    const unit = units.get(code) || code;
    const quantity = Number(line.quantity);
    if (!unit || !name || !Number.isFinite(quantity) || quantity <= 0
      || /^(h|hrs?|hours?|mins?|minutes?)$/.test(unit) || /\blabou?r\b/i.test(name)) continue;
    const brakeSet = /\bbrakes?\b/i.test(name)
      && (['set','kit'].includes(unit) || (unit === 'ea' && /\b(?:sets?|kits?)\b/i.test(name)));
    const key = JSON.stringify([listed, part?.toUpperCase() || null, part ? null : name, unit]);
    const item = items.get(key) || {key, part, name, unit, listed, quantity:0};
    item.quantity += quantity;
    item.brakeSet ||= brakeSet;
    items.set(key, item);
  }
  return [...items.values()];
}

function display(value) {
  return String(Number(value.toPrecision(12)));
}

export function reviewQuantities(jobs) {
  const orders = jobs.map(job=>totals(job.lines));
  const peers = new Map();
  for (const items of orders) for (const item of items) {
    if (!item.part) continue;
    if (!peers.has(item.key)) peers.set(item.key, []);
    peers.get(item.key).push(item);
  }
  // Leave each order out of its own baseline, including for even samples.
  for (const group of peers.values()) {
    const count = group.length - 1;
    if (count < 3) continue;
    group.sort((a,b)=>a.quantity-b.quantity);
    group.forEach((item,index)=>{
      const at = rank=>group[rank < index ? rank : rank+1].quantity;
      item.median = (at(Math.floor((count-1)/2)) + at(Math.floor(count/2))) / 2;
      item.count = count;
    });
  }

  return orders.map((items,index)=>{
    if (!items.length) return {checked:false, flagged:false, reason:jobs[index].lines == null
      ? 'Part details unavailable.' : 'No eligible part quantities with units to check.'};
    const findings = [], brakes = [];
    for (const item of items) {
      const label = item.name.slice(0,80);
      const evidence = `${label} · ${display(item.quantity)} ${item.unit} ${item.listed ? 'listed' : 'used'}`;
      if (/\bbrakes?\b/i.test(item.name)) brakes.push(evidence);
      if (item.median && item.quantity >= 3 * item.median) {
        findings.push(`${evidence}, median ${display(item.median)} ${item.unit} across ${item.count} other jobs with this part.`);
      } else if (item.brakeSet && item.quantity >= 10) {
        findings.push(`${evidence}. Verify pack size and axle configuration.`);
      }
    }
    const compared = items.filter(item=>item.median).length;
    const reason = findings.length ? findings[0] + (findings.length > 1 ? ` +${findings.length-1} more flags.` : '')
      : compared === items.length ? 'No quantity reached 3× its peer median.'
      : `Too few comparable jobs for ${items.length-compared} of ${items.length} part quantities.`;
    return {checked:true, compared, brake:brakes.length>0, flagged:findings.length > 0,
      reason:!findings.length && brakes.length ? brakes.join(', ').slice(0,240)+'. '+reason : reason};
  });
}
