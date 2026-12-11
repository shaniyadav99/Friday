// Task engine (F5) — FRIDAY works on her own.
// One step per Durable Object alarm (keeps every invocation small), chained until done.
// Kinds: research (multi-step: plan → search+read per query → synthesize → note), quiz_prep, plan_day,
//        draft_replies, weekly_report, custom.

import type { AgentName, Env } from './types';
import type { Store } from './store';
import type { ToolContext } from './tools';
import { classForTask, levelFor } from './autonomy';
import { complete, parseJsonLoose } from './llm';
import { recall } from './memory';
import { readPage, webSearch } from './search';
import { buildDayPlan, planStats } from './plan';
import { getPlaybook, logActivity, openLoops } from './training';
import { DAY } from './time';

export const TASK_KINDS = ['research', 'quiz_prep', 'plan_day', 'draft_replies', 'weekly_report', 'custom'] as const;
export type TaskKind = (typeof TASK_KINDS)[number];

export interface Task {
  id: number;
  created_at: number;
  updated_at: number;
  kind: TaskKind;
  title: string;
  agent: AgentName;
  status: 'queued' | 'running' | 'needs_user' | 'done' | 'failed' | 'cancelled';
  origin: string;
  reason: string;
  input: string;
  state: string;
  step: number;
  result: string;
  note_id: number;
  error: string;
}

export interface TaskHooks {
  schedule: ToolContext['schedule'];
  notify: (title: string, body: string) => Promise<void>;
  observe: (summary: string, importance: number) => void;
}

const AGENT_FOR: Record<TaskKind, AgentName> = {
  research: 'researcher',
  quiz_prep: 'teacher',
  plan_day: 'coach',
  draft_replies: 'companion',
  weekly_report: 'coach',
  custom: 'companion',
};

export function createTask(
  store: Store,
  hooks: Pick<TaskHooks, 'schedule'>,
  t: { kind: string; title: string; input?: Record<string, unknown>; origin?: string; reason?: string; agent?: AgentName },
  now = Date.now(),
): { id: number; status: string; error?: string } {
  const kind = (TASK_KINDS as readonly string[]).includes(t.kind) ? (t.kind as TaskKind) : 'custom';
  const level = levelFor(store, classForTask(kind));
  if (level === 'never') return { id: 0, status: 'blocked', error: `You told me never to do "${classForTask(kind)}" on my own.` };
  // Avoid duplicates of the same kind+title still in flight.
  const dup = store.first<{ id: number; status: string }>(
    "SELECT id, status FROM tasks WHERE kind = ? AND lower(title) = lower(?) AND status IN ('queued','running','needs_user')",
    kind,
    t.title,
  );
  if (dup) return dup;
  const status = level === 'ask_first' && (t.origin ?? 'user') !== 'user' ? 'needs_user' : 'queued';
  const id = store.insert(
    'INSERT INTO tasks (created_at, updated_at, kind, title, agent, status, origin, reason, input) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    now,
    now,
    kind,
    t.title.slice(0, 200),
    t.agent ?? AGENT_FOR[kind],
    status,
    t.origin ?? 'user',
    (t.reason ?? '').slice(0, 300),
    JSON.stringify(t.input ?? {}),
  );
  if (status === 'queued') hooks.schedule(now + 2_000, 'task', t.agent ?? AGENT_FOR[kind], String(id));
  return { id, status };
}

export function approveTask(store: Store, hooks: Pick<TaskHooks, 'schedule'>, id: number, now = Date.now()) {
  const t = store.first<Task>('SELECT * FROM tasks WHERE id = ?', id);
  if (!t || t.status !== 'needs_user') return { ok: false, error: 'Nothing to approve.' };
  store.run("UPDATE tasks SET status = 'queued', updated_at = ? WHERE id = ?", now, id);
  hooks.schedule(now + 1_000, 'task', t.agent, String(id));
  return { ok: true };
}

export function cancelTask(store: Store, id: number) {
  store.run("UPDATE tasks SET status = 'cancelled', updated_at = ? WHERE id = ? AND status IN ('queued','running','needs_user')", Date.now(), id);
  store.run("UPDATE wakeups SET status = 'cancelled' WHERE kind = 'task' AND reason = ? AND status = 'pending'", String(id));
  return { ok: true };
}

export function listTasks(store: Store, limit = 20) {
  return store.all<Pick<Task, 'id' | 'kind' | 'title' | 'status' | 'origin' | 'reason' | 'result' | 'note_id' | 'updated_at' | 'error'>>(
    'SELECT id, kind, title, status, origin, reason, substr(result, 1, 1500) AS result, note_id, updated_at, error FROM tasks ORDER BY updated_at DESC LIMIT ?',
    limit,
  );
}

/* ------------------------------ step runners ------------------------------ */

type StepOut = { done: boolean; state?: Record<string, unknown>; result?: string; noteId?: number; announce?: string };

async function researchStep(env: Env, t: Task, state: Record<string, unknown>): Promise<StepOut> {
  const input = JSON.parse(t.input || '{}') as { question?: string };
  const question = input.question || t.title;
  const queries = (state.queries as string[] | undefined) ?? null;
  const findings = (state.findings as string[] | undefined) ?? [];

  if (!queries) {
    const { message } = await complete(env, {
      tier: 'smart',
      json: true,
      temperature: 0.3,
      maxTokens: 400,
      messages: [
        { role: 'system', content: 'Plan web research. Return ONLY JSON {"queries":["3-4 distinct English search queries covering different angles"]}' },
        { role: 'user', content: question },
      ],
    });
    const q = parseJsonLoose<{ queries?: string[] }>(message.content)?.queries?.filter(Boolean).slice(0, 4) ?? [question];
    return { done: false, state: { queries: q.length ? q : [question], findings: [], i: 0 } };
  }

  const i = Number(state.i ?? 0);
  if (i < queries.length) {
    const results = await webSearch(env, queries[i]);
    const top = results.slice(0, 2);
    const pages = await Promise.all(top.map((r) => readPage(r.url, 6_000).catch(() => ({ ok: false }) as const)));
    const material = [
      ...results.slice(0, 5).map((r) => `- ${r.title} (${r.url}): ${r.snippet}`),
      ...pages.map((p, k) => (p.ok && 'text' in p ? `\n[${top[k].url}]\n${String(p.text).slice(0, 5_000)}` : '')),
    ].join('\n');
    const { message } = await complete(env, {
      tier: 'long',
      temperature: 0.2,
      maxTokens: 700,
      messages: [
        { role: 'system', content: 'Extract only facts relevant to the research question, as short bullets, each ending with its source URL in parentheses. Say "nothing relevant" if so.' },
        { role: 'user', content: `Research question: ${question}\nSearch: ${queries[i]}\n\nMaterial:\n${material.slice(0, 18_000)}` },
      ],
    });
    return { done: false, state: { ...state, i: i + 1, findings: [...findings, `### ${queries[i]}\n${message.content ?? ''}`] } };
  }

  const { message } = await complete(env, {
    tier: 'long',
    temperature: 0.3,
    maxTokens: 1500,
    timeoutMs: 90_000,
    messages: [
      {
        role: 'system',
        content:
          'Write a research report: start with a 2–3 sentence answer, then key findings as bullets, then what is uncertain or disputed, then a Sources list. Use only the findings given; keep source URLs.',
      },
      { role: 'user', content: `Question: ${question}\n\nFindings:\n${findings.join('\n\n').slice(0, 30_000)}` },
    ],
  });
  const report = (message.content ?? '').trim();
  const sources = [...new Set((findings.join(' ').match(/https?:\/\/[^\s)]+/g) ?? []))].slice(0, 12).join(', ');
  return { done: true, result: report, announce: `Research ready: ${t.title}`, state: { ...state, sources } };
}

async function quizStep(store: Store, env: Env, t: Task, now: number): Promise<StepOut> {
  const input = JSON.parse(t.input || '{}') as { topic?: string };
  const topics = input.topic
    ? [{ name: input.topic, notes: '' }]
    : store.all<{ name: string; notes: string }>('SELECT name, notes FROM topics WHERE next_review <= ? ORDER BY next_review LIMIT 5', now + DAY);
  if (!topics.length) return { done: true, result: 'No topics due for review — add topics by learning with me.' };
  const { message } = await complete(env, {
    tier: 'smart',
    json: true,
    temperature: 0.5,
    maxTokens: 1200,
    messages: [
      {
        role: 'system',
        content:
          'Create a short spaced-repetition quiz. For coding/DSA ask about approach and reasoning, never ask them to write full code. ' +
          'Return ONLY JSON {"questions":[{"topic":"...","q":"question","hint":"a nudge, not the answer","answer":"short model answer"}]} with 5 questions, weakest topics first.',
      },
      { role: 'user', content: topics.map((x) => `- ${x.name}${x.notes ? ` (notes: ${x.notes.slice(0, 300)})` : ''}`).join('\n') },
    ],
  });
  const quiz = parseJsonLoose<{ questions?: unknown[] }>(message.content)?.questions ?? [];
  return { done: true, result: JSON.stringify({ questions: quiz }), announce: `Today's quiz is ready (${quiz.length} questions).` };
}

async function draftsStep(store: Store, env: Env, now: number): Promise<StepOut> {
  const loops = openLoops(store, 10).filter((l) => l.kind === 'waiting_reply' && l.person);
  if (!loops.length) return { done: true, result: JSON.stringify({ drafts: [] }) };
  const style = recall(store, 'reply style tone writes messages', 8, now).map((f) => f.text);
  // Their real replies (synced from the phone as reply_sent events) — the reply-style model's training data.
  const sent = store
    .all<{ data: string }>("SELECT data FROM events WHERE type = 'reply_sent' ORDER BY ts DESC LIMIT 300")
    .map((r) => {
      try {
        return JSON.parse(r.data) as { name?: string; incoming?: string; reply?: string };
      } catch {
        return {};
      }
    })
    .filter((d) => d.reply);
  const examplesFor = (person: string) =>
    sent
      .filter((d) => String(d.name ?? '').toLowerCase().includes(person.toLowerCase()))
      .slice(0, 4)
      .concat(sent.slice(0, 3))
      .slice(0, 6)
      .map((d) => `They: "${d.incoming ?? ''}" → you: "${d.reply}"`);
  const { message } = await complete(env, {
    tier: 'smart',
    json: true,
    temperature: 0.5,
    maxTokens: 900,
    messages: [
      {
        role: 'system',
        content:
          'Draft short replies the user can send themselves, in their own style (match language, length, tone). Never commit them to anything new. ' +
          'Return ONLY JSON {"drafts":[{"loop_id":n,"person":"...","draft":"..."}]}',
      },
      {
        role: 'user',
        content: `How they write: ${style.join('; ') || 'casual, short'}\nPlaybook:\n${getPlaybook(store)}\n\nPending:\n${loops
          .map((l) => `[${l.id}] ${l.person}: ${l.summary}\n  Their real past replies:\n  ${examplesFor(l.person).join('\n  ') || '(none yet)'}`)
          .join('\n')}`,
      },
    ],
  });
  const drafts = parseJsonLoose<{ drafts?: unknown[] }>(message.content)?.drafts ?? [];
  return { done: true, result: JSON.stringify({ drafts }), announce: drafts.length ? `${drafts.length} reply drafts ready — review and send.` : undefined };
}

async function weeklyStep(store: Store, env: Env, now: number): Promise<StepOut> {
  const since = new Date(now - 7 * DAY).toISOString().slice(0, 10);
  const goals = store.all<{ title: string; progress: number }>("SELECT title, progress FROM goals WHERE status = 'active'");
  const logs = store.all<{ note: string }>('SELECT note FROM goal_logs WHERE ts >= ? ORDER BY ts LIMIT 40', now - 7 * DAY);
  const moods = store.all<{ day: string; mood: number; energy: number }>('SELECT day, mood, energy FROM mood_log WHERE ts >= ? ORDER BY ts', now - 7 * DAY);
  const episodes = store.all<{ day: string; summary: string }>('SELECT day, summary FROM episodes WHERE day >= ? ORDER BY day', since);
  const sleep = store.first<{ avg: number | null }>("SELECT AVG(value) AS avg FROM health WHERE metric = 'sleep_session' AND ts >= ?", now - 7 * DAY);
  const plan = planStats(store, since);
  const { message } = await complete(env, {
    tier: 'long',
    temperature: 0.4,
    maxTokens: 900,
    messages: [
      {
        role: 'system',
        content:
          'You are an honest coach writing a weekly report: wins, what slipped and why, patterns (sleep/mood vs productivity), and 3 concrete changes for next week. Short, specific, kind but direct.',
      },
      {
        role: 'user',
        content: [
          `Plan completion: ${plan.done}/${plan.total}${plan.rate != null ? ` (${plan.rate}%)` : ''}`,
          `Goals: ${goals.map((g) => `${g.title} ${g.progress}%`).join('; ') || 'none'}`,
          `Goal notes: ${logs.map((l) => l.note).join('; ') || 'none'}`,
          `Mood/energy: ${moods.map((m) => `${m.day} ${m.mood}/${m.energy || '?'}`).join(', ') || 'none'}`,
          `Average sleep: ${sleep?.avg ? `${Math.round((Number(sleep.avg) / 60) * 10) / 10} h` : 'unknown'}`,
          `Days:\n${episodes.map((e) => `- ${e.day}: ${e.summary}`).join('\n') || 'none'}`,
        ].join('\n'),
      },
    ],
  });
  return { done: true, result: (message.content ?? '').trim(), announce: 'Your weekly report is ready.' };
}

/** Run one step of a task. Called from the alarm loop. */
export async function runTaskStep(store: Store, env: Env, ctx: ToolContext, hooks: TaskHooks, id: number, runAgentFn: (agent: AgentName, text: string) => Promise<string>) {
  const now = Date.now();
  const t = store.first<Task>('SELECT * FROM tasks WHERE id = ?', id);
  if (!t || !['queued', 'running'].includes(t.status)) return;
  store.run("UPDATE tasks SET status = 'running', updated_at = ? WHERE id = ?", now, id);
  const state = JSON.parse(t.state || '{}') as Record<string, unknown>;

  let out: StepOut;
  try {
    switch (t.kind) {
      case 'research':
        out = await researchStep(env, t, state);
        break;
      case 'quiz_prep':
        out = await quizStep(store, env, t, now);
        break;
      case 'plan_day': {
        const p = await buildDayPlan(store, env, now, ctx.tz, true);
        out = { done: true, result: JSON.stringify({ focus: p.focus, items: p.items.map((i) => i.title) }), announce: undefined };
        break;
      }
      case 'draft_replies':
        out = await draftsStep(store, env, now);
        break;
      case 'weekly_report':
        out = await weeklyStep(store, env, now);
        break;
      default: {
        const input = JSON.parse(t.input || '{}') as { instruction?: string };
        const text = await runAgentFn(t.agent, `(Internal task you are doing on your own: ${input.instruction || t.title}. Do it fully with your tools, then report the result in a few lines.)`);
        out = { done: true, result: text };
      }
    }
  } catch (e) {
    const retries = Number(state.retries ?? 0);
    if (retries < 2) {
      store.run('UPDATE tasks SET state = ?, updated_at = ? WHERE id = ?', JSON.stringify({ ...state, retries: retries + 1 }), now, id);
      hooks.schedule(now + 10 * 60_000, 'task', t.agent, String(id));
    } else {
      store.run("UPDATE tasks SET status = 'failed', error = ?, updated_at = ? WHERE id = ?", (e as Error).message.slice(0, 500), now, id);
      logActivity(store, 'task', `Task failed: ${t.title} (${(e as Error).message.slice(0, 120)})`, now);
    }
    return;
  }

  if (!out.done) {
    store.run('UPDATE tasks SET state = ?, step = step + 1, updated_at = ? WHERE id = ?', JSON.stringify(out.state ?? state), now, id);
    hooks.schedule(now + 2_000, 'task', t.agent, String(id));
    return;
  }

  let noteId = 0;
  if (t.kind === 'research' || t.kind === 'weekly_report') {
    noteId = store.insert(
      'INSERT INTO notes (ts, title, body, sources) VALUES (?, ?, ?, ?)',
      now,
      t.kind === 'weekly_report' ? `Weekly report — ${new Date(now).toISOString().slice(0, 10)}` : t.title,
      out.result ?? '',
      String((out.state as { sources?: string } | undefined)?.sources ?? ''),
    );
  }
  store.run(
    "UPDATE tasks SET status = 'done', result = ?, note_id = ?, state = ?, step = step + 1, updated_at = ? WHERE id = ?",
    (out.result ?? '').slice(0, 20_000),
    noteId,
    JSON.stringify(out.state ?? state),
    now,
    id,
  );
  logActivity(store, 'task', `Did on my own: ${t.title}${t.reason ? ` — because ${t.reason}` : ''}`, now);
  if (out.announce) {
    hooks.observe(out.announce, 3);
    await hooks.notify('FRIDAY', out.announce);
  }
}
