// Phase F — trainable colleague: rules, playbook, feedback, questions, attention loop, /mind.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SELF, env, reset, runInDurableObject } from 'cloudflare:test';
import { Store } from '../src/store';
import {
  addToPlaybook,
  answerQuestion,
  askLater,
  eventMatches,
  getPlaybook,
  healthMatches,
  nextRuleTime,
  removeFromPlaybook,
  validateRule,
} from '../src/training';
import { localParts } from '../src/time';

const TZ = 'Asia/Kolkata';
const AUTH = { Authorization: 'Bearer test-secret-token', 'Content-Type': 'application/json' };

function llmReply(content: string | null, tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[]) {
  return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content, ...(tool_calls ? { tool_calls } : {}) } }] }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

const urlOf = (input: RequestInfo | URL) => (typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);

async function withStore<T>(fn: (store: Store) => T | Promise<T>): Promise<T> {
  const stub = env.BRAIN.get(env.BRAIN.idFromName(`unit-${Math.random()}`));
  return runInDurableObject(stub, async (_i, state) => {
    const store = new Store(state.storage.sql);
    store.migrate();
    return fn(store);
  });
}

/** Seed wearable sleep so the routine says the user is awake right now (quiet hours off). */
async function seedAwake() {
  const stub = env.BRAIN.get(env.BRAIN.idFromName('friday'));
  const now = Date.now();
  await runInDurableObject(stub, async (_i, state) => {
    new Store(state.storage.sql).migrate();
    for (let i = 0; i < 7; i++) {
      state.storage.sql.exec(
        "INSERT INTO health (metric, ts, value, unit, source) VALUES ('sleep_session', ?, 420, 'min', 'seed')",
        now - 2 * 3_600_000 - i * 86_400_000,
      );
    }
  });
  return stub;
}

afterEach(async () => {
  vi.restoreAllMocks();
  await reset();
});

describe('training units', () => {
  it('playbook: add under section, drop placeholder, remove by substring', async () => {
    await withStore((store) => {
      addToPlaybook(store, "Don't", 'Never announce promo SMS');
      let pb = getPlaybook(store);
      expect(pb).toContain("## Don't\n- Never announce promo SMS");
      expect(pb.split("## Don't")[1].split('##')[0]).not.toContain('(learning)');
      addToPlaybook(store, 'Brand new section', 'Something');
      expect(getPlaybook(store)).toContain('## Brand new section\n- Something');
      removeFromPlaybook(store, 'promo sms');
      pb = getPlaybook(store);
      expect(pb).not.toContain('promo SMS');
    });
  });

  it('rules: validation and event / health matching', () => {
    expect(validateRule({ type: 'event' }, { type: 'notify' })).toMatch(/at least one filter/);
    expect(validateRule({ type: 'time', local_time: '25' }, { type: 'notify' })).toMatch(/HH:MM/);
    expect(validateRule({ type: 'event', person: 'Mom' }, { type: 'notify' })).toBeNull();

    const t = { type: 'event' as const, event_type: 'call', person: 'mom', direction: 'missed' };
    expect(eventMatches(t, { type: 'call', ts: 1, data: { name: 'Mom', direction: 'missed' } })).toBe(true);
    expect(eventMatches(t, { type: 'call', ts: 1, data: { name: 'Mom', direction: 'incoming' } })).toBe(false);
    expect(eventMatches(t, { type: 'notification', ts: 1, data: { title: 'Mom' } })).toBe(false);
    expect(eventMatches({ type: 'event', app: 'whatsapp', text_contains: 'urgent' }, { type: 'notification', ts: 1, data: { app: 'com.whatsapp', text: 'URGENT call me' } })).toBe(true);

    expect(healthMatches({ type: 'health', metric: 'sleep_session', op: '<', value: 360 }, 'sleep_session', 300)).toBe(true);
    expect(healthMatches({ type: 'health', metric: 'sleep_session', op: '<', value: 360 }, 'sleep_session', 420)).toBe(false);
  });

  it('nextRuleTime respects days of week', () => {
    const now = Date.UTC(2026, 11, 14, 3, 0); // Mon 08:30 IST
    const t = nextRuleTime({ type: 'time', local_time: '09:00', days: [6] }, TZ, now); // Saturday
    const p = localParts(t, TZ);
    expect(p.dow).toBe(6);
    expect(p.hour).toBe(9);
  });

  it('questions: dedupe, answer becomes a fact', async () => {
    await withStore((store) => {
      const a = askLater(store, 'Who is Ankit?', 'calls often', 'person');
      const b = askLater(store, 'who is ankit?');
      expect(b).toBe(a);
      const res = answerQuestion(store, a, 'college friend');
      expect(res.ok).toBe(true);
      const fact = store.first<{ text: string; kind: string }>('SELECT text, kind FROM facts WHERE active = 1');
      expect(fact?.text).toContain('college friend');
      expect(fact?.kind).toBe('person');
    });
  });
});

describe('training integration', () => {
  it('teach a rule by chat (draft → confirm), then a matching call event notifies', async () => {
    await seedAwake();
    const ntfy: string[] = [];
    let confirmed = false;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = urlOf(input);
      if (url.startsWith('https://ntfy.sh/')) {
        ntfy.push(String(init?.body ?? ''));
        return new Response('ok');
      }
      const body = JSON.parse(String(init?.body ?? '{}')) as { messages: { role: string; content: string | null }[]; tools?: unknown[] };
      const hasTool = body.messages.some((m) => m.role === 'tool');
      const lastUser = [...body.messages].reverse().find((m) => m.role === 'user')?.content ?? '';
      if (!body.tools?.length) return llmReply('{"items":[]}'); // attention triage → nothing extra
      if (hasTool) return llmReply(confirmed ? 'Saved. I will tell you right away when you miss a call from Mom.' : 'Draft: when you miss a call from Mom, I notify you. Save it?');
      confirmed = /yes/i.test(lastUser);
      return llmReply(null, [
        {
          id: 'c1',
          type: 'function',
          function: {
            name: 'learn_rule',
            arguments: JSON.stringify({
              text: 'When I miss a call from Mom, tell me immediately',
              trigger: { type: 'event', event_type: 'call', person: 'Mom', direction: 'missed' },
              action: { type: 'notify', message: 'You missed a call from Mom' },
              confirmed,
            }),
          },
        },
      ]);
    });

    const draft = await SELF.fetch('http://example.com/chat', { method: 'POST', headers: AUTH, body: JSON.stringify({ text: 'whenever I miss a call from Mom tell me immediately' }) });
    expect(((await draft.json()) as { reply: string }).reply).toContain('Save it?');
    let rules = (await (await SELF.fetch('http://example.com/rules', { headers: AUTH })).json()) as { rules: unknown[] };
    expect(rules.rules.length).toBe(0);

    await SELF.fetch('http://example.com/chat', { method: 'POST', headers: AUTH, body: JSON.stringify({ text: 'yes, from now on do that' }) });
    rules = (await (await SELF.fetch('http://example.com/rules', { headers: AUTH })).json()) as { rules: unknown[] };
    expect(rules.rules.length).toBe(1);

    const ev = await SELF.fetch('http://example.com/events', {
      method: 'POST',
      headers: AUTH,
      body: JSON.stringify({ events: [{ type: 'call', ts: Date.now(), data: { name: 'Mom', direction: 'missed' } }] }),
    });
    expect(((await ev.json()) as { attention: { ruled: number } }).attention.ruled).toBe(1);
    expect(ntfy.some((b) => JSON.parse(b).message.includes('missed a call from Mom'))).toBe(true);
  });

  it('feedback with a correction updates the playbook and is visible in /mind', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      llmReply(
        JSON.stringify({
          ack: 'Got it — no more promo SMS alerts.',
          facts_add: [{ text: 'Shani does not care about promotional SMS', kind: 'preference', importance: 4 }],
          playbook_add: [{ section: "Don't", bullet: 'Never alert about promotional SMS' }],
          rule: null,
        }),
      ),
    );
    const res = await SELF.fetch('http://example.com/feedback', {
      method: 'POST',
      headers: AUTH,
      body: JSON.stringify({ target_type: 'outbox', target_id: 1, rating: -1, correction: "don't tell me about promo SMS" }),
    });
    expect(((await res.json()) as { applied: string }).applied).toContain('promo');

    const mind = (await (await SELF.fetch('http://example.com/mind', { headers: AUTH })).json()) as {
      greeting: string;
      learned: { playbook: string; correctionsThisWeek: number; facts: number };
      doneForYou: { activity: { kind: string }[] };
      needsYou: unknown;
      noticed: unknown[];
      planned: unknown[];
    };
    expect(mind.greeting).toContain('Shani');
    expect(mind.learned.playbook).toContain('Never alert about promotional SMS');
    expect(mind.learned.correctionsThisWeek).toBe(1);
    expect(mind.learned.facts).toBe(1);
    expect(mind.doneForYou.activity.some((a) => a.kind === 'trained')).toBe(true);
  });

  it('👎 without words queues a question; answering it creates a fact', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      throw new Error('no LLM expected');
    });
    const stub = env.BRAIN.get(env.BRAIN.idFromName('friday'));
    await runInDurableObject(stub, async (_i, state) => {
      const store = new Store(state.storage.sql);
      store.migrate();
      store.run("INSERT INTO observations (ts, source, summary, importance) VALUES (?, 'attention', 'Rahul texted about cricket', 3)", Date.now());
    });
    await SELF.fetch('http://example.com/feedback', { method: 'POST', headers: AUTH, body: JSON.stringify({ target_type: 'observation', target_id: 1, rating: -1 }) });
    const mind = (await (await SELF.fetch('http://example.com/mind', { headers: AUTH })).json()) as {
      needsYou: { questions: { id: number; question: string }[] };
      noticed: unknown[];
    };
    expect(mind.noticed.length).toBe(0); // dismissed by 👎
    expect(mind.needsYou.questions[0].question).toContain('Rahul texted about cricket');

    const ans = await SELF.fetch(`http://example.com/questions/${mind.needsYou.questions[0].id}/answer`, {
      method: 'POST',
      headers: AUTH,
      body: JSON.stringify({ answer: 'cricket chatter is never important' }),
    });
    expect(((await ans.json()) as { ok: boolean }).ok).toBe(true);
  });

  it('attention triage turns notifications into observations and open loops', async () => {
    await seedAwake();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (urlOf(input).startsWith('https://ntfy.sh/')) return new Response('ok');
      return llmReply(
        JSON.stringify({
          items: [
            { i: 0, importance: 3, action: 'loop', summary: 'Rahul is waiting for the resume', person: 'Rahul' },
            { i: 1, importance: 0, action: 'ignore', summary: 'promo' },
          ],
        }),
      );
    });
    const now = Date.now();
    const res = await SELF.fetch('http://example.com/events', {
      method: 'POST',
      headers: AUTH,
      body: JSON.stringify({
        events: [
          { type: 'notification', ts: now, data: { app: 'com.whatsapp', title: 'Rahul', text: 'bro send the resume today pls' } },
          { type: 'notification', ts: now, data: { app: 'com.whatsapp', title: 'Group', text: 'lol' } },
          { type: 'notification', ts: now, data: { app: 'com.bank', title: 'Bank', text: 'Your OTP is 123456' } },
        ],
      }),
    });
    const j = (await res.json()) as { attention: { triaged: number; observed: number } };
    expect(j.attention.triaged).toBe(2); // OTP filtered before the LLM
    expect(j.attention.observed).toBe(1);

    const mind = (await (await SELF.fetch('http://example.com/mind', { headers: AUTH })).json()) as {
      needsYou: { loops: { id: number; summary: string }[] };
    };
    expect(mind.needsYou.loops[0].summary).toContain('resume');
    const close = await SELF.fetch(`http://example.com/loops/${mind.needsYou.loops[0].id}/close`, { method: 'POST', headers: AUTH });
    expect(close.status).toBe(200);
  });

  it('first unlock of the day schedules a morning briefing', async () => {
    await seedAwake();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => llmReply('{"items":[]}'));
    const now = Date.now();
    if (localParts(now, TZ).hour < 5) return; // briefing only after 05:00 local
    await SELF.fetch('http://example.com/events', { method: 'POST', headers: AUTH, body: JSON.stringify({ events: [{ type: 'unlock', ts: now }] }) });
    const mind = (await (await SELF.fetch('http://example.com/mind', { headers: AUTH })).json()) as { planned: { what: string }[] };
    expect(mind.planned.some((p) => p.what.startsWith('Morning briefing'))).toBe(true);

    // Second unlock same day → no second briefing.
    await SELF.fetch('http://example.com/events', { method: 'POST', headers: AUTH, body: JSON.stringify({ events: [{ type: 'unlock', ts: now + 1000 }] }) });
    const mind2 = (await (await SELF.fetch('http://example.com/mind', { headers: AUTH })).json()) as { planned: { what: string }[] };
    expect(mind2.planned.filter((p) => p.what.startsWith('Morning briefing')).length).toBe(1);
  });
});
