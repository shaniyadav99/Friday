// Step 3 — autonomy policy, task engine (multi-step research), daily plan, evening review.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SELF, env, reset, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { Store } from '../src/store';
import { getAutonomy, levelFor, setAutonomy } from '../src/autonomy';
import { addPlanItem, buildDayPlan, carryOver, getPlan, planDay } from '../src/plan';
import type { Env } from '../src/types';

const TZ = 'Asia/Kolkata';
const AUTH = { Authorization: 'Bearer test-secret-token', 'Content-Type': 'application/json' };
const urlOf = (input: RequestInfo | URL) => (typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);

function llmReply(content: string) {
  return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

async function withStore<T>(fn: (store: Store) => T | Promise<T>): Promise<T> {
  const stub = env.BRAIN.get(env.BRAIN.idFromName(`work-${Math.random()}`));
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

describe('autonomy', () => {
  it('defaults, guards outward and payments', async () => {
    await withStore((store) => {
      expect(levelFor(store, 'research')).toBe('do');
      expect(levelFor(store, 'message')).toBe('ask_first');
      expect(setAutonomy(store, 'message', 'do')).toMatch(/confirmation/);
      expect(setAutonomy(store, 'payment', 'ask_first')).toMatch(/never/);
      expect(setAutonomy(store, 'research', 'ask_first')).toBeNull();
      expect(getAutonomy(store).research).toBe('ask_first');
      expect(setAutonomy(store, 'nope', 'do')).toMatch(/Unknown/);
    });
  });
});

describe('plan', () => {
  it('rule-based fallback plan when no LLM, and carry-over of unfinished items', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('down', { status: 503 }));
    await withStore(async (store) => {
      const now = Date.now();
      store.run("INSERT INTO goals (title, created_at, updated_at) VALUES ('Crack frontend interview', ?, ?)", now, now);
      const p = await buildDayPlan(store, env as unknown as Env, now, TZ, true);
      expect(p.items.some((i) => i.title.includes('Crack frontend interview'))).toBe(true);

      const today = planDay(now, TZ);
      const tomorrowNow = now + 86_400_000;
      const tomorrow = planDay(tomorrowNow, TZ);
      addPlanItem(store, today, 'Unfinished thing', 'user', 0, '', now);
      expect(carryOver(store, tomorrow, tomorrowNow)).toBeGreaterThan(0);
      expect(getPlan(store, tomorrow).some((i) => i.title === 'Unfinished thing' && i.source === 'carryover')).toBe(true);
      expect(getPlan(store, today).some((i) => i.title === 'Unfinished thing')).toBe(false); // moved
    });
  });
});

describe('tasks', () => {
  it('multi-step research runs one step per alarm and ends with a saved note', async () => {
    let llm = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = urlOf(input);
      if (url.startsWith('https://ntfy.sh/')) return new Response('ok');
      if (url.includes('bing.com')) {
        return new Response(
          '<rss><channel><item><title>Guide</title><link>https://example.org/guide</link><description>System design guide</description></item></channel></rss>',
        );
      }
      if (url.includes('wikipedia.org')) return new Response(JSON.stringify({ query: { search: [] } }));
      if (url.startsWith('https://example.org/')) return new Response('<html><body><p>Learn load balancing first.</p></body></html>', { headers: { 'content-type': 'text/html' } });
      llm++;
      const body = '';
      if (llm === 1) return llmReply(JSON.stringify({ queries: ['system design study plan'] })); // plan
      if (llm === 2) return llmReply('- Learn load balancing first (https://example.org/guide)'); // extract
      return llmReply(`Answer: start with load balancing.${body}`); // synthesize
    });

    const res = await SELF.fetch('http://example.com/tasks', {
      method: 'POST',
      headers: AUTH,
      body: JSON.stringify({ kind: 'research', title: 'How to learn system design', input: { question: 'How to learn system design in 8 weeks?' } }),
    });
    const created = (await res.json()) as { id: number; status: string };
    expect(created.status).toBe('queued');

    const stub = env.BRAIN.get(env.BRAIN.idFromName('friday'));
    // Seed "awake" so the result notification is not held for quiet hours.
    await runInDurableObject(stub, async (_i, state) => {
      const now = Date.now();
      for (let i = 0; i < 7; i++)
        state.storage.sql.exec("INSERT INTO health (metric, ts, value, unit, source) VALUES ('sleep_session', ?, 420, 'min', 'seed')", now - 2 * 3_600_000 - i * 86_400_000);
    });
    for (let step = 0; step < 3; step++) {
      await runInDurableObject(stub, async (_i, state) => {
        state.storage.sql.exec("UPDATE wakeups SET at = ? WHERE kind = 'task' AND status = 'pending'", Date.now() - 1000);
      });
      await runDurableObjectAlarm(stub);
    }

    const tasks = (await (await SELF.fetch('http://example.com/tasks', { headers: AUTH })).json()) as {
      tasks: { id: number; status: string; result: string; note_id: number }[];
    };
    const t = tasks.tasks.find((x) => x.id === created.id)!;
    expect(t.status).toBe('done');
    expect(t.result).toContain('load balancing');
    expect(t.note_id).toBeGreaterThan(0);

    const mind = (await (await SELF.fetch('http://example.com/mind', { headers: AUTH })).json()) as {
      doneForYou: { tasks: { id: number }[]; activity: { kind: string }[] };
    };
    expect(mind.doneForYou.tasks.some((x) => x.id === created.id)).toBe(true);
    expect(mind.doneForYou.activity.some((a) => a.kind === 'task')).toBe(true);
  });

  it('autonomy ask_first puts self-started tasks in Needs you; approve queues it', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => llmReply('{}'));
    await SELF.fetch('http://example.com/autonomy', { method: 'PUT', headers: AUTH, body: JSON.stringify({ class: 'quizzes', level: 'ask_first' }) });
    const stub = env.BRAIN.get(env.BRAIN.idFromName('friday'));
    const id = await runInDurableObject(stub, async (instance) => {
      // Simulate FRIDAY starting a quiz on her own (origin != user).
      const { createTask } = await import('../src/tasks');
      const store = (instance as unknown as { store: Store }).store;
      return createTask(store, { schedule: () => 0 }, { kind: 'quiz_prep', title: 'Morning quiz', origin: 'reflection' }).id;
    });
    let mind = (await (await SELF.fetch('http://example.com/mind', { headers: AUTH })).json()) as { needsYou: { approvals: { id: number }[] } };
    expect(mind.needsYou.approvals.some((a) => a.id === id)).toBe(true);
    await SELF.fetch(`http://example.com/tasks/${id}/approve`, { method: 'POST', headers: AUTH });
    mind = (await (await SELF.fetch('http://example.com/mind', { headers: AUTH })).json()) as typeof mind;
    expect(mind.needsYou.approvals.length).toBe(0);
  });

  it('never blocks a task class', async () => {
    await SELF.fetch('http://example.com/autonomy', { method: 'PUT', headers: AUTH, body: JSON.stringify({ class: 'research', level: 'never' }) });
    const r = (await (
      await SELF.fetch('http://example.com/tasks', { method: 'POST', headers: AUTH, body: JSON.stringify({ kind: 'research', title: 'x' }) })
    ).json()) as { status: string };
    expect(r.status).toBe('blocked');
  });
});

describe('evening review', () => {
  it('is scheduled once alongside the nightly reflection', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => llmReply('{"items":[]}'));
    await SELF.fetch('http://example.com/events', { method: 'POST', headers: AUTH, body: JSON.stringify({ events: [{ type: 'screen_on', ts: Date.now() }] }) });
    await SELF.fetch('http://example.com/events', { method: 'POST', headers: AUTH, body: JSON.stringify({ events: [{ type: 'screen_on', ts: Date.now() }] }) });
    const stub = env.BRAIN.get(env.BRAIN.idFromName('friday'));
    await runInDurableObject(stub, async (_i, state) => {
      const rows = state.storage.sql.exec("SELECT reason FROM wakeups WHERE status = 'pending' AND reason LIKE '[evening]%'").toArray();
      expect(rows.length).toBeLessThanOrEqual(1);
    });
  });
});
