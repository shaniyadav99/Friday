// Phase G — FRIDAY's own ML models (no LLM): features, online models, timing bandit, people, router, wiring.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SELF, env, reset, runInDurableObject } from 'cloudflare:test';
import { Store } from '../src/store';
import { fnv1a, hashFeatures, tokens } from '../src/ml/features';
import { LogReg, Softmax } from '../src/ml/linear';
import { betterTime, recordEngagement, recordReachout, slotOf, slotScore, expireReachouts } from '../src/ml/timing';
import { observePerson, personSignal } from '../src/ml/people';
import { routerLearn, routerPredict } from '../src/ml/learn';
import { localParts } from '../src/time';

const TZ = 'Asia/Kolkata';
const AUTH = { Authorization: 'Bearer test-secret-token', 'Content-Type': 'application/json' };

async function withStore<T>(fn: (store: Store) => T | Promise<T>): Promise<T> {
  const stub = env.BRAIN.get(env.BRAIN.idFromName(`ml-${Math.random()}`));
  return runInDurableObject(stub, async (_i, state) => {
    const store = new Store(state.storage.sql);
    store.migrate();
    return fn(store);
  });
}

function llmReply(content: string) {
  return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

afterEach(async () => {
  vi.restoreAllMocks();
  await reset();
});

describe('features', () => {
  it('hashes deterministically and tokenizes without numbers/stopwords', () => {
    expect(fnv1a('person=mom')).toBe(fnv1a('person=mom'));
    const a = hashFeatures({ bias: 1, 'person=mom': 1 }, 4096);
    const b = hashFeatures({ bias: 1, 'person=mom': 1 }, 4096);
    expect(a).toEqual(b);
    expect(a.idx.every((i) => i >= 0 && i < 4096)).toBe(true);
    expect(tokens('Your OTP is 123456 for the payment')).toEqual(['your', 'otp', 'payment']);
  });
});

describe('online models', () => {
  it('LogReg learns a separable pattern and tracks progressive accuracy', async () => {
    await withStore((store) => {
      const m = LogReg.load(store, 'test-imp', 1024);
      const mom = hashFeatures({ bias: 1, 'person=mom': 1, urgent: 1 }, 1024);
      const promo = hashFeatures({ bias: 1, 'app=shop': 1, money: 1 }, 1024);
      for (let i = 0; i < 60; i++) {
        m.update(mom, 1, 1);
        m.update(promo, 0, 1);
      }
      expect(m.predict(mom)).toBeGreaterThan(0.85);
      expect(m.predict(promo)).toBeLessThan(0.15);
      expect(m.metrics.n).toBe(120);
      expect(m.confident()).toBe(true);

      m.save(store);
      const again = LogReg.load(store, 'test-imp', 1024);
      expect(again.predict(mom)).toBeCloseTo(m.predict(mom), 5);
    });
  });

  it('weak labels (< 0.3) train but do not count toward confidence', async () => {
    await withStore((store) => {
      const m = LogReg.load(store, 'weak', 256);
      const x = hashFeatures({ bias: 1 }, 256);
      for (let i = 0; i < 100; i++) m.update(x, 0, 0.15);
      expect(m.metrics.n).toBe(0);
      expect(m.predict(x)).toBeLessThan(0.5);
    });
  });

  it('Softmax separates intents', async () => {
    await withStore((store) => {
      const m = Softmax.load(store, 'test-router', ['coach', 'teacher'] as const, 512);
      const a = hashFeatures({ 'w=goal': 1, 'w=habit': 1 }, 512);
      const b = hashFeatures({ 'w=explain': 1, 'w=quiz': 1 }, 512);
      for (let i = 0; i < 50; i++) {
        m.update(a, 'coach');
        m.update(b, 'teacher');
      }
      expect(m.predict(a).label).toBe('coach');
      expect(m.predict(b).label).toBe('teacher');
      expect(m.predict(b).p).toBeGreaterThan(0.8);
    });
  });

  it('own router becomes confident after enough labels', async () => {
    await withStore((store) => {
      for (let i = 0; i < 60; i++) {
        routerLearn(store, `help me stick to my gym habit ${i % 3}`, 'coach', 0.7);
        routerLearn(store, `explain closures with a quiz ${i % 3}`, 'teacher', 0.7);
      }
      const r = routerPredict(store, 'help me stick to my reading habit');
      expect(r.label).toBe('coach');
      expect(r.confident).toBe(true);
    });
  });
});

describe('timing bandit', () => {
  it('learns which hours get a reaction and postpones from bad hours', async () => {
    await withStore((store) => {
      const now = Date.UTC(2026, 11, 14, 4, 30); // Mon 10:00 IST
      const nextHour = now + 3_600_000;
      // Bad hour: 6 reachouts ignored.
      for (let i = 0; i < 6; i++) recordReachout(store, i, now - i * 7 * 86_400_000, TZ); // same weekday + hour, past weeks
      expireReachouts(store, now + 10 * 3_600_000);
      // Good hour: 6 reachouts engaged.
      for (let i = 0; i < 6; i++) {
        const t = nextHour - i * 7 * 86_400_000;
        recordReachout(store, 100 + i, t, TZ);
        recordEngagement(store, t + 60_000);
      }
      const here = slotScore(store, slotOf(now, TZ));
      const later = slotScore(store, slotOf(nextHour, TZ));
      expect(here.mean).toBeLessThan(0.3);
      expect(later.mean).toBeGreaterThan(0.5);
      const t = betterTime(store, now, TZ);
      expect(t).not.toBeNull();
      expect(localParts(t!, TZ).hour).toBe(11);
    });
  });
});

describe('people model', () => {
  it('calling someone back raises their tier', async () => {
    await withStore((store) => {
      const now = Date.now();
      for (let i = 0; i < 4; i++) {
        observePerson(store, { type: 'notification', ts: now, data: { title: 'Mom', text: 'hi' } }, now);
        observePerson(store, { type: 'call', ts: now, data: { name: 'Mom', direction: 'outgoing' } }, now);
      }
      observePerson(store, { type: 'notification', ts: now, data: { title: 'Shop', text: 'sale' } }, now);
      expect(personSignal(store, 'mom').tier).toBe('close');
      expect(personSignal(store, 'shop').tier).toBe('rare');
      expect(personSignal(store, 'nobody').tier).toBe('unknown');
    });
  });
});

describe('wiring', () => {
  it('events become examples; LLM triage and 👍 feedback label them; /mind shows model stats', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith('https://ntfy.sh/')) return new Response('ok');
      return llmReply(JSON.stringify({ items: [{ i: 0, importance: 3, action: 'observe', summary: 'Rahul asked about the resume' }] }));
    });
    const now = Date.now();
    await SELF.fetch('http://example.com/events', {
      method: 'POST',
      headers: AUTH,
      body: JSON.stringify({ events: [{ type: 'notification', ts: now, data: { app: 'com.whatsapp', title: 'Rahul', text: 'did you send the resume?' } }] }),
    });

    let mind = (await (await SELF.fetch('http://example.com/mind', { headers: AUTH })).json()) as {
      noticed: { id: number }[];
      learned: { models: { importance: { examples: number; labelled: number; mode: string } } };
    };
    expect(mind.learned.models.importance.examples).toBe(1);
    expect(mind.learned.models.importance.labelled).toBe(1); // distilled from the LLM
    expect(mind.learned.models.importance.mode).toBe('learning');

    await SELF.fetch('http://example.com/feedback', {
      method: 'POST',
      headers: AUTH,
      body: JSON.stringify({ target_type: 'observation', target_id: mind.noticed[0].id, rating: 1 }),
    });
    const stub = env.BRAIN.get(env.BRAIN.idFromName('friday'));
    await runInDurableObject(stub, async (_i, state) => {
      const row = state.storage.sql.exec('SELECT label, weight, label_source FROM ml_examples').toArray()[0] as {
        label: number;
        weight: number;
        label_source: string;
      };
      expect(row.label).toBe(1);
      expect(row.weight).toBe(1);
      expect(row.label_source).toBe('feedback');
    });
    mind = (await (await SELF.fetch('http://example.com/mind', { headers: AUTH })).json()) as typeof mind;
    expect(mind.learned.models.importance.labelled).toBe(1);
  });
});
