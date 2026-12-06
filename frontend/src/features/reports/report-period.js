function dateAtUtc(value) {
  return new Date(`${value}T00:00:00Z`);
}

function isoDate(value) {
  return value.toISOString().slice(0, 10);
}

function addDays(value, days) {
  const date = dateAtUtc(value);
  date.setUTCDate(date.getUTCDate() + days);
  return isoDate(date);
}

function monthEnd(value) {
  const date = dateAtUtc(value);
  date.setUTCMonth(date.getUTCMonth() + 1, 0);
  return isoDate(date);
}

export function drilldownPeriod(point, parentPeriod) {
  const start = point?.grain === "month" && /^\d{4}-\d{2}$/.test(point?.key || "") ? `${point.key}-01` : point?.key?.slice(0, 10);
  if (!start || !parentPeriod?.from || !parentPeriod?.to) return null;
  const end = point.grain === "month" ? monthEnd(start) : point.grain === "week" ? addDays(start, 6) : start;
  return { from: start < parentPeriod.from ? parentPeriod.from : start, to: end > parentPeriod.to ? parentPeriod.to : end };
}
