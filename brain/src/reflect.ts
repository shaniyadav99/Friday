// Nightly self-reflection. FRIDAY wakes ~1h after the user usually sleeps (learned, not configured),
// re-reads the day, rewrites her understanding of the user, and decides tomorrow's check-ins herself.

import type { AgentName } from './types';
import type { ToolContext } from './tools';
import { complete, parseJsonLoose } from './llm';
import { addFact, forgetFact, getProfile, setProfile } from './memory';
import { computeRoutine, describeRoutine, isLikelyAsleep } from './routine';
import { healthSummary } from './health';
import { askLater, getPlaybook, openLoops, setPlaybook } from './training';
import { describeReport, weeklyModelReport } from './ml/report';
import { DAY, fmtLocal, localParts, logicalDay, nextLocalTime } from './time';

interface ReflectionOut {
  profile_summary?: string;
  new_facts?: { text: string; kind?: string; importance?: number }[];
  outdated_fact_ids?: number[];
  episode?: string;
  checkins?: { local_time: string; agent?: string; reason: string }[];
  playbook?: string;
  questions?: { question: string; why?: string; topic?: string }[];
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
  const feedback = store.all<{ target_type: string; rating: number; correction: string; applied: string }>(
    'SELECT target_type, rating, correction, applied FROM feedback WHERE ts >= ? ORDER BY ts LIMIT 40',
    since,
  );
  const observations = store.all<{ summary: string; importance: number }>(
    "SELECT summary, importance FROM observations WHERE ts >= ? AND status != 'dismissed' ORDER BY importance DESC LIMIT 20",
    since,
  );
  const answered = store.all<{ question: string; answer: string }>(
    "SELECT question, answer FROM questions WHERE status = 'answered' AND answered_at >= ?",
    since,
  );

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
    `## Your playbook (how to work with ${name})\n${getPlaybook(store)}`,
    `## Feedback ${name} gave you today\n${feedback.map((f) => `- ${f.rating > 0 ? '👍' : f.rating < 0 ? '👎' : '✎'} ${f.target_type}${f.correction ? `: "${f.correction}"` : ''}${f.applied ? ` → ${f.applied}` : ''}`).join('\n') || '(none)'}`,
    `## Questions ${name} answered today\n${answered.map((a) => `- ${a.question} → ${a.answer}`).join('\n') || '(none)'}`,
    `## What you noticed today\n${observations.map((o) => `- [${o.importance}] ${o.summary}`).join('\n') || '(nothing)'}`,
    `## Open loops\n${openLoops(store, 15).map((l) => `- ${l.summary}`).join('\n') || '(none)'}`,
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
  "checkins": [{"local_time": "HH:MM", "agent": "companion|coach|teacher|researcher|health", "reason": "what to say/ask and why, with context"}],
  "playbook": "OPTIONAL: full rewritten playbook (same ## sections) ONLY if today's feedback/answers taught you how to work better. Keep every existing instruction that still holds. Omit otherwise.",
  "questions": [{"question": "something important you still don't know about ${name} and would help you help them", "why": "...", "topic": "person|preference|routine|goal|context"}]
}
Questions: 0-2, only genuinely useful, never already answered.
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
  if (out.playbook?.includes('## ')) setPlaybook(store, out.playbook);
  for (const q of (out.questions ?? []).slice(0, 2)) if (q?.question) askLater(store, q.question, q.why ?? '', q.topic ?? '', now);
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
    ctx.schedule(at, 'checkin', agent, `[proactive] ${c.reason}`);
    scheduled++;
  }

  // Weekly "what I learned about you — correct me" (F3f), once every ~7 days at a time they usually talk.
  if (now - store.getKV<number>('last_weekly_review', 0) > 6.5 * DAY) {
    const modelLine = describeReport(weeklyModelReport(store, now));
    const hour = routine.bestTalkHours[0] ?? 20;
    const at = nextLocalTime(`${String(hour).padStart(2, '0')}:15`, tz, now);
    if (!isLikelyAsleep(routine, at, tz)) {
      ctx.schedule(
        at,
        'checkin',
        'companion',
        '[proactive] Weekly review. Use recall and list_rules to tell the user, in 4-6 short lines: what you learned about them this week, rules/playbook changes, ' +
          `what you did for them, and one thing you are unsure about. Also mention honestly: ${modelLine} End by asking them to correct anything wrong.`,
      );
      store.setKV('last_weekly_review', now);
    }
  }

  // Housekeeping.
  store.run('DELETE FROM events WHERE ts < ?', now - 90 * DAY);
  store.run('DELETE FROM health WHERE ts < ?', now - 180 * DAY);
  store.run('DELETE FROM outbox WHERE delivered = 1 AND ts < ?', now - 14 * DAY);
  store.run("DELETE FROM wakeups WHERE status != 'pending' AND at < ?", now - 30 * DAY);
  store.run("DELETE FROM observations WHERE ts < ? AND status != 'new'", now - 30 * DAY);
  store.run('DELETE FROM activity_log WHERE ts < ?', now - 60 * DAY);
  store.run('DELETE FROM ml_examples WHERE created_at < ?', now - 120 * DAY);
  store.run('DELETE FROM reachouts WHERE ts < ?', now - 120 * DAY);
  store.setKV('last_reflection', now);

  return { scheduled, newFacts: out.new_facts?.length ?? 0 };
}
