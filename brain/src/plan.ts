// Daily plan (F8). Built each morning from goals, due reviews, open loops, reminders, sleep and mood.
// Unfinished items roll over to the next day; the evening review marks what got done.

import type { Env } from './types';
import type { Store } from './store';
import { complete, parseJsonLoose } from './llm';
import { computeRoutine, describeRoutine } from './routine';
import { openLoops } from './training';
import { DAY, fmtLocal, logicalDay } from './time';
import { predictMood } from './ml/mood';

export interface PlanItem {
  id: number;
  day: string;
  title: string;
  source: string;
  ref_id: number;
  at: string;
  status: 'todo' | 'done' | 'skipped' | 'moved';
}

export function planDay(now: number, tz: string) {
  return logicalDay(now, tz);
}

export function getPlan(store: Store, day: string): PlanItem[] {
  return store.all<PlanItem>(
    "SELECT id, day, title, source, ref_id, at, status FROM plan_items WHERE day = ? AND status != 'moved' ORDER BY (at = ''), at, id",
    day,
  );
}

export function addPlanItem(store: Store, day: string, title: string, source = 'user', refId = 0, at = '', now = Date.now()) {
  const clean = title.trim().slice(0, 200);
  if (!clean) return 0;
  const dup = store.first<{ id: number }>("SELECT id FROM plan_items WHERE day = ? AND lower(title) = lower(?) AND status != 'moved'", day, clean);
  if (dup) return dup.id;
  return store.insert(
    'INSERT INTO plan_items (day, title, source, ref_id, at, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    day,
    clean,
    source,
    refId,
    /^\d{1,2}:\d{2}$/.test(at) ? at : '',
    now,
  );
}

export function setPlanStatus(store: Store, id: number, status: PlanItem['status']) {
  store.run('UPDATE plan_items SET status = ? WHERE id = ?', status, id);
}

/** Yesterday's unfinished items move to today (once per day). */
export function carryOver(store: Store, day: string, now: number) {
  if (store.getKV<string>('plan_carry_day', '') === day) return 0;
  store.setKV('plan_carry_day', day);
  const prev = store.all<PlanItem>(
    "SELECT id, day, title, source, ref_id, at, status FROM plan_items WHERE day < ? AND day >= ? AND status = 'todo'",
    day,
    new Date(now - 3 * DAY).toISOString().slice(0, 10),
  );
  for (const p of prev) {
    setPlanStatus(store, p.id, 'moved');
    addPlanItem(store, day, p.title, 'carryover', p.ref_id, '', now);
  }
  return prev.length;
}

export function planStats(store: Store, sinceDay: string) {
  const r = store.first<{ total: number; done: number }>(
    "SELECT COUNT(*) AS total, SUM(CASE WHEN status = 'done' THEN 1 ELSE 0 END) AS done FROM plan_items WHERE day >= ? AND status != 'moved'",
    sinceDay,
  );
  const total = Number(r?.total ?? 0);
  return { total, done: Number(r?.done ?? 0), rate: total ? Math.round((Number(r?.done ?? 0) / total) * 100) : null };
}

/** Build today's plan. Returns the plan; does nothing if FRIDAY already planned today (unless force). */
export async function buildDayPlan(store: Store, env: Env, now: number, tz: string, force = false) {
  const day = planDay(now, tz);
  const carried = carryOver(store, day, now);
  if (!force && store.getKV<string>('plan_built_day', '') === day) return { day, items: getPlan(store, day), focus: store.getKV<string>('plan_focus', ''), carried };

  const goals = store.all<{ id: number; title: string; progress: number; target_date: string }>(
    "SELECT id, title, progress, target_date FROM goals WHERE status = 'active' ORDER BY id LIMIT 8",
  );
  const reviews = store.all<{ id: number; name: string }>('SELECT id, name FROM topics WHERE next_review <= ? ORDER BY next_review LIMIT 6', now + DAY);
  const loops = openLoops(store, 6);
  const reminders = store.all<{ at: number; reason: string }>(
    "SELECT at, reason FROM wakeups WHERE status = 'pending' AND kind = 'checkin' AND reason NOT LIKE '[%' AND at <= ? ORDER BY at LIMIT 8",
    now + DAY,
  );
  const sleep = store.first<{ value: number }>("SELECT value FROM health WHERE metric = 'sleep_session' AND ts >= ? ORDER BY ts DESC LIMIT 1", now - 18 * 3_600_000);
  const mood = store.first<{ mood: number; energy: number }>('SELECT mood, energy FROM mood_log ORDER BY ts DESC LIMIT 1');
  const existing = getPlan(store, day);
  const est = predictMood(store, now, tz);

  type Out = { items?: { title: string; source?: string; ref_id?: number; at?: string }[]; focus?: string };
  let out: Out | null = null;
  try {
    const { message } = await complete(env, {
      tier: 'smart',
      json: true,
      temperature: 0.4,
      maxTokens: 900,
      messages: [
        {
          role: 'system',
          content: `You plan ${env.USER_NAME || 'the user'}'s day like a thoughtful chief of staff. Return ONLY JSON:
{"items":[{"title":"short concrete action","source":"goal|review|loop|friday","ref_id":<id of goal/topic/loop or 0>,"at":"HH:MM or empty"}],"focus":"one sentence: the ONE thing that matters most today"}
3–6 items total including the existing ones (do not repeat them). Concrete and small enough to finish today. Put times only in their free hours.
If they slept badly or mood/energy is low, plan less and lighter.`,
        },
        {
          role: 'user',
          content: [
            `Now: ${fmtLocal(now, tz)}`,
            describeRoutine(computeRoutine(store, tz, now)),
            `Last night's sleep: ${sleep ? `${Math.round((sleep.value / 60) * 10) / 10} h` : 'unknown'}; last mood/energy: ${mood ? `${mood.mood}/5, ${mood.energy || '?'}/5` : 'unknown'}${est.confident ? `; model estimate today: mood ${est.mood}/5, energy ${est.energy}/5` : ''}`,
            `Goals: ${goals.map((g) => `[${g.id}] ${g.title} (${g.progress}%${g.target_date ? `, due ${g.target_date}` : ''})`).join('; ') || 'none'}`,
            `Reviews due: ${reviews.map((r) => `[${r.id}] ${r.name}`).join('; ') || 'none'}`,
            `Open loops: ${loops.map((l) => `[${l.id}] ${l.summary}`).join('; ') || 'none'}`,
            `Reminders today: ${reminders.map((r) => `${fmtLocal(r.at, tz)} ${r.reason}`).join('; ') || 'none'}`,
            `Already on today's plan: ${existing.map((e) => e.title).join('; ') || 'nothing'}`,
          ].join('\n'),
        },
      ],
    });
    out = parseJsonLoose<Out>(message.content);
  } catch (e) {
    console.warn('[plan] LLM failed, using rule-based plan', (e as Error).message);
  }

  if (!out?.items?.length) {
    // Rule-based fallback — FRIDAY can always plan, even with no AI available.
    out = {
      items: [
        ...goals.slice(0, 2).map((g) => ({ title: `Move "${g.title}" forward (30 min)`, source: 'goal', ref_id: g.id })),
        ...reviews.slice(0, 2).map((r) => ({ title: `Review: ${r.name}`, source: 'review', ref_id: r.id })),
        ...loops.slice(0, 2).map((l) => ({ title: l.summary, source: 'loop', ref_id: l.id })),
      ],
      focus: goals[0] ? `Make progress on "${goals[0].title}".` : '',
    };
  }
  for (const it of (out.items ?? []).slice(0, 7)) {
    if (it?.title) addPlanItem(store, day, it.title, it.source ?? 'friday', Number(it.ref_id ?? 0) || 0, it.at ?? '', now);
  }
  store.setKV('plan_built_day', day);
  store.setKV('plan_focus', out.focus ?? '');
  return { day, items: getPlan(store, day), focus: out.focus ?? '', carried };
}
