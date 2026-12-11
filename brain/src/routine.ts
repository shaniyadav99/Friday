// Routine learning — FRIDAY is never told your schedule, she infers it.
// Every phone event / chat bumps cheap aggregates; the model below is read from them.
// Wearable sleep sessions (Health Connect) override phone-based guesses when present.

import type { Store } from './store';
import { localParts, logicalDay, median, minutesToHHMM, localMinutes, DAY } from './time';

export interface RoutineModel {
  daysObserved: number;
  confidence: 'none' | 'low' | 'medium' | 'high';
  weekday: { wake: string | null; sleep: string | null };
  weekend: { wake: string | null; sleep: string | null };
  /** Local hours when the user is usually on the phone (top 6). */
  busiestPhoneHours: number[];
  /** Local hours when the user usually talks to FRIDAY — best moments to reach out. */
  bestTalkHours: number[];
  sleepSource: 'wearable' | 'phone' | 'none';
  avgSleepHours: number | null;
}

export function recordActivity(store: Store, ts: number, tz: string, kind: 'phone' | 'chat') {
  const day = logicalDay(ts, tz);
  const p = localParts(ts, tz);
  store.run(
    `INSERT INTO activity_days (day, first_ts, last_ts, n, dow) VALUES (?, ?, ?, 1, ?)
     ON CONFLICT(day) DO UPDATE SET
       first_ts = MIN(first_ts, excluded.first_ts),
       last_ts = MAX(last_ts, excluded.last_ts),
       n = n + 1`,
    day,
    ts,
    ts,
    p.dow,
  );
  store.run(
    `INSERT INTO activity_hours (kind, dow, hour, n) VALUES (?, ?, ?, 1)
     ON CONFLICT(kind, dow, hour) DO UPDATE SET n = n + 1`,
    kind,
    p.dow,
    p.hour,
  );
}

/** Minutes after midnight; times before noon for "sleep" are shifted +24h so 00:30 sorts after 23:30. */
function sleepMinutes(ts: number, tz: string) {
  const m = localMinutes(ts, tz);
  return m < 12 * 60 ? m + 1440 : m;
}

export function computeRoutine(store: Store, tz: string, now: number): RoutineModel {
  const since = now - 28 * DAY;
  const today = logicalDay(now, tz);
  const days = store
    .all<{ day: string; first_ts: number; last_ts: number; n: number; dow: number }>(
      'SELECT day, first_ts, last_ts, n, dow FROM activity_days WHERE first_ts >= ? AND n >= 5 ORDER BY day',
      since,
    )
    .filter((d) => d.day !== today); // today is incomplete

  // Wearable sleep sessions: value = minutes asleep, ts = wake-up time.
  const sleeps = store.all<{ ts: number; value: number }>(
    "SELECT ts, value FROM health WHERE metric = 'sleep_session' AND ts >= ? AND value >= 120",
    since,
  );

  const isWeekend = (dow: number) => dow === 0 || dow === 6;
  // Friday and Saturday nights are the "weekend" bedtimes.
  const isWeekendNight = (dow: number) => dow === 5 || dow === 6;
  const wakeOf = (weekend: boolean) => {
    if (sleeps.length >= 3) {
      const xs = sleeps.filter((s) => isWeekend(localParts(s.ts, tz).dow) === weekend).map((s) => localMinutes(s.ts, tz));
      if (xs.length) return median(xs);
    }
    const xs = days.filter((d) => isWeekend(d.dow) === weekend).map((d) => localMinutes(d.first_ts, tz));
    return median(xs);
  };
  const sleepOf = (weekend: boolean) => {
    if (sleeps.length >= 3) {
      const xs = sleeps
        .map((s) => ({ start: s.ts - s.value * 60_000 }))
        .filter((s) => isWeekendNight(localParts(s.start - 6 * 3_600_000, tz).dow) === weekend)
        .map((s) => sleepMinutes(s.start, tz));
      if (xs.length) return median(xs);
    }
    const xs = days.filter((d) => isWeekendNight(d.dow) === weekend).map((d) => sleepMinutes(d.last_ts, tz));
    return median(xs);
  };
  const fmt = (m: number | null) => (m == null ? null : minutesToHHMM(m));

  const topHours = (kind: string, k: number) =>
    store
      .all<{ hour: number; total: number }>(
        'SELECT hour, SUM(n) AS total FROM activity_hours WHERE kind = ? GROUP BY hour ORDER BY total DESC LIMIT ?',
        kind,
        k,
      )
      .map((r) => Number(r.hour));

  const avgSleep = sleeps.length ? sleeps.reduce((a, s) => a + s.value, 0) / sleeps.length / 60 : null;
  const n = days.length;

  return {
    daysObserved: n,
    confidence: n === 0 ? 'none' : n < 5 ? 'low' : n < 14 ? 'medium' : 'high',
    weekday: { wake: fmt(wakeOf(false)), sleep: fmt(sleepOf(false)) },
    weekend: { wake: fmt(wakeOf(true)), sleep: fmt(sleepOf(true)) },
    busiestPhoneHours: topHours('phone', 6),
    bestTalkHours: topHours('chat', 4),
    sleepSource: sleeps.length >= 3 ? 'wearable' : n ? 'phone' : 'none',
    avgSleepHours: avgSleep == null ? null : Math.round(avgSleep * 10) / 10,
  };
}

/** True if `ts` falls inside the learned sleep window (with 30 min margin). Unknown routine → 23:30–07:00. */
export function isLikelyAsleep(r: RoutineModel, ts: number, tz: string) {
  const p = localParts(ts, tz);
  const morning = p.hour < 12;
  // The night this instant belongs to, and the morning that follows it.
  const nightDow = morning ? localParts(ts - 12 * 3_600_000, tz).dow : p.dow;
  const morningDow = morning ? p.dow : localParts(ts + 12 * 3_600_000, tz).dow;
  const sleepStr = (nightDow === 5 || nightDow === 6 ? r.weekend : r.weekday).sleep;
  const wakeStr = (morningDow === 0 || morningDow === 6 ? r.weekend : r.weekday).wake;
  const toMin = (str: string | null, fallback: number) => {
    if (!str) return fallback;
    const [h, m] = str.split(':').map(Number);
    return h * 60 + m;
  };
  const sleep = (toMin(sleepStr, 23 * 60 + 30) + 30) % 1440;
  const wake = (toMin(wakeStr, 7 * 60) - 15 + 1440) % 1440;
  const now = p.hour * 60 + p.minute;
  return sleep > wake ? now >= sleep || now < wake : now >= sleep && now < wake;
}

/** Next local HH:MM after the learned wake-up time (used to postpone non-urgent messages). */
export function wakeTime(r: RoutineModel, ts?: number, tz?: string) {
  if (ts != null && tz) {
    const p = localParts(ts, tz);
    const morningDow = p.hour < 12 ? p.dow : localParts(ts + 12 * 3_600_000, tz).dow;
    if (morningDow === 0 || morningDow === 6) return r.weekend.wake ?? r.weekday.wake ?? '07:30';
  }
  return r.weekday.wake ?? r.weekend.wake ?? '07:30';
}

/** When to wake up for the nightly reflection: ~1h after usual sleep, else 02:30. */
export function reflectionTime(r: RoutineModel) {
  const s = r.weekday.sleep;
  if (!s) return '02:30';
  const [h, m] = s.split(':').map(Number);
  return minutesToHHMM(h * 60 + m + 60);
}

export function describeRoutine(r: RoutineModel) {
  if (r.confidence === 'none') return 'Routine: still learning (no data yet). Do not assume a schedule; ask naturally when useful.';
  const hrs = (xs: number[]) => (xs.length ? xs.map((h) => `${h}:00`).join(', ') : 'unknown');
  return [
    `Routine (learned from ${r.daysObserved} days, confidence ${r.confidence}, sleep data from ${r.sleepSource}):`,
    `- Weekdays: wakes ~${r.weekday.wake ?? '?'}, sleeps ~${r.weekday.sleep ?? '?'}`,
    `- Weekends: wakes ~${r.weekend.wake ?? '?'}, sleeps ~${r.weekend.sleep ?? '?'}`,
    r.avgSleepHours != null ? `- Average sleep: ${r.avgSleepHours} h` : '',
    `- Most active on phone around: ${hrs(r.busiestPhoneHours)}`,
    `- Usually talks to you around: ${hrs(r.bestTalkHours)}`,
  ]
    .filter(Boolean)
    .join('\n');
}
