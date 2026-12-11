// Health monitoring from a wrist band (via Android Health Connect on the phone).
// Two layers:
//   1. Absolute safety rules (low SpO2, very high/low heart rate at rest, fever) — deterministic, no LLM.
//   2. Personal baseline: flags values far outside YOUR normal (needs ~2 weeks of data).
// FRIDAY is not a doctor; alerts say what was seen and suggest care, never diagnose.

import type { HealthSample } from './types';
import type { Store } from './store';
import { DAY, HOUR } from './time';

export const KNOWN_METRICS = [
  'heart_rate',
  'resting_heart_rate',
  'hrv',
  'spo2',
  'steps',
  'sleep_session',
  'body_temperature',
  'stress',
  'weight',
  'calories',
  'respiratory_rate',
] as const;

export interface HealthAlert {
  metric: string;
  rule: string;
  priority: 'normal' | 'high' | 'urgent';
  title: string;
  body: string;
}

const DISCLAIMER = 'I am not a doctor — if you feel unwell, please check with one.';
const COOLDOWN_MS = 3 * HOUR;

export function ingestHealth(store: Store, samples: HealthSample[]) {
  let inserted = 0;
  for (const s of samples) {
    if (!s || typeof s.metric !== 'string' || !Number.isFinite(s.value) || !Number.isFinite(s.ts)) continue;
    store.run(
      'INSERT OR IGNORE INTO health (metric, ts, value, unit, source) VALUES (?, ?, ?, ?, ?)',
      s.metric,
      Math.round(s.ts),
      s.value,
      s.unit ?? '',
      s.source ?? '',
    );
    inserted++;
  }
  return inserted;
}

function stepsInWindow(store: Store, from: number, to: number) {
  const r = store.first<{ total: number | null }>(
    "SELECT SUM(value) AS total FROM health WHERE metric = 'steps' AND ts BETWEEN ? AND ?",
    from,
    to,
  );
  return Number(r?.total ?? 0);
}

function baseline(store: Store, metric: string, now: number) {
  const r = store.first<{ n: number; mean: number | null; sq: number | null }>(
    'SELECT COUNT(*) AS n, AVG(value) AS mean, AVG(value * value) AS sq FROM health WHERE metric = ? AND ts BETWEEN ? AND ?',
    metric,
    now - 14 * DAY,
    now - 2 * HOUR,
  );
  const n = Number(r?.n ?? 0);
  if (!r || n < 20 || r.mean == null || r.sq == null) return null;
  const variance = Math.max(0, Number(r.sq) - Number(r.mean) ** 2);
  return { n, mean: Number(r.mean), sd: Math.sqrt(variance) };
}

function cooledDown(store: Store, key: string, now: number) {
  const last = store.getKV<number>(`alert:${key}`, 0);
  if (now - last < COOLDOWN_MS) return false;
  store.setKV(`alert:${key}`, now);
  return true;
}

/** Check freshly ingested samples (only recent ones — old backfill should not page the user). */
export function checkHealth(store: Store, samples: HealthSample[], now: number, userName: string): HealthAlert[] {
  const alerts: HealthAlert[] = [];
  const recent = samples.filter((s) => now - s.ts < 2 * HOUR);

  const push = (a: HealthAlert) => {
    if (cooledDown(store, `${a.metric}:${a.rule}`, now)) alerts.push(a);
  };

  for (const s of recent) {
    const v = s.value;
    switch (s.metric) {
      case 'spo2':
        if (v < 90) {
          push({
            metric: 'spo2', rule: 'critical-low', priority: 'urgent',
            title: 'Blood oxygen very low',
            body: `${userName}, your band read SpO2 ${v}%. That is low. Sit upright, breathe slowly, re-measure. If you feel breathless, dizzy or have chest pain, get medical help now.`,
          });
        } else if (v < 93) {
          push({
            metric: 'spo2', rule: 'low', priority: 'high',
            title: 'Blood oxygen lower than normal',
            body: `${userName}, SpO2 read ${v}%. Could be a bad reading — re-measure while still. ${DISCLAIMER}`,
          });
        }
        break;
      case 'heart_rate': {
        const steps = stepsInWindow(store, s.ts - 10 * 60_000, s.ts + 60_000);
        const resting = steps < 150;
        if (resting && v >= 130) {
          push({
            metric: 'heart_rate', rule: 'high-at-rest', priority: 'high',
            title: 'High heart rate while resting',
            body: `${userName}, heart rate ${Math.round(v)} bpm but you were barely moving. Stress, caffeine or illness can do this. Take a few deep breaths and re-check. ${DISCLAIMER}`,
          });
        } else if (v <= 38) {
          push({
            metric: 'heart_rate', rule: 'very-low', priority: 'high',
            title: 'Very low heart rate',
            body: `${userName}, heart rate read ${Math.round(v)} bpm. If you feel faint or weak, get checked. ${DISCLAIMER}`,
          });
        }
        break;
      }
      case 'resting_heart_rate':
        if (v >= 100 || v <= 40) {
          push({
            metric: 'resting_heart_rate', rule: 'out-of-range', priority: 'high',
            title: 'Resting heart rate out of normal range',
            body: `${userName}, resting heart rate is ${Math.round(v)} bpm (typical adult range is roughly 50–100). ${DISCLAIMER}`,
          });
        }
        break;
      case 'body_temperature':
        if (v >= 38) {
          push({
            metric: 'body_temperature', rule: 'fever', priority: 'high',
            title: 'Possible fever',
            body: `${userName}, temperature reading ${v.toFixed(1)}°C. Drink water and rest. ${DISCLAIMER}`,
          });
        }
        break;
    }

    // Personal-baseline drift for slow-changing metrics.
    if (['resting_heart_rate', 'hrv', 'respiratory_rate'].includes(s.metric)) {
      const b = baseline(store, s.metric, now);
      if (b && b.sd > 0) {
        const z = (v - b.mean) / b.sd;
        if (Math.abs(z) >= 3) {
          push({
            metric: s.metric, rule: 'baseline-drift', priority: 'normal',
            title: `${s.metric.replace(/_/g, ' ')} unusual for you`,
            body: `${userName}, your ${s.metric.replace(/_/g, ' ')} is ${Math.round(v)} vs your usual ~${Math.round(b.mean)}. Often means poor sleep, stress or getting sick. Go easy today?`,
          });
        }
      }
    }
  }
  return alerts;
}

export function healthSummary(store: Store, now: number, days: number) {
  const since = now - days * DAY;
  const rows = store.all<{ metric: string; n: number; avg: number; min: number; max: number; total: number }>(
    `SELECT metric, COUNT(*) AS n, AVG(value) AS avg, MIN(value) AS min, MAX(value) AS max, SUM(value) AS total
     FROM health WHERE ts >= ? GROUP BY metric`,
    since,
  );
  if (!rows.length) {
    return { days, connected: false, note: 'No wearable data yet. The phone app must sync Health Connect to /health.' };
  }
  const latest = (metric: string) =>
    store.first<{ value: number; ts: number }>('SELECT value, ts FROM health WHERE metric = ? ORDER BY ts DESC LIMIT 1', metric);
  const metrics: Record<string, unknown> = {};
  for (const r of rows) {
    const l = latest(r.metric);
    const round = (x: number) => Math.round(Number(x) * 10) / 10;
    metrics[r.metric] =
      r.metric === 'steps' || r.metric === 'calories'
        ? { total: round(r.total), perDay: round(Number(r.total) / days), latestAt: l?.ts }
        : r.metric === 'sleep_session'
          ? { nights: r.n, avgHours: round(Number(r.avg) / 60), minHours: round(Number(r.min) / 60), maxHours: round(Number(r.max) / 60) }
          : { avg: round(r.avg), min: round(r.min), max: round(r.max), latest: l?.value, latestAt: l?.ts, samples: r.n };
  }
  return { days, connected: true, metrics };
}

export function healthSeries(store: Store, metric: string, now: number, hours: number) {
  const rows = store.all<{ ts: number; value: number }>(
    'SELECT ts, value FROM health WHERE metric = ? AND ts >= ? ORDER BY ts',
    metric,
    now - hours * HOUR,
  );
  // Downsample to <= 60 points so it fits in a prompt.
  const step = Math.max(1, Math.ceil(rows.length / 60));
  return rows.filter((_, i) => i % step === 0).map((r) => ({ t: new Date(r.ts).toISOString(), v: Math.round(r.value * 10) / 10 }));
}
