// Mood / energy model (G7). Learns how sleep, body signals and the day's shape affect how Shani feels.
// Labels: one-tap daily mood check (1–5) and energy (1–5). Features are computed from FRIDAY's own data.
// Predicts today's mood/energy so she can adapt tone, workload and check-in timing — without asking every day.

import type { Store } from '../store';
import { hashFeatures, type Features } from './features';
import { LinReg } from './linear';
import { localParts, logicalDay, DAY, HOUR } from '../time';

const DIMS = 256;

function avg(store: Store, metric: string, from: number, to: number) {
  const r = store.first<{ v: number | null; n: number }>('SELECT AVG(value) AS v, COUNT(*) AS n FROM health WHERE metric = ? AND ts BETWEEN ? AND ?', metric, from, to);
  return r && Number(r.n) > 0 && r.v != null ? Number(r.v) : null;
}

/** Features describing "the state of the user" at `now` (mostly about the last 24 h vs their baseline). */
export function moodFeatures(store: Store, now: number, tz: string): Features {
  const f: Features = { bias: 1 };
  const p = localParts(now, tz);
  f[`weekend=${p.dow === 0 || p.dow === 6}`] = 1;
  f[`dow=${p.dow}`] = 1;

  const sleep = store.first<{ value: number }>("SELECT value FROM health WHERE metric = 'sleep_session' AND ts BETWEEN ? AND ? ORDER BY ts DESC LIMIT 1", now - 20 * HOUR, now);
  const sleepBase = avg(store, 'sleep_session', now - 14 * DAY, now - 20 * HOUR);
  if (sleep) {
    const h = sleep.value / 60;
    f.sleep_h = (h - 7) / 2;
    if (h < 6) f.short_sleep = 1;
    if (sleepBase) f.sleep_vs_base = (sleep.value - sleepBase) / 60 / 2;
  } else f.sleep_unknown = 1;

  const rhr = avg(store, 'resting_heart_rate', now - 24 * HOUR, now);
  const rhrBase = avg(store, 'resting_heart_rate', now - 14 * DAY, now - 24 * HOUR);
  if (rhr != null && rhrBase) f.rhr_delta = (rhr - rhrBase) / 5;
  const hrv = avg(store, 'hrv', now - 24 * HOUR, now);
  const hrvBase = avg(store, 'hrv', now - 14 * DAY, now - 24 * HOUR);
  if (hrv != null && hrvBase) f.hrv_delta = (hrv - hrvBase) / Math.max(5, hrvBase * 0.2);

  const steps = store.first<{ s: number | null }>("SELECT SUM(value) AS s FROM health WHERE metric = 'steps' AND ts BETWEEN ? AND ?", now - 24 * HOUR, now);
  if (steps?.s != null) f.steps_k = Math.min(Number(steps.s), 20_000) / 10_000;

  // Late-night phone use (00:00–04:00 local) in the last 24 h.
  const late = store.all<{ ts: number }>("SELECT ts FROM events WHERE ts >= ? AND type IN ('screen_on','unlock','app_open')", now - 24 * HOUR).filter((e) => {
    const h = localParts(e.ts, tz).hour;
    return h >= 0 && h < 4;
  }).length;
  f.late_phone = Math.min(late, 20) / 10;

  const day = logicalDay(now - DAY, tz);
  const plan = store.first<{ total: number; done: number | null }>(
    "SELECT COUNT(*) AS total, SUM(CASE WHEN status = 'done' THEN 1 ELSE 0 END) AS done FROM plan_items WHERE day = ? AND status != 'moved'",
    day,
  );
  if (plan && Number(plan.total) > 0) f.plan_done_yday = Number(plan.done ?? 0) / Number(plan.total);

  const chats = store.first<{ n: number }>("SELECT COUNT(*) AS n FROM chat WHERE role = 'user' AND ts >= ?", now - 24 * HOUR);
  f.chats = Math.min(Number(chats?.n ?? 0), 30) / 15;
  const missed = store.first<{ n: number }>("SELECT COUNT(*) AS n FROM events WHERE type = 'call' AND ts >= ? AND data LIKE '%missed%'", now - 24 * HOUR);
  f.missed_calls = Math.min(Number(missed?.n ?? 0), 10) / 5;
  return f;
}

/** Record a mood check and learn from it. */
export function logMood(store: Store, mood: number, energy: number, note: string, now: number, tz: string, source: 'user' | 'inferred' = 'user') {
  const m = Math.max(1, Math.min(5, Math.round(mood)));
  const e = energy ? Math.max(1, Math.min(5, Math.round(energy))) : 0;
  const id = store.insert('INSERT INTO mood_log (ts, day, mood, energy, note, source) VALUES (?, ?, ?, ?, ?, ?)', now, logicalDay(now, tz), m, e, note.slice(0, 300), source);
  if (source === 'user') {
    const x = hashFeatures(moodFeatures(store, now, tz), DIMS);
    const moodModel = LinReg.load(store, 'mood', DIMS);
    moodModel.update(x, m - 3); // centred
    moodModel.save(store);
    if (e) {
      const energyModel = LinReg.load(store, 'energy', DIMS);
      energyModel.update(x, e - 3);
      energyModel.save(store);
    }
  }
  return id;
}

export function predictMood(store: Store, now: number, tz: string) {
  const x = hashFeatures(moodFeatures(store, now, tz), DIMS);
  const mm = LinReg.load(store, 'mood', DIMS);
  const em = LinReg.load(store, 'energy', DIMS);
  const clamp = (v: number) => Math.round(Math.max(1, Math.min(5, v + 3)) * 10) / 10;
  return {
    mood: clamp(mm.predict(x)),
    energy: clamp(em.predict(x)),
    confident: mm.confident(),
    learnedFrom: mm.metrics.n,
    avgError: Math.round(mm.metrics.loss * 100) / 100,
  };
}

export function loggedToday(store: Store, now: number, tz: string) {
  return !!store.first("SELECT id FROM mood_log WHERE day = ? AND source = 'user'", logicalDay(now, tz));
}

/** Text for prompts: what she knows about today's state. */
export function describeMood(store: Store, now: number, tz: string) {
  const last = store.first<{ mood: number; energy: number; ts: number; note: string }>("SELECT mood, energy, ts, note FROM mood_log WHERE source = 'user' ORDER BY ts DESC LIMIT 1");
  const pred = predictMood(store, now, tz);
  const lines: string[] = [];
  if (last && now - last.ts < 20 * HOUR) lines.push(`They said mood ${last.mood}/5${last.energy ? `, energy ${last.energy}/5` : ''}${last.note ? ` ("${last.note}")` : ''} today.`);
  else if (pred.confident) lines.push(`Your model estimates today's mood ~${pred.mood}/5 and energy ~${pred.energy}/5 (from sleep, body signals and yesterday) — adapt tone and workload, but don't state it as fact.`);
  return lines.join(' ');
}
