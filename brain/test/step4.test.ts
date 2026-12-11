// Step 4 — mood/energy model, honest model report, retrain/reset, export, forget-everything, reply_sent learning.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SELF, env, reset, runInDurableObject } from 'cloudflare:test';
import { Store } from '../src/store';
import { logMood, moodFeatures, predictMood } from '../src/ml/mood';
import { evaluateImportance, exportAll, resetModel } from '../src/ml/report';

const TZ = 'Asia/Kolkata';
const AUTH = { Authorization: 'Bearer test-secret-token', 'Content-Type': 'application/json' };

async function withStore<T>(fn: (store: Store) => T | Promise<T>): Promise<T> {
  const stub = env.BRAIN.get(env.BRAIN.idFromName(`s4-${Math.random()}`));
  return runInDurableObject(stub, async (_i, state) => {
    const store = new Store(state.storage.sql);
    store.migrate();
    return fn(store);
  });
}

afterEach(async () => {
  vi.restoreAllMocks();
  await reset();
});

describe('mood model', () => {
  it('learns that short sleep means low mood', async () => {
    await withStore((store) => {
      const base = Date.UTC(2026, 10, 1, 4, 0);
      for (let d = 0; d < 30; d++) {
        const now = base + d * 86_400_000;
        const short = d % 2 === 0;
        store.run("INSERT INTO health (metric, ts, value, source) VALUES ('sleep_session', ?, ?, 'test')", now - 2 * 3_600_000, short ? 270 : 480);
        logMood(store, short ? 2 : 4, short ? 2 : 4, '', now, TZ);
      }
      const now = base + 31 * 86_400_000;
      store.run("INSERT INTO health (metric, ts, value, source) VALUES ('sleep_session', ?, 260, 'test')", now - 2 * 3_600_000);
      expect(moodFeatures(store, now, TZ).short_sleep).toBe(1);
      const p = predictMood(store, now, TZ);
      expect(p.learnedFrom).toBe(30);
      expect(p.mood).toBeLessThan(3);
    });
  });
});

describe('model care', () => {
  it('evaluates with pre-label predictions, resets and exports', async () => {
    await withStore((store) => {
      const now = Date.now();
      const ins = (pred: number, label: number) =>
        store.run(
          "INSERT INTO ml_examples (model, ts, created_at, features, pred, label, weight) VALUES ('importance', ?, ?, '{\"bias\":1}', ?, ?, 1)",
          now,
          now,
          pred,
          label,
        );
      ins(0.9, 1);
      ins(0.8, 0);
      ins(0.2, 0);
      ins(0.1, 1);
      const r = evaluateImportance(store, 0);
      expect(r).toEqual({ n: 4, accuracy: 50, precision: 50, recall: 50 });

      store.setKV('model:router', { x: 1 });
      expect(resetModel(store, 'router').ok).toBe(true);
      expect(store.getKV('model:router', null)).toBeNull();
      expect(resetModel(store, 'nope').ok).toBe(false);

      const dump = exportAll(store);
      expect(dump.tables.ml_examples.length).toBe(4);
      expect(Object.keys(dump.tables)).toContain('facts');
    });
  });

  it('routes: /mood, /models, /export, forget-everything needs exact confirm', async () => {
    const m = await SELF.fetch('http://example.com/mood', { method: 'POST', headers: AUTH, body: JSON.stringify({ mood: 4, energy: 3 }) });
    expect(((await m.json()) as { id: number }).id).toBeGreaterThan(0);

    const models = (await (await SELF.fetch('http://example.com/models', { headers: AUTH })).json()) as { mood: { learnedFrom: number } };
    expect(models.mood.learnedFrom).toBe(1);

    const exp = await SELF.fetch('http://example.com/export', { headers: AUTH });
    expect(exp.headers.get('Content-Disposition')).toContain('friday-export.json');
    expect(((await exp.json()) as { tables: { mood_log: unknown[] } }).tables.mood_log.length).toBe(1);

    expect((await SELF.fetch('http://example.com/forget-everything', { method: 'POST', headers: AUTH, body: '{}' })).status).toBe(400);
    const wiped = await SELF.fetch('http://example.com/forget-everything', {
      method: 'POST',
      headers: AUTH,
      body: JSON.stringify({ confirm: 'FORGET EVERYTHING' }),
    });
    expect(((await wiped.json()) as { forgotten: boolean }).forgotten).toBe(true);
    const after = (await (await SELF.fetch('http://example.com/export', { headers: AUTH })).json()) as { tables: { mood_log: unknown[] } };
    expect(after.tables.mood_log.length).toBe(0);
  });
});

describe('reply_sent', () => {
  it('replying to someone labels their recent notification as important', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: '{"items":[]}' } }] })),
    );
    const now = Date.now();
    await SELF.fetch('http://example.com/events', {
      method: 'POST',
      headers: AUTH,
      body: JSON.stringify({ events: [{ type: 'notification', ts: now - 60_000, data: { app: 'WhatsApp', title: 'Rahul', text: 'free tonight?' } }] }),
    });
    await SELF.fetch('http://example.com/events', {
      method: 'POST',
      headers: AUTH,
      body: JSON.stringify({ events: [{ type: 'reply_sent', ts: now, data: { name: 'Rahul', incoming: 'free tonight?', reply: 'haan bro' } }] }),
    });
    const stub = env.BRAIN.get(env.BRAIN.idFromName('friday'));
    await runInDurableObject(stub, async (_i, state) => {
      const row = state.storage.sql.exec("SELECT label, label_source FROM ml_examples WHERE person = 'rahul'").toArray()[0] as { label: number; label_source: string };
      expect(row.label).toBe(1);
      expect(row.label_source).toBe('called_back');
    });
  });
});
