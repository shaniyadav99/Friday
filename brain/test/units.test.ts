import { afterEach, describe, expect, it, vi } from 'vitest';
import { env, reset, runInDurableObject } from 'cloudflare:test';
import { authorized } from '../src/index';
import { parseJsonLoose } from '../src/llm';
import { routeTurn } from '../src/agents';
import { checkHealth, healthSeries, healthSummary, ingestHealth } from '../src/health';
import { computeRoutine, isLikelyAsleep, recordActivity, reflectionTime, wakeTime } from '../src/routine';
import { Store } from '../src/store';
import { DAY, HOUR, localMinutes, localParts, logicalDay, median, minutesToHHMM, nextLocalTime, tzOffsetMs } from '../src/time';
import { TOOLS } from '../src/tools';
import type { Env } from '../src/types';

const TZ = 'Asia/Kolkata';

function testEnv(overrides: Partial<Env> = {}): Env {
  return {
    ...(env as unknown as Env),
    FRIDAY_TOKEN: 'secret-123',
    GROQ_API_KEY: 'groq-key',
    GEMINI_API_KEY: 'gemini-key',
    USER_NAME: 'Shani',
    TIMEZONE: TZ,
    ...overrides,
  };
}

async function withStore<T>(fn: (store: Store) => T | Promise<T>): Promise<T> {
  const id = env.BRAIN.idFromName(`unit-${Math.random()}`);
  const stub = env.BRAIN.get(id);
  return runInDurableObject(stub, async (_instance, state) => {
    const store = new Store(state.storage.sql);
    store.migrate();
    return fn(store);
  });
}

afterEach(async () => {
  vi.restoreAllMocks();
  await reset();
});

describe('time.ts', () => {
  it('computes Asia/Kolkata offset (+05:30) and localParts accurately', () => {
    // 2026-12-11T18:13:00Z == 2026-12-11 23:43 IST (Friday, dow=5)
    const ts = Date.UTC(2026, 11, 11, 18, 13, 30);
    expect(tzOffsetMs(ts, TZ)).toBe(5.5 * HOUR);
    const p = localParts(ts, TZ);
    expect(p).toEqual({ date: '2026-12-11', hour: 23, minute: 43, dow: 5 });
    expect(localMinutes(ts, TZ)).toBe(23 * 60 + 43);
  });

  it('uses 04:00 local cutoff for logicalDay', () => {
    // 03:59 IST on Dec 12 == 22:29 UTC on Dec 11 -> logicalDay Dec 11
    const beforeCutoff = Date.UTC(2026, 11, 11, 22, 29, 0);
    // 04:00 IST on Dec 12 == 22:30 UTC on Dec 11 -> logicalDay Dec 12
    const atCutoff = Date.UTC(2026, 11, 11, 22, 30, 0);
    expect(logicalDay(beforeCutoff, TZ)).toBe('2026-12-11');
    expect(logicalDay(atCutoff, TZ)).toBe('2026-12-12');
  });

  it('nextLocalTime finds next UTC instant in Asia/Kolkata', () => {
    // Now: 2026-12-11 23:43 IST
    const now = Date.UTC(2026, 11, 11, 18, 13, 0);
    // 23:55 IST today -> 2026-12-11T18:25:00Z
    expect(nextLocalTime('23:55', TZ, now)).toBe(Date.UTC(2026, 11, 11, 18, 25, 0));
    // 07:30 IST -> tomorrow 2026-12-12T02:00:00Z
    expect(nextLocalTime('07:30', TZ, now)).toBe(Date.UTC(2026, 11, 12, 2, 0, 0));
  });

  it('minutesToHHMM wraps around 24h and median computes middle values', () => {
    expect(minutesToHHMM(1470)).toBe('00:30');
    expect(minutesToHHMM(-15)).toBe('23:45');
    expect(median([])).toBeNull();
    expect(median([30, 10, 20])).toBe(20);
    expect(median([10, 40, 20, 30])).toBe(25);
  });
});

describe('authorized()', () => {
  it('validates Bearer tokens with constant-time check', () => {
    const e = testEnv({ FRIDAY_TOKEN: 'my-secret-token' });
    expect(authorized(new Request('http://x/', { headers: { Authorization: 'Bearer my-secret-token' } }), e)).toBe(true);
    expect(authorized(new Request('http://x/', { headers: { Authorization: 'bearer my-secret-token' } }), e)).toBe(true);
    expect(authorized(new Request('http://x/', { headers: { Authorization: 'Bearer wrong-token-xx' } }), e)).toBe(false);
    expect(authorized(new Request('http://x/', { headers: { Authorization: 'Bearer short' } }), e)).toBe(false);
    expect(authorized(new Request('http://x/'), e)).toBe(false);
    expect(authorized(new Request('http://x/', { headers: { Authorization: 'Bearer any' } }), testEnv({ FRIDAY_TOKEN: '' }))).toBe(false);
  });
});

describe('parseJsonLoose()', () => {
  it('extracts JSON from plain text or markdown fences', () => {
    expect(parseJsonLoose<{ a: number }>('{"a":1}')).toEqual({ a: 1 });
    expect(parseJsonLoose<{ ok: boolean }>('Sure!\n```json\n{"ok": true}\n```\nDone.')).toEqual({ ok: true });
    expect(parseJsonLoose('not json at all')).toBeNull();
    expect(parseJsonLoose('{broken: json}')).toBeNull();
    expect(parseJsonLoose(null)).toBeNull();
  });
});

describe('routine.ts', () => {
  it('learns weekday and weekend wake/sleep from synthetic events and wearable sleep', async () => {
    await withStore((store) => {
      // Simulate 7 days ending 2026-12-12 12:00 IST (06:30 UTC).
      const now = Date.UTC(2026, 11, 12, 6, 30, 0);
      // Helper: UTC ms for local YYYY-MM-DD HH:MM in IST (+05:30)
      const ist = (day: number, hh: number, mm: number) => Date.UTC(2026, 11, day, hh, mm, 0) - 5.5 * HOUR;

      // Dec 7 (Mon)..Dec 10 (Thu): wake ~07:30, sleep ~23:30 (6 events/day so n >= 5)
      for (const d of [7, 8, 9, 10]) {
        recordActivity(store, ist(d, 7, 30), TZ, 'phone');
        recordActivity(store, ist(d, 10, 0), TZ, 'phone');
        recordActivity(store, ist(d, 14, 0), TZ, 'chat');
        recordActivity(store, ist(d, 19, 0), TZ, 'phone');
        recordActivity(store, ist(d, 21, 0), TZ, 'chat');
        recordActivity(store, ist(d, 23, 30), TZ, 'phone');
      }
      // Dec 5 (Sat) & Dec 6 (Sun): wake ~09:30, Fri/Sat nights sleep ~01:00 next logical morning
      for (const d of [5, 6]) {
        recordActivity(store, ist(d, 9, 30), TZ, 'phone');
        recordActivity(store, ist(d, 13, 0), TZ, 'phone');
        recordActivity(store, ist(d, 16, 0), TZ, 'phone');
        recordActivity(store, ist(d, 21, 0), TZ, 'phone');
        recordActivity(store, ist(d + 1, 1, 0), TZ, 'phone');
      }

      const r = computeRoutine(store, TZ, now);
      expect(r.daysObserved).toBe(6);
      expect(r.confidence).toBe('medium');
      expect(r.sleepSource).toBe('phone');
      expect(r.weekday).toEqual({ wake: '07:30', sleep: '23:30' });
      expect(r.weekend).toEqual({ wake: '09:30', sleep: '01:00' });
      expect(reflectionTime(r)).toBe('00:30');

      // 03:00 IST on weekday -> asleep; 14:00 IST -> awake; 08:00 IST on Sunday -> still asleep (weekend wake 09:30)
      expect(isLikelyAsleep(r, ist(10, 3, 0), TZ)).toBe(true);
      expect(isLikelyAsleep(r, ist(10, 14, 0), TZ)).toBe(false);
      // Dec 13 is Sunday (dow=0)
      expect(isLikelyAsleep(r, ist(13, 8, 0), TZ)).toBe(true);
      expect(wakeTime(r, ist(13, 3, 0), TZ)).toBe('09:30');
      expect(wakeTime(r, ist(10, 3, 0), TZ)).toBe('07:30');

      // Wearable sleep sessions (>= 3) override wake/sleep
      ingestHealth(store, [
        { metric: 'sleep_session', ts: ist(8, 7, 0), value: 420, source: 'band' },
        { metric: 'sleep_session', ts: ist(9, 7, 0), value: 420, source: 'band' },
        { metric: 'sleep_session', ts: ist(10, 7, 0), value: 420, source: 'band' },
      ]);
      const rWearable = computeRoutine(store, TZ, now);
      expect(rWearable.sleepSource).toBe('wearable');
      expect(rWearable.weekday.wake).toBe('07:00');
      expect(rWearable.weekday.sleep).toBe('00:00');
      expect(rWearable.avgSleepHours).toBe(7);
    });
  });
});

describe('health.ts', () => {
  it('triggers safety alerts, respects activity for HR, enforces cooldown, and detects baseline drift', async () => {
    await withStore((store) => {
      const now = Date.UTC(2026, 11, 11, 12, 0, 0);

      // Low SpO2 (urgent) + fever (high) + old backfill (ignored)
      const samples = [
        { metric: 'spo2', ts: now - 60_000, value: 88, source: 'band' },
        { metric: 'body_temperature', ts: now - 60_000, value: 38.6, source: 'band' },
        { metric: 'spo2', ts: now - 5 * HOUR, value: 85, source: 'band' },
      ];
      expect(ingestHealth(store, samples)).toBe(3);
      const alerts1 = checkHealth(store, samples, now, 'Shani');
      expect(alerts1.map((a) => [a.metric, a.rule, a.priority])).toEqual([
        ['spo2', 'critical-low', 'urgent'],
        ['body_temperature', 'fever', 'high'],
      ]);

      // Cooldown prevents repeat within 3h
      const alerts2 = checkHealth(store, [{ metric: 'spo2', ts: now - 30_000, value: 87 }], now, 'Shani');
      expect(alerts2).toEqual([]);

      // High HR with >= 150 steps nearby is NOT resting high-HR; without steps it IS
      ingestHealth(store, [{ metric: 'steps', ts: now - 5 * 60_000, value: 300, source: 'band' }]);
      expect(checkHealth(store, [{ metric: 'heart_rate', ts: now - 60_000, value: 145 }], now, 'Shani')).toEqual([]);

      const quietNow = now + 4 * HOUR;
      const restingAlerts = checkHealth(store, [{ metric: 'heart_rate', ts: quietNow - 60_000, value: 135 }], quietNow, 'Shani');
      expect(restingAlerts[0]?.rule).toBe('high-at-rest');

      // Personal baseline drift for HRV (20 samples alternating 58/62 -> mean=60, sd=2; reading 48 -> z=-6)
      const hist = Array.from({ length: 20 }, (_, i) => ({
        metric: 'hrv',
        ts: quietNow - (i + 3) * HOUR,
        value: i % 2 === 0 ? 58 : 62,
        source: 'band',
      }));
      ingestHealth(store, hist);
      const drift = checkHealth(store, [{ metric: 'hrv', ts: quietNow - 60_000, value: 48 }], quietNow, 'Shani');
      expect(drift.some((a) => a.rule === 'baseline-drift')).toBe(true);

      const summary = healthSummary(store, quietNow, 7) as { connected: boolean; metrics: Record<string, unknown> };
      expect(summary.connected).toBe(true);
      expect(summary.metrics.spo2).toBeDefined();
      expect(healthSeries(store, 'hrv', quietNow, 24).length).toBeGreaterThan(0);
    });
  });
});

describe('tools.ts SM-2 review_topic', () => {
  it('computes SM-2 intervals and validates quality', async () => {
    await withStore(async (store) => {
      const now = Date.UTC(2026, 11, 11, 10, 0, 0);
      const ctx = { store, env: testEnv(), now, tz: TZ, schedule: () => 1 };
      const added = (await TOOLS.add_topic.run({ name: 'Binary Search', subject: 'DSA', level: 2 }, ctx)) as { id: number };

      // Invalid quality rejected
      const bad = (await TOOLS.review_topic.run({ id: added.id, quality: 'abc' }, ctx)) as { ok: boolean };
      expect(bad.ok).toBe(false);

      // Review 1 (q=4): 1 day
      const r1 = (await TOOLS.review_topic.run({ id: added.id, quality: 4 }, ctx)) as { ok: boolean; interval_days: number };
      expect(r1).toMatchObject({ ok: true, interval_days: 1 });

      // Review 2 (q=4): 3 days
      const r2 = (await TOOLS.review_topic.run({ id: added.id, quality: 4 }, ctx)) as { ok: boolean; interval_days: number };
      expect(r2).toMatchObject({ ok: true, interval_days: 3 });

      // Review 3 (q=5): round(3 * ease) -> ~8 days
      const r3 = (await TOOLS.review_topic.run({ id: added.id, quality: 5 }, ctx)) as { ok: boolean; interval_days: number };
      expect(r3.ok).toBe(true);
      expect(r3.interval_days).toBeGreaterThanOrEqual(7);

      // Lapse (q=1): resets interval to 1 day
      const r4 = (await TOOLS.review_topic.run({ id: added.id, quality: 1, notes: 'Forgot invariant' }, ctx)) as {
        ok: boolean;
        interval_days: number;
      };
      expect(r4).toMatchObject({ ok: true, interval_days: 1 });
    });
  });
});

describe('agents.ts routeTurn()', () => {
  it('routes keyword messages accurately and does not misroute Hinglish/English false positives', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      return new Response(JSON.stringify({ choices: [{ message: { content: 'companion' } }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const e = testEnv();
    expect(await routeTurn(e, 'Check my SpO2 and heart rate')).toBe('health');
    expect(await routeTurn(e, 'Quiz me on binary search for DSA')).toBe('teacher');
    expect(await routeTurn(e, 'Research the latest React compiler benchmarks')).toBe('researcher');
    expect(await routeTurn(e, 'Help me plan my daily routine and goals')).toBe('coach');
    expect(await routeTurn(e, 'I keep procrastinating on my system design prep every evening')).toBe('coach');
    expect(await routeTurn(e, 'Investigate Android Health Connect permissions for sleep sync')).toBe('researcher');
    expect(await routeTurn(e, 'Remind me in 15 minutes to stretch my back')).toBe('companion');
    expect(fetchSpy).not.toHaveBeenCalled();

    // Common phrases that used to false-positive on health ("band", "watch", "steps") now go to LLM router
    expect(await routeTurn(e, 'Light band karo yaar')).toBe('companion');
    expect(await routeTurn(e, 'Let us watch a movie tonight')).toBe('companion');
    expect(await routeTurn(e, 'What are the next steps for deployment?')).toBe('companion');
    expect(fetchSpy).toHaveBeenCalledTimes(3);
  });
});
