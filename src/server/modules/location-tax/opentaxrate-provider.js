import { createHash } from 'node:crypto';

const states = Object.fromEntries(`AL:Alabama|AK:Alaska|AZ:Arizona|AR:Arkansas|CA:California|CO:Colorado|CT:Connecticut|DE:Delaware|FL:Florida|GA:Georgia|HI:Hawaii|ID:Idaho|IL:Illinois|IN:Indiana|IA:Iowa|KS:Kansas|KY:Kentucky|LA:Louisiana|ME:Maine|MD:Maryland|MA:Massachusetts|MI:Michigan|MN:Minnesota|MS:Mississippi|MO:Missouri|MT:Montana|NE:Nebraska|NV:Nevada|NH:New Hampshire|NJ:New Jersey|NM:New Mexico|NY:New York|NC:North Carolina|ND:North Dakota|OH:Ohio|OK:Oklahoma|OR:Oregon|PA:Pennsylvania|RI:Rhode Island|SC:South Carolina|SD:South Dakota|TN:Tennessee|TX:Texas|UT:Utah|VT:Vermont|VA:Virginia|WA:Washington|WV:West Virginia|WI:Wisconsin|WY:Wyoming|DC:District of Columbia`.split('|').flatMap(entry => { const [code,name]=entry.split(':'); return [[code,code],[name.toUpperCase(),code]]; }));
const matches = new Set(['statewide','street','zip4','zip5','map','zip_area','authority']);
const kinds = new Set(['state','county','city','district']);
const zeroStates = new Set(['OR','DE','NH','MT']);
const failure = errorReason => ({provider:null,errorReason});
const normalize = value => String(value ?? '').trim().replace(/\s+/g,' ').toUpperCase();
export function locationTaxAddressHash(address) { return createHash('sha256').update(normalize(address)).digest('hex'); }
function parseAddress(address) {
  if (typeof address !== 'string' || address.length > 300) return null;
  const parts = address.trim().split(',').map(part=>part.trim());
  if (parts.length === 4 && /^(?:USA|US|United States(?: of America)?)$/i.test(parts[3])) parts.pop();
  if (parts.length !== 3 || !/\d/.test(parts[0]) || !/[a-z]/i.test(parts[0]) || !/[a-z]/i.test(parts[1])) return null;
  const tail = parts[2].match(/^(.+?)\s+(\d{5}(?:-\d{4})?)$/);
  const state = tail && states[normalize(tail[1])];
  return state ? {state,street:parts[0],city:parts[1],zip:tail[2]} : null;
}
export function locationTaxAddressPostalCode(address) {
  return parseAddress(address)?.zip.slice(0,5) || '';
}
function endpoint(value, path = '/v1/rate') {
  try {
    const url = new URL(value);
    if (url.username || url.password || url.search || url.hash || !(url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname)))) return null;
    return new URL(path,url);
  } catch { return null; }
}
const streetWords = {STREET:'ST', AVENUE:'AVE', BOULEVARD:'BLVD', ROAD:'RD', DRIVE:'DR', LANE:'LN', COURT:'CT', PLACE:'PL', HIGHWAY:'HWY', PARKWAY:'PKWY', TERRACE:'TER', CIRCLE:'CIR', NORTH:'N', SOUTH:'S', EAST:'E', WEST:'W', NORTHEAST:'NE', NORTHWEST:'NW', SOUTHEAST:'SE', SOUTHWEST:'SW'};
const streetKey = value => normalize(value).replace(/[.,]/g,'').split(' ').map(word=>streetWords[word] || word).join(' ');
async function confirmAddress(address, parsed, fetchImpl, env) {
  const url = endpoint(env?.OPENTAXRATE_ADDRESS_URL || 'https://geocoding.geo.census.gov', '/geocoder/locations/onelineaddress');
  if (!url) return failure('provider_not_configured');
  url.searchParams.set('address', `${parsed.street}, ${parsed.city}, ${parsed.state} ${parsed.zip}`);
  url.searchParams.set('benchmark','Public_AR_Current');
  url.searchParams.set('format','json');
  const controller = new AbortController();
  const timer = setTimeout(()=>controller.abort(),12000);
  let body;
  try {
    const response = await fetchImpl(url.toString(), {method:'GET', headers:{accept:'application/json'}, redirect:'error', signal:controller.signal});
    if (!response.ok) return failure('provider_unavailable');
    body = await response.json();
  } finally { clearTimeout(timer); }
  const found = body?.result?.addressMatches;
  if (!Array.isArray(found)) return failure('provider_unavailable');
  if (found.length !== 1) return failure('address_needs_confirmation');
  const match = found[0];
  const c = match?.addressComponents;
  const pieces = typeof match?.matchedAddress === 'string' ? match.matchedAddress.split(',').map(x=>x.trim()) : [];
  const matched = pieces.length === 4 ? {street:pieces[0],city:pieces[1],state:pieces[2],zip:pieces[3]} : null;
  const componentStreet = [c?.preQualifier,c?.preDirection,c?.preType,c?.streetName,c?.suffixType,c?.suffixDirection,c?.suffixQualifier].filter(Boolean).join(' ');
  const inputStreet = parsed.street.replace(/^\S+\s*/, '');
  if (!matched || !c || !c.streetName || streetKey(matched.street) !== streetKey(parsed.street) || streetKey(componentStreet) !== streetKey(inputStreet) || normalize(c.city) !== normalize(parsed.city) || normalize(matched.city) !== normalize(parsed.city) || states[normalize(c.state)] !== parsed.state || states[normalize(matched.state)] !== parsed.state || c.zip !== parsed.zip || matched.zip !== parsed.zip) return failure('address_needs_confirmation');
  return {confirmedAddress:match.matchedAddress,quality:'census_exact_components'};
}
// Values are JSON numbers. Convert their decimal representation to fixed integer
// billionths before summing; reject unsupported precision rather than rounding it.
function units(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) return null;
  const scaled = Math.round(value * 1e9);
  return Math.abs(value - scaled / 1e9) <= 1e-12 ? scaled : null;
}
function percent(value) {
  const whole = Math.floor(value / 1e7);
  const fraction = String(value % 1e7).padStart(7,'0').replace(/0+$/,'');
  return fraction ? `${whole}.${fraction}` : String(whole);
}
export async function lookupLocationTax(address, {fetchImpl = globalThis.fetch, env = process.env} = {}) {
  try {
    if (typeof address !== 'string' || !address.trim()) return failure('address_required');
    const parsed = parseAddress(address);
    if (!parsed) return failure('address_needs_confirmation');
    const url = endpoint(env?.OPENTAXRATE_URL);
    if (!url) return failure('provider_not_configured');
    const confirmation = await confirmAddress(address, parsed, fetchImpl, env);
    if (confirmation.errorReason) return confirmation;
    const checkedAt = new Date().toISOString();
    const date = checkedAt.slice(0,10);
    const query = {...parsed,date};
    for (const [key,value] of Object.entries({...query,code:'goods.general,service.goods.repair'})) url.searchParams.set(key,value);
    const headers = {accept:'application/json'};
    if (env.OPENTAXRATE_API_KEY) headers['x-api-key'] = env.OPENTAXRATE_API_KEY;
    const controller = new AbortController();
    const timer = setTimeout(()=>controller.abort(),12000);
    let response, body;
    try {
      response = await fetchImpl(url.toString(),{method:'GET',headers,redirect:'error',signal:controller.signal});
      if (response.status === 422) {
        try { body = await response.json(); } catch { return failure('provider_unavailable'); }
        return failure(body?.code === 'ADDRESS_NEEDS_CONFIRMATION' ? 'address_needs_confirmation' : body?.code === 'UNSUPPORTED_STATE' ? 'tax_rules_need_review' : 'provider_unavailable');
      }
      if (!response.ok) return failure('provider_unavailable');
      body = await response.json();
    } finally { clearTimeout(timer); }
    const total = units(body?.rate);
    if (body?.state !== parsed.state || total === null || total % 1000 !== 0 || typeof body.source !== 'string' || !body.source.trim() || !matches.has(body.match) || !Array.isArray(body.parts) || !body.parts.length || body.parts.length > 5) return failure('tax_rules_need_review');
    const components = [];
    let sum = 0;
    for (const part of body.parts) {
      const value = units(part?.rate);
      if (!kinds.has(part?.kind) || typeof part.code !== 'string' || !part.code.trim() || value === null || value % 1000 !== 0 || (part.name != null && (typeof part.name !== 'string' || !part.name.trim()))) return failure('tax_rules_need_review');
      const name = (part.name || `${part.kind} ${part.code}`).trim();
      if (name.length > 80) return failure('tax_rules_need_review');
      sum += value;
      components.push({name,rate:percent(value),compound:false});
    }
    if (Math.abs(sum-total) > 1 || (total === 0 && (!zeroStates.has(parsed.state) || body.match !== 'statewide'))) return failure('tax_rules_need_review');
    return {provider:'opentaxrate',addressHash:locationTaxAddressHash(address),state:parsed.state,rate:percent(total),components,evidence:{inputAddress:address,confirmedAddress:confirmation.confirmedAddress,addressQuality:confirmation.quality,query,source:body.source,match:body.match,parts:body.parts,checkedAt,effectiveDate:date,...(body.taxability === undefined ? {} : {taxability:body.taxability})},errorReason:null};
  } catch { return failure('provider_unavailable'); }
}
