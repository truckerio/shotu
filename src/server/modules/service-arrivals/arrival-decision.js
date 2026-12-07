// Pure observation state machine. Times are provider observation times, never sync times.
const radians = value => value * Math.PI / 180;
export function distanceMeters(a, b) {
  const dLat = radians(b.lat - a.lat), dLng = radians(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(radians(a.lat)) * Math.cos(radians(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(Math.min(1, h)));
}
const validCoordinate = p => p && typeof p.lat === 'number' && typeof p.lng === 'number' && Number.isFinite(p.lat) && Number.isFinite(p.lng) && Math.abs(p.lat) <= 90 && Math.abs(p.lng) <= 180;

// Select one shop deterministically before updating a visit. A 25% exit margin
// prevents ordinary boundary jitter from generating repeated visits.
export function decideArrival(state, observation, settings, now = new Date()) {
  const time = Date.parse(observation?.observedAt), current = +now;
  if (!validCoordinate(observation) || !Number.isFinite(time) || !Number.isFinite(current) || time > current + 30000 || (state?.observedAt && time <= Date.parse(state.observedAt))) return { state, event: null };
  const candidates = settings.filter(s => s.enabled && (!s.effectiveAt || (Number.isFinite(Date.parse(s.effectiveAt)) && time >= Date.parse(s.effectiveAt))) && validCoordinate(s) && Number.isFinite(s.radiusMeters) && s.radiusMeters > 0 && Number.isFinite(s.freshnessSeconds) && s.freshnessSeconds > 0 && Number.isFinite(s.dwellSeconds) && s.dwellSeconds > 0 && current - time <= s.freshnessSeconds * 1000)
    .map(s => ({ ...s, distance: distanceMeters(observation, s) })).sort((a,b) => a.distance / a.radiusMeters - b.distance / b.radiusMeters || String(a.locationId).localeCompare(String(b.locationId)));
  // No fresh settings is unknown and must not end a visit.
  if (!candidates.length) return { state, event: null };
  const old = state || { phase: 'unknown' };
  const previousShop = candidates.find(s => s.locationId === old.locationId);
  const shop = previousShop && old.phase === 'inside' && previousShop.distance <= previousShop.radiusMeters * 1.25 ? previousShop : candidates.find(s => s.distance <= s.radiusMeters);
  if (!shop) return { state: { phase:'outside', observedAt: observation.observedAt }, event:null };
  if (shop.distance > shop.radiusMeters) return { state: { ...old, observedAt: observation.observedAt }, event:null };
  if (old.locationId !== shop.locationId || !['candidate','inside'].includes(old.phase)) {
    return { state: { phase:'candidate', locationId:shop.locationId, startedAt:observation.observedAt, observedAt:observation.observedAt, bootstrap:old.phase === 'unknown' }, event:null };
  }
  if (old.phase === 'candidate' && time - Date.parse(old.observedAt) > shop.freshnessSeconds * 1000) {
    return { state: { ...old, startedAt:observation.observedAt, observedAt:observation.observedAt }, event:null };
  }
  if (old.phase === 'candidate' && time - Date.parse(old.startedAt) >= shop.dwellSeconds * 1000) {
    const next = { ...old, phase:'inside', observedAt:observation.observedAt };
    return { state: next, event: { kind:old.bootstrap ? 'presence' : 'arrival', locationId:shop.locationId, visitStartedAt:old.startedAt, confirmedAt:observation.observedAt } };
  }
  return { state: { ...old, observedAt:observation.observedAt }, event:null };
}
