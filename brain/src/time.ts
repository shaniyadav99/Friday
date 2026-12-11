// Time helpers. Everything is stored as UTC ms; routine logic works in the user's local time zone.

const DOW: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;

/** Logical day starts at 04:00 local, so a 1 AM bedtime still belongs to "yesterday". */
export const DAY_START_HOUR = 4;

export function localParts(ts: number, tz: string) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    weekday: 'short',
    hourCycle: 'h23',
  }).formatToParts(new Date(ts));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    hour: Number(get('hour')),
    minute: Number(get('minute')),
    dow: DOW[get('weekday')] ?? 0,
  };
}

/** Local minutes since midnight. */
export function localMinutes(ts: number, tz: string) {
  const p = localParts(ts, tz);
  return p.hour * 60 + p.minute;
}

/** Offset (ms) of tz from UTC at instant ts. */
export function tzOffsetMs(ts: number, tz: string) {
  const p = localParts(ts, tz);
  const [y, m, d] = p.date.split('-').map(Number);
  const floored = ts - (ts % 60_000);
  return Date.UTC(y, m - 1, d, p.hour, p.minute) - floored;
}

export function logicalDay(ts: number, tz: string) {
  return localParts(ts - DAY_START_HOUR * HOUR, tz).date;
}

/** Next UTC instant (after `now`) when local clock shows HH:MM. */
export function nextLocalTime(hhmm: string, tz: string, now: number) {
  const [h, m] = hhmm.split(':').map(Number);
  const off = tzOffsetMs(now, tz);
  const p = localParts(now, tz);
  const [y, mo, d] = p.date.split('-').map(Number);
  let t = Date.UTC(y, mo - 1, d, h || 0, m || 0) - off;
  while (t <= now) t += DAY;
  return t;
}

export function minutesToHHMM(min: number) {
  const m = ((Math.round(min) % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

export function fmtLocal(ts: number, tz: string) {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: tz,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(ts));
}

export function median(xs: number[]) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}
