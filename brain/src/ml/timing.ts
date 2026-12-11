// Timing model — learns WHEN reaching out actually works.
// A Beta-Bernoulli bandit per (weekday/weekend, hour): success = the user engaged within 45 min
// of a proactive message (opened Mind, chatted, gave feedback); failure = no engagement in 2 h.
// Old evidence decays slowly so the model follows routine changes.

import type { Store } from '../store';
import { localParts } from '../time';

interface Bandit {
  a: number[]; // successes + 1
  b: number[]; // failures + 1
}

const SLOTS = 2 * 24; // [weekday|weekend] × hour
const DECAY = 0.98;
const ENGAGE_WINDOW = 45 * 60_000;
const FAIL_AFTER = 2 * 3_600_000;

export function slotOf(ts: number, tz: string) {
  const p = localParts(ts, tz);
  return (p.dow === 0 || p.dow === 6 ? 24 : 0) + p.hour;
}

function load(store: Store): Bandit {
  const b = store.getKV<Bandit | null>('model:timing', null);
  if (b && b.a?.length === SLOTS && b.b?.length === SLOTS) return b;
  return { a: new Array(SLOTS).fill(1), b: new Array(SLOTS).fill(1) };
}

function update(store: Store, slot: number, success: boolean) {
  const m = load(store);
  for (let i = 0; i < SLOTS; i++) {
    m.a[i] = 1 + (m.a[i] - 1) * DECAY;
    m.b[i] = 1 + (m.b[i] - 1) * DECAY;
  }
  if (success) m.a[slot] += 1;
  else m.b[slot] += 1;
  store.setKV('model:timing', m);
}

/** Call when FRIDAY sends a non-urgent proactive message. */
export function recordReachout(store: Store, outboxId: number, ts: number, tz: string) {
  store.run('INSERT INTO reachouts (outbox_id, ts, slot) VALUES (?, ?, ?)', outboxId, ts, slotOf(ts, tz));
}

/** Call on any sign the user is engaging with FRIDAY (chat, Mind opened, feedback, FRIDAY app opened). */
export function recordEngagement(store: Store, now: number) {
  const pending = store.all<{ id: number; slot: number }>(
    'SELECT id, slot FROM reachouts WHERE outcome IS NULL AND ts >= ?',
    now - ENGAGE_WINDOW,
  );
  for (const r of pending) {
    store.run('UPDATE reachouts SET outcome = 1 WHERE id = ?', r.id);
    update(store, r.slot, true);
  }
  expireReachouts(store, now);
}

/** Reachouts nobody reacted to within 2 h count as failures. */
export function expireReachouts(store: Store, now: number) {
  const stale = store.all<{ id: number; slot: number }>('SELECT id, slot FROM reachouts WHERE outcome IS NULL AND ts < ?', now - FAIL_AFTER);
  for (const r of stale) {
    store.run('UPDATE reachouts SET outcome = 0 WHERE id = ?', r.id);
    update(store, r.slot, false);
  }
}

export function slotScore(store: Store, slot: number) {
  const m = load(store);
  const a = m.a[slot];
  const b = m.b[slot];
  return { mean: a / (a + b), trials: a + b - 2 };
}

/**
 * Should a non-urgent message wait for a better moment?
 * Returns a later timestamp (start of a clearly better hour within `horizonH`), or null to send now.
 */
export function betterTime(store: Store, now: number, tz: string, horizonH = 4): number | null {
  const here = slotScore(store, slotOf(now, tz));
  if (here.trials < 4 || here.mean >= 0.3) return null;
  for (let h = 1; h <= horizonH; h++) {
    const t = now + h * 3_600_000;
    const s = slotScore(store, slotOf(t, tz));
    if (s.trials >= 3 && s.mean >= here.mean + 0.2) {
      const p = localParts(t, tz);
      return t - p.minute * 60_000 + 5 * 60_000; // ~HH:05 of that hour
    }
  }
  return null;
}

/** Best hours to reach the user, learned (for /mind and prompts). */
export function bestHours(store: Store, tz: string, now: number, k = 4) {
  const weekend = slotOf(now, tz) >= 24;
  const base = weekend ? 24 : 0;
  const m = load(store);
  return Array.from({ length: 24 }, (_, h) => ({ hour: h, mean: m.a[base + h] / (m.a[base + h] + m.b[base + h]), trials: m.a[base + h] + m.b[base + h] - 2 }))
    .filter((s) => s.trials >= 2)
    .sort((x, y) => y.mean - x.mean)
    .slice(0, k);
}
