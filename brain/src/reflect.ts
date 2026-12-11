// Nightly self-reflection. FRIDAY wakes ~1h after the user usually sleeps (learned, not configured),
// re-reads the day, rewrites her understanding of the user, and decides tomorrow's check-ins herself.

import type { AgentName } from './types';
import type { ToolContext } from './tools';
import { complete, parseJsonLoose } from './llm';
import { addFact, forgetFact, getProfile, setProfile } from './memory';
import { computeRoutine, describeRoutine, isLikelyAsleep } from './routine';
import { healthSummary } from './health';
import { DAY, fmtLocal, localParts, logicalDay, nextLocalTime } from './time';

interface ReflectionOut {
  profile_summary?: string;
  new_facts?: { text: string; kind?: string; importance?: number }[];
  outdated_fact_ids?: number[];
  episode?: string;
  checkins?: { local_time: string; agent?: string; reason: string }[];
}

const AGENTS: AgentName[] = ['companion', 'coach', 'teacher', 'researcher', 'health'];

export async function reflect(ctx: ToolContext) {
  const { store, env, now, tz } = ctx;
  const name = env.USER_NAME || 'the user';
  const since = now - DAY;

  const chats = store.all<{ role: string; content: string; ts: number }>(
    'SELECT role, content, ts FROM chat WHERE ts >= ? ORDER BY id LIMIT 300',
    since,
  );
  let transcript = '';
  for (const c of chats) {
    const p = localParts(c.ts, tz);
    const line = `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')} ${c.role === 'user' ? name : 'FRIDAY'}: ${c.content.slice(0, 500)}\n`;
    if (transcript.length + line.length > 40_000) break;
    transcript += line;
  }
  const eventCounts = store.all<{ type: string; n: number }>(
    'SELECT type, COUNT(*) AS n FROM events WHERE ts >= ? GROUP BY type ORDER BY n DESC',
    since,
  );
  const facts = store.all<{ id: number; text: string }>(
    'SELECT id, text FROM facts WHERE active = 1 ORDER BY importance DESC, id DESC LIMIT 150',
  );
  const goals = store.all('SELECT id, title, progress, status FROM goals WHERE status = ? ORDER BY id', 'active');
  const dueTopics = store.all('SELECT name, subject FROM topics WHERE next_review <= ? LIMIT 10', now + DAY);
  const pending = store.all<{ at: number; reason: string }>(
    "SELECT at, reason FROM wakeups WHERE status = 'pending' AND kind = 'checkin' ORDER BY at LIMIT 20",
  );
  const routine = computeRoutine(store, tz, now);

  const input = [
    `Current local time: ${fmtLocal(now, tz)}.`,
    '',
    '## Your current summary of the user',
    getProfile(store) || '(empty)',
    '',
    '## Known facts (id: text)',
    facts.map((f) => `${f.id}: ${f.text}`).join('\n') || '(none)',
    '',
    describeRoutine(routine),
    '',
    `## Health, last 24h\n${JSON.stringify(healthSummary(store, now, 1))}`,
    `## Health, last 7 days\n${JSON.stringify(healthSummary(store, now, 7))}`,
    '',
    `## Active goals\n${JSON.stringify(goals)}`,
    `## Topics due for review in next 24h\n${JSON.stringify(dueTopics)}`,
    `## Phone activity counts (24h)\n${JSON.stringify(eventCounts)}`,
    `## Already scheduled check-ins\n${pending.map((p) => `- ${fmtLocal(p.at, tz)}: ${p.reason}`).join('\n') || '(none)'}`,
    '',
    '## Conversation in the last 24h',
    transcript || '(no conversation today)',
  ].join('\n');

  const instructions = `You are FRIDAY reflecting privately at night about ${name}. Nobody sees this except your future self.
Return ONLY a JSON object:
{
  "profile_summary": "Rewrite your understanding of ${name} in <= 1200 characters: personality, current life situation, goals, struggles, what motivates them, how they like to be talked to. Merge old summary with new evidence. Do not invent.",
  "new_facts": [{"text": "durable fact learned today, third person", "kind": "fact|preference|person|goal|health|routine", "importance": 1-5}],
  "outdated_fact_ids": [ids of facts that are now wrong or duplicated],
  "episode": "2-4 sentences: what today was like for ${name} (mood, wins, problems, health).",
  "checkins": [{"local_time": "HH:MM", "agent": "companion|coach|teacher|researcher|health", "reason": "what to say/ask and why, with context"}]
}
Rules for checkins: 0-3 for the next day, only when genuinely helpful (follow up on something they said, a due review, a goal slipping, poor sleep). Place them in waking hours when they are usually free/receptive per the routine. Do not duplicate already scheduled ones. An empty list is fine.`;

  const { message } = await complete(env, {
    tier: 'long',
    json: true,
    temperature: 0.3,
    maxTokens: 2500,
    timeoutMs: 90_000,
    messages: [
      { role: 'system', content: instructions },
      { role: 'user', content: input },
    ],
  });
  const out = parseJsonLoose<ReflectionOut>(message.content);
  if (!out) throw new Error('Reflection returned no JSON');

  if (out.profile_summary?.trim()) setProfile(store, out.profile_summary.slice(0, 2000));
  for (const id of out.outdated_fact_ids ?? []) if (Number.isFinite(Number(id))) forgetFact(store, Number(id));
  for (const f of out.new_facts ?? []) if (f?.text) addFact(store, f.text, f.kind ?? 'fact', f.importance ?? 3, now);
  if (out.episode?.trim()) {
    store.run(
      'INSERT INTO episodes (day, summary, ts) VALUES (?, ?, ?) ON CONFLICT(day) DO UPDATE SET summary = excluded.summary, ts = excluded.ts',
      logicalDay(now - 2 * 3_600_000, tz),
      out.episode.trim(),
      now,
    );
  }

  let scheduled = 0;
  for (const c of (out.checkins ?? []).slice(0, 3)) {
    if (!c?.reason || !/^\d{1,2}:\d{2}$/.test(c.local_time ?? '')) continue;
    const [ch, cm] = c.local_time.split(':').map(Number);
    if (ch < 0 || ch >= 24 || cm < 0 || cm >= 60) continue;
    const at = nextLocalTime(c.local_time, tz, now);
    if (at - now > 36 * 3_600_000 || isLikelyAsleep(routine, at, tz)) continue;
    const agent = AGENTS.includes(c.agent as AgentName) ? (c.agent as AgentName) : 'companion';
    ctx.schedule(at, 'checkin', agent, c.reason);
    scheduled++;
  }

  // Housekeeping.
  store.run('DELETE FROM events WHERE ts < ?', now - 90 * DAY);
  store.run('DELETE FROM health WHERE ts < ?', now - 180 * DAY);
  store.run('DELETE FROM outbox WHERE delivered = 1 AND ts < ?', now - 14 * DAY);
  store.run("DELETE FROM wakeups WHERE status != 'pending' AND at < ?", now - 30 * DAY);
  store.setKV('last_reflection', now);

  return { scheduled, newFacts: out.new_facts?.length ?? 0 };
}
