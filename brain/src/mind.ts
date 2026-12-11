// GET /mind — everything for the app's home screen in one call:
// what she's doing, what needs you, what she noticed, what she did for you, what's planned, what she has learned.

import type { Store } from './store';
import { getPlaybook, learningStats, listRules, openLoops, openQuestions } from './training';
import { computeRoutine } from './routine';
import { fmtLocal, localParts } from './time';
import { modelStats } from './ml/learn';
import { interviewState, publicView } from './interview';

const clean = (reason: string) => reason.replace(/^\[(proactive|timed)\]\s*/g, '').replace(/^\[(proactive|timed)\]\s*/g, '');

export function buildMind(store: Store, tz: string, userName: string, now = Date.now()) {
  const hour = localParts(now, tz).hour;
  const greeting = hour < 5 ? 'Still up' : hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
  const twoDays = now - 2 * 86_400_000;

  const upcoming = store.all<{ id: number; at: number; kind: string; agent: string; reason: string }>(
    "SELECT id, at, kind, agent, reason FROM wakeups WHERE status = 'pending' ORDER BY at LIMIT 12",
  );
  const rules = listRules(store);
  const ruleText = (id: string) => rules.find((r) => String(r.id) === id)?.text ?? 'taught rule';

  const working = upcoming
    .filter((w) => w.kind === 'checkin' && w.at - now < 2 * 60_000)
    .map((w) => ({ id: w.id, agent: w.agent, what: clean(w.reason).slice(0, 160) }));

  return {
    greeting: `${greeting}, ${userName}`,
    interview: publicView(interviewState(store)),
    now: fmtLocal(now, tz),
    status: working.length ? 'working' : 'idle',
    working,
    needsYou: {
      questions: openQuestions(store, 5),
      loops: openLoops(store, 8).map((l) => ({ ...l, due: l.due_at ? fmtLocal(l.due_at, tz) : null })),
    },
    noticed: store
      .all<{ id: number; ts: number; source: string; summary: string; importance: number; status: string }>(
        "SELECT id, ts, source, summary, importance, status FROM observations WHERE status != 'dismissed' AND ts >= ? ORDER BY importance DESC, ts DESC LIMIT 12",
        twoDays,
      )
      .map((o) => ({ ...o, when: fmtLocal(o.ts, tz) })),
    doneForYou: {
      messages: store
        .all<{ id: number; ts: number; title: string; body: string; agent: string }>(
          'SELECT id, ts, title, body, agent FROM outbox WHERE ts >= ? ORDER BY ts DESC LIMIT 8',
          twoDays,
        )
        .map((m) => ({ ...m, when: fmtLocal(m.ts, tz) })),
      notes: store
        .all<{ id: number; ts: number; title: string }>('SELECT id, ts, title FROM notes ORDER BY ts DESC LIMIT 5')
        .map((n) => ({ ...n, when: fmtLocal(n.ts, tz) })),
      activity: store
        .all<{ id: number; ts: number; kind: string; summary: string }>(
          'SELECT id, ts, kind, summary FROM activity_log WHERE ts >= ? ORDER BY ts DESC LIMIT 10',
          twoDays,
        )
        .map((a) => ({ ...a, when: fmtLocal(a.ts, tz) })),
      lastDay: store.first<{ day: string; summary: string }>('SELECT day, summary FROM episodes ORDER BY day DESC LIMIT 1'),
    },
    planned: upcoming.map((w) => ({
      id: w.id,
      at: fmtLocal(w.at, tz),
      kind: w.kind,
      agent: w.agent,
      what: w.kind === 'reflect' ? 'Nightly reflection — update what I know about you' : w.kind === 'rule' ? `Rule: ${ruleText(w.reason)}` : clean(w.reason).slice(0, 160),
    })),
    goals: store.all('SELECT id, title, progress, target_date FROM goals WHERE status = ? ORDER BY id', 'active'),
    learned: {
      ...learningStats(store, now),
      routineConfidence: computeRoutine(store, tz, now).confidence,
      rules: rules.map((r) => ({ id: r.id, text: r.text, fired: r.fired_count })),
      playbook: getPlaybook(store),
      models: modelStats(store, tz, now),
    },
  };
}
