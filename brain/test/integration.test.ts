import { afterEach, describe, expect, it, vi } from 'vitest';
import { SELF, env, reset, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';

const AUTH = { Authorization: 'Bearer test-secret-token', 'Content-Type': 'application/json' };

function llmReply(content: string | null, tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[]) {
  return new Response(
    JSON.stringify({
      choices: [{ message: { role: 'assistant', content, ...(tool_calls ? { tool_calls } : {}) } }],
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

afterEach(async () => {
  vi.restoreAllMocks();
  await reset();
});

describe('FridayBrain Worker + Durable Object integration', () => {
  it('enforces auth and responds to GET /', async () => {
    const root = await SELF.fetch('http://example.com/');
    expect(root.status).toBe(200);
    expect(await root.json()).toEqual({ name: 'friday-brain', ok: true });

    const unauth = await SELF.fetch('http://example.com/state');
    expect(unauth.status).toBe(401);
  });

  it('POST /chat runs specialist tool loop, saves fact to SQLite, and shows in GET /state', async () => {
    let llmCall = 0;
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('groq.com') || url.includes('googleapis.com') || url.includes('openrouter.ai')) {
        llmCall++;
        if (llmCall === 1) {
          // Router LLM call
          return llmReply('coach');
        }
        if (llmCall === 2) {
          // Specialist requests remember tool
          return llmReply(null, [
            {
              id: 'call_mem_1',
              type: 'function',
              function: {
                name: 'remember',
                arguments: JSON.stringify({ text: 'Shani wants to crack a frontend interview in 3 months', kind: 'goal', importance: 5 }),
              },
            },
          ]);
        }
        return llmReply('Got it, Shani. Let us break those 3 months into weekly frontend milestones.');
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const res = await SELF.fetch('http://example.com/chat', {
      method: 'POST',
      headers: AUTH,
      body: JSON.stringify({ text: 'Hi FRIDAY, I am Shani. I want to crack a frontend interview in 3 months.' }),
    });
    expect(res.status).toBe(200);
    const data = (await res.json()) as { reply: string; agent: string; toolsUsed: string[] };
    expect(data.agent).toBe('coach');
    expect(data.toolsUsed).toContain('remember');
    expect(data.reply).toContain('milestones');
    expect(fetchMock).toHaveBeenCalledTimes(3);

    const stateRes = await SELF.fetch('http://example.com/state', { headers: AUTH });
    expect(stateRes.status).toBe(200);
    const state = (await stateRes.json()) as { facts: { text: string }[]; upcoming: { kind: string }[] };
    expect(state.facts.some((f) => f.text.includes('frontend interview'))).toBe(true);
    // ensureReflection also schedules nightly reflection wakeup
    expect(state.upcoming.some((u) => u.kind === 'reflect')).toBe(true);
  });

  it('schedule_checkin sets a Durable Object alarm and alarm() delivers to outbox + ntfy', async () => {
    const ntfyBodies: string[] = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith('https://ntfy.sh/')) {
        ntfyBodies.push(String(init?.body ?? ''));
        return new Response('ok', { status: 200 });
      }
      const reqBody = JSON.parse(String(init?.body ?? '{}')) as {
        messages?: { role: string; content: string | null }[];
        tools?: unknown[];
      };
      const msgs = reqBody.messages ?? [];
      const lastUser = [...msgs].reverse().find((m) => m.role === 'user')?.content ?? '';
      const hasToolResult = msgs.some((m) => m.role === 'tool');

      if (lastUser.includes('scheduled check-in is due')) {
        return llmReply('Time to drink a glass of water, Shani!');
      }
      if (!reqBody.tools?.length) {
        return llmReply('companion');
      }
      if (!hasToolResult) {
        return llmReply(null, [
          {
            id: 'call_sched_1',
            type: 'function',
            function: {
              name: 'schedule_checkin',
              arguments: JSON.stringify({ in_minutes: 2, reason: 'Remind Shani to drink water', agent: 'companion' }),
            },
          },
        ]);
      }
      return llmReply('Done — I will ping you in 2 minutes to drink water.');
    });

    const chatRes = await SELF.fetch('http://example.com/chat', {
      method: 'POST',
      headers: AUTH,
      body: JSON.stringify({ text: 'remind me in 2 minutes to drink water' }),
    });
    expect(chatRes.status).toBe(200);

    const stub = env.BRAIN.get(env.BRAIN.idFromName('friday'));
    const now = Date.now();
    await runInDurableObject(stub, async (_instance, state) => {
      const a = await state.storage.getAlarm();
      expect(a).not.toBeNull();
      // Make the checkin immediately due.
      state.storage.sql.exec("UPDATE wakeups SET at = ? WHERE kind = 'checkin' AND reason NOT LIKE '[evening]%'", now - 1_000);
      // Seed 7 days of wearable sleep ending 2h before `now` (length 7h),
      // so both weekday and weekend routines consider `now` to be awake.
      const wakeTs = now - 2 * 3_600_000;
      for (let i = 0; i < 7; i++) {
        state.storage.sql.exec(
          "INSERT INTO health (metric, ts, value, unit, source) VALUES ('sleep_session', ?, 420, 'min', 'test')",
          wakeTs - i * 86_400_000,
        );
      }
    });

    const ran = await runDurableObjectAlarm(stub);
    expect(ran).toBe(true);

    expect(ntfyBodies.length).toBe(1);
    expect(JSON.parse(ntfyBodies[0])).toMatchObject({
      topic: 'test-ntfy-topic',
      message: 'Time to drink a glass of water, Shani!',
    });

    const outbox1 = await SELF.fetch('http://example.com/outbox', { headers: AUTH });
    const out1Json = (await outbox1.json()) as { items: { body: string }[] };
    expect(out1Json.items.length).toBe(1);
    expect(out1Json.items[0].body).toContain('drink a glass of water');

    // Drained on read
    const outbox2 = await SELF.fetch('http://example.com/outbox', { headers: AUTH });
    expect(await outbox2.json()).toEqual({ items: [] });
  });

  it('alarm() postpones non-urgent check-in when user is likely asleep', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const stub = env.BRAIN.get(env.BRAIN.idFromName('friday'));
    const now = Date.now();

    await runInDurableObject(stub, async (_instance, state) => {
      // Seed 7 days of wearable sleep where `now` falls in the middle of sleep (woke 4h after now, slept 8h)
      const wakeTs = now + 4 * 3_600_000 - 86_400_000;
      for (let i = 0; i < 7; i++) {
        state.storage.sql.exec(
          "INSERT INTO health (metric, ts, value, unit, source) VALUES ('sleep_session', ?, 480, 'min', 'test')",
          wakeTs - i * 86_400_000,
        );
      }
      state.storage.sql.exec(
        "INSERT INTO wakeups (at, kind, agent, reason, status, created_at) VALUES (?, 'checkin', 'companion', 'Non-urgent ping', 'pending', ?)",
        now - 1_000,
        now - 2_000,
      );
      await state.storage.setAlarm(now + 100);
    });

    const ran = await runDurableObjectAlarm(stub);
    expect(ran).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();

    const postponedAt = await runInDurableObject(stub, async (_instance, state) => {
      const rows = state.storage.sql.exec<{ at: number; status: string }>("SELECT at, status FROM wakeups WHERE kind = 'checkin' AND reason NOT LIKE '[evening]%'").toArray();
      expect(rows.length).toBe(1);
      expect(rows[0].status).toBe('pending');
      return rows[0].at;
    });
    expect(postponedAt).toBeGreaterThan(now + 3 * 3_600_000);
  });

  it('POST /health low SpO2 creates urgent outbox item and ntfy push', async () => {
    const ntfyCalls: unknown[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith('https://ntfy.sh/')) {
        ntfyCalls.push(JSON.parse(String(init?.body ?? '{}')));
        return new Response('ok', { status: 200 });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const res = await SELF.fetch('http://example.com/health', {
      method: 'POST',
      headers: AUTH,
      body: JSON.stringify({
        samples: [{ metric: 'spo2', value: 87, ts: Date.now() - 10_000, source: 'band' }],
      }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { stored: number; alerts: { title: string; priority: string }[] };
    expect(body.stored).toBe(1);
    expect(body.alerts).toEqual([{ title: 'Blood oxygen very low', priority: 'urgent' }]);
    expect(ntfyCalls.length).toBe(1);

    const outbox = await SELF.fetch('http://example.com/outbox', { headers: AUTH });
    const outJson = (await outbox.json()) as { items: { priority: string; agent: string }[] };
    expect(outJson.items.length).toBe(1);
    expect(outJson.items[0]).toMatchObject({ priority: 'urgent', agent: 'health' });
  });

  it('POST /reflect updates profile, facts, episodes, and schedules checkins', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      llmReply(
        JSON.stringify({
          profile_summary: 'Shani is a frontend engineer preparing for interviews.',
          new_facts: [{ text: 'Shani practices DSA daily', kind: 'routine', importance: 4 }],
          outdated_fact_ids: [],
          episode: 'Focused on setting up FRIDAY brain.',
          checkins: [{ local_time: '11:00', agent: 'teacher', reason: 'Quick array binary search quiz' }],
        }),
      ),
    );

    const res = await SELF.fetch('http://example.com/reflect', { method: 'POST', headers: AUTH });
    expect(res.status).toBe(200);
    const data = (await res.json()) as { scheduled: number; newFacts: number };
    expect(data).toEqual({ scheduled: 1, newFacts: 1 });

    const state = (await (await SELF.fetch('http://example.com/state', { headers: AUTH })).json()) as {
      profile: string;
      facts: { text: string }[];
      upcoming: { kind: string; agent: string }[];
      lastReflection: number | null;
    };
    expect(state.profile).toContain('frontend engineer');
    expect(state.facts.some((f) => f.text.includes('practices DSA daily'))).toBe(true);
    expect(state.upcoming.some((u) => u.kind === 'checkin' && u.agent === 'teacher')).toBe(true);
    expect(state.lastReflection).not.toBeNull();
  });

  it('POST /chat returns actions[] from request_phone_action and POST /facts imports facts', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const reqBody = JSON.parse(String(init?.body ?? '{}')) as {
        messages?: { role: string }[];
        tools?: unknown[];
      };
      const hasTool = (reqBody.messages ?? []).some((m) => m.role === 'tool');
      if (!reqBody.tools?.length) return llmReply('companion');
      if (!hasTool) {
        return llmReply(null, [
          {
            id: 'call_act_1',
            type: 'function',
            function: {
              name: 'request_phone_action',
              arguments: JSON.stringify({ type: 'call', contact: 'Mummy', mode: 'phone' }),
            },
          },
        ]);
      }
      return llmReply('Tap Call to dial Mummy.');
    });

    const chatRes = await SELF.fetch('http://example.com/chat', {
      method: 'POST',
      headers: AUTH,
      body: JSON.stringify({ text: 'Call Mummy' }),
    });
    expect(chatRes.status).toBe(200);
    const chatJson = (await chatRes.json()) as { actions?: { type: string; contact?: string }[] };
    expect(chatJson.actions).toEqual([{ type: 'call', contact: 'Mummy', mode: 'phone' }]);

    const impRes = await SELF.fetch('http://example.com/facts', {
      method: 'POST',
      headers: AUTH,
      body: JSON.stringify({
        facts: [
          { text: 'Mummy is Shani mother (+91999)', kind: 'person', importance: 4 },
          { text: 'Shani prefers tea', kind: 'preference', importance: 3 },
        ],
      }),
    });
    expect(impRes.status).toBe(200);
    expect(await impRes.json()).toEqual({ stored: 2 });
  });
});
