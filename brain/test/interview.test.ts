// Onboarding interview: start → answer (extract + follow-up) → skip → pause/resume → done.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SELF, env, reset, runInDurableObject } from 'cloudflare:test';
import { TOPICS } from '../src/interview';

const AUTH = { Authorization: 'Bearer test-secret-token', 'Content-Type': 'application/json' };

function llmReply(content: string) {
  return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

const post = (body: unknown) => SELF.fetch('http://example.com/interview', { method: 'POST', headers: AUTH, body: JSON.stringify(body) });

afterEach(async () => {
  vi.restoreAllMocks();
  await reset();
});

describe('onboarding interview', () => {
  it('runs the full flow and saves what it learns', async () => {
    let call = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      call++;
      if (call === 1) {
        // intro answer → facts + a follow-up
        return llmReply(
          JSON.stringify({
            facts: [{ text: 'Shani is a frontend engineer in Bengaluru', kind: 'fact', importance: 5 }],
            topic_done: false,
            follow_up: 'Nice! What kind of frontend work?',
            reply: 'Got it.',
          }),
        );
      }
      if (call === 2) {
        // follow-up answer → topic done
        return llmReply(JSON.stringify({ facts: [], topic_done: true, follow_up: null, reply: 'Cool.' }));
      }
      if (call === 3) {
        // goals answer
        return llmReply(
          JSON.stringify({
            goals: [{ title: 'Crack a frontend interview', why: 'career growth', target_date: '' }],
            people: [{ name: 'Mom', relationship: 'mother', notes: '', never_miss: true }],
            playbook: [{ section: 'How to talk to me', bullet: 'Be direct and short' }],
            topic_done: true,
            follow_up: null,
            reply: 'Great goals.',
          }),
        );
      }
      // final profile summary
      return llmReply(JSON.stringify({ profile_summary: 'Shani is a frontend engineer preparing for interviews.' }));
    });

    let v = (await (await post({ action: 'start' })).json()) as { status: string; question: string; progress: { index: number; total: number } };
    expect(v.status).toBe('in_progress');
    expect(v.progress).toEqual({ index: 1, total: TOPICS.length });
    expect(v.question).toContain('Shani');

    v = (await (await post({ action: 'answer', text: 'I am a frontend engineer in Bengaluru' })).json()) as typeof v;
    expect(v.question).toBe('Nice! What kind of frontend work?');
    expect(v.progress.index).toBe(1);

    v = (await (await post({ action: 'answer', text: 'React and design systems' })).json()) as typeof v;
    expect(v.progress.index).toBe(2); // moved to goals

    v = (await (await post({ action: 'answer', text: 'Crack an interview; never miss calls from Mom; be direct' })).json()) as typeof v;
    expect(v.progress.index).toBe(3);

    // Pause and resume keeps the place.
    v = (await (await post({ action: 'pause' })).json()) as typeof v;
    expect(v.status).toBe('paused');
    v = (await (await post({ action: 'start' })).json()) as typeof v;
    expect(v.status).toBe('in_progress');
    expect(v.progress.index).toBe(3);

    // Skip the remaining topics.
    for (let i = 3; i <= TOPICS.length; i++) v = (await (await post({ action: 'skip' })).json()) as typeof v;
    expect(v.status).toBe('done');

    const stub = env.BRAIN.get(env.BRAIN.idFromName('friday'));
    await runInDurableObject(stub, async (_i, state) => {
      const sql = state.storage.sql;
      const facts = sql.exec('SELECT text, kind FROM facts WHERE active = 1').toArray() as { text: string; kind: string }[];
      expect(facts.some((f) => f.text.includes('frontend engineer'))).toBe(true);
      expect(facts.some((f) => f.kind === 'person' && f.text.includes('Mom'))).toBe(true);
      expect((sql.exec('SELECT COUNT(*) AS n FROM goals').toArray()[0] as { n: number }).n).toBe(1);
      expect((sql.exec('SELECT COUNT(*) AS n FROM rules WHERE enabled = 1').toArray()[0] as { n: number }).n).toBe(1); // never_miss → rule
      const pb = JSON.parse((sql.exec("SELECT value FROM kv WHERE key = 'playbook'").toArray()[0] as { value: string }).value) as string;
      expect(pb).toContain('Be direct and short');
      const profile = JSON.parse((sql.exec("SELECT value FROM kv WHERE key = 'profile_summary'").toArray()[0] as { value: string }).value) as string;
      expect(profile).toContain('frontend engineer');
    });

    const mind = (await (await SELF.fetch('http://example.com/mind', { headers: AUTH })).json()) as { interview: { status: string } };
    expect(mind.interview.status).toBe('done');
  });

  it('rejects bad actions and answers when not started', async () => {
    expect((await post({ action: 'nope' })).status).toBe(400);
    const v = (await (await post({ action: 'answer', text: 'hi' })).json()) as { status: string; reply: string };
    expect(v.status).toBe('not_started');
    expect(v.reply).toMatch(/not running/);
  });
});
