// Client for FRIDAY's always-on Cloudflare brain (/chat, /events, /health, /outbox, /state, /facts).
// Includes timeouts, transient retry, and an offline SQLite queue (`brain_queue`) for events/health.

import type { SQLiteDatabase } from 'expo-sqlite';
import {
  deleteQueuedBrainPayload,
  enqueueBrainPayload,
  getMemories,
  getPeople,
  getQueuedBrainPayloads,
  getSetting,
  setSetting,
} from './db';
import { getBrainConfig, normalizeBrainUrl, type BrainConfig } from './settings';

export type BrainDeviceAction = {
  type: 'call' | 'open_app' | 'send_whatsapp' | 'go_quiet';
  contact?: string;
  app?: string;
  message?: string;
  mode?: 'phone' | 'whatsapp_voice' | 'whatsapp_video';
  minutes?: number;
};

export type BrainChatResponse = {
  reply: string;
  agent: 'companion' | 'coach' | 'teacher' | 'researcher' | 'health';
  toolsUsed: string[];
  /** Assistant message id — pass to sendFeedback({ target_type: 'chat', target_id }). */
  messageId?: number;
  actions?: BrainDeviceAction[];
};

export type BrainEvent = {
  type: string;
  ts: number;
  data?: Record<string, unknown>;
};

export type BrainHealthSample = {
  metric: string;
  ts: number;
  value: number;
  unit?: string;
  source?: string;
};

export type BrainOutboxItem = {
  id: number;
  ts: number;
  title: string;
  body: string;
  priority: 'low' | 'normal' | 'high' | 'urgent';
  agent: string;
};

export type BrainState = {
  now: string;
  profile: string;
  routine: {
    daysObserved: number;
    confidence: string;
    weekday: { wake: string | null; sleep: string | null };
    weekend: { wake: string | null; sleep: string | null };
    sleepSource: string;
    avgSleepHours: number | null;
  };
  facts: { id: number; text: string; kind: string; importance: number }[];
  goals: { id: number; title: string; progress: number; status: string }[];
  upcoming: { id: number; at: string; kind: string; agent: string; reason: string }[];
  health: Record<string, unknown>;
  lastReflection: number | null;
};

export class BrainError extends Error {
  status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.status = status;
  }
}

async function resolveConfig(override?: { url: string; token: string }): Promise<{ url: string; token: string }> {
  if (override) {
    const url = normalizeBrainUrl(override.url);
    const token = override.token.trim();
    if (!url || !token) throw new BrainError('Brain URL and token are required.');
    return { url, token };
  }
  const cfg: BrainConfig = await getBrainConfig();
  if (!cfg.configured || !cfg.url || !cfg.token) {
    throw new BrainError('Brain is not configured in Settings.');
  }
  return { url: cfg.url, token: cfg.token };
}

async function requestJson<T>(
  path: string,
  opts: {
    method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
    body?: unknown;
    timeoutMs?: number;
    retries?: number;
    signal?: AbortSignal;
    config?: { url: string; token: string };
  } = {},
): Promise<T> {
  const { url, token } = await resolveConfig(opts.config);
  const method = opts.method ?? 'GET';
  const timeoutMs = opts.timeoutMs ?? 12_000;
  const maxRetries = opts.retries ?? 1;

  let lastErr: Error | null = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (opts.signal?.aborted) throw new BrainError('Cancelled.');

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const onParentAbort = () => controller.abort();
    opts.signal?.addEventListener('abort', onParentAbort);

    try {
      const res = await fetch(`${url}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        signal: controller.signal,
      });

      if (!res.ok) {
        const text = (await res.text().catch(() => '')).slice(0, 200);
        let msg = `Brain HTTP ${res.status}`;
        try {
          const parsed = JSON.parse(text) as { error?: string };
          if (parsed.error) msg = parsed.error;
        } catch {}
        const err = new BrainError(msg, res.status);
        // Do not retry 4xx auth/validation errors.
        if (res.status >= 400 && res.status < 500) throw err;
        lastErr = err;
      } else {
        return (await res.json()) as T;
      }
    } catch (e) {
      if (e instanceof BrainError && e.status && e.status >= 400 && e.status < 500) throw e;
      if (opts.signal?.aborted) throw new BrainError('Cancelled.');
      lastErr = (e as Error).name === 'AbortError' ? new BrainError('Brain request timed out.') : (e as Error);
    } finally {
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onParentAbort);
    }

    if (attempt < maxRetries) {
      await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
    }
  }

  throw lastErr ?? new BrainError('Brain request failed.');
}

export async function getState(config?: { url: string; token: string }): Promise<BrainState> {
  return requestJson<BrainState>('/state', { method: 'GET', timeoutMs: 10_000, retries: 1, config });
}

export async function chatWithBrain(
  text: string,
  opts: { voice?: boolean; signal?: AbortSignal } = {},
): Promise<BrainChatResponse> {
  return requestJson<BrainChatResponse>('/chat', {
    method: 'POST',
    body: { text, voice: Boolean(opts.voice) },
    timeoutMs: 30_000,
    retries: 1,
    signal: opts.signal,
  });
}

export async function drainBrainOutbox(): Promise<BrainOutboxItem[]> {
  const res = await requestJson<{ items: BrainOutboxItem[] }>('/outbox', {
    method: 'GET',
    timeoutMs: 10_000,
    retries: 1,
  });
  return res.items ?? [];
}

export async function postEvents(
  db: SQLiteDatabase,
  events: BrainEvent[],
): Promise<{ stored: number; queued: boolean }> {
  if (!events.length) return { stored: 0, queued: false };
  const cfg = await getBrainConfig();
  if (!cfg.configured) return { stored: 0, queued: false };

  let totalStored = 0;
  for (let i = 0; i < events.length; i += 500) {
    const chunk = events.slice(i, i + 500);
    try {
      const res = await requestJson<{ stored: number }>('/events', {
        method: 'POST',
        body: { events: chunk },
        timeoutMs: 12_000,
        retries: 1,
      });
      totalStored += res.stored;
    } catch {
      await enqueueBrainPayload(db, 'events', chunk);
      return { stored: totalStored, queued: true };
    }
  }
  return { stored: totalStored, queued: false };
}

export async function postHealth(
  db: SQLiteDatabase,
  samples: BrainHealthSample[],
): Promise<{ stored: number; alerts: { title: string; priority: string }[]; queued: boolean }> {
  if (!samples.length) return { stored: 0, alerts: [], queued: false };
  const cfg = await getBrainConfig();
  if (!cfg.configured) return { stored: 0, alerts: [], queued: false };

  let totalStored = 0;
  const allAlerts: { title: string; priority: string }[] = [];
  for (let i = 0; i < samples.length; i += 5000) {
    const chunk = samples.slice(i, i + 5000);
    try {
      const res = await requestJson<{ stored: number; alerts: { title: string; priority: string }[] }>('/health', {
        method: 'POST',
        body: { samples: chunk },
        timeoutMs: 15_000,
        retries: 1,
      });
      totalStored += res.stored;
      allAlerts.push(...(res.alerts ?? []));
    } catch {
      await enqueueBrainPayload(db, 'health', chunk);
      return { stored: totalStored, alerts: allAlerts, queued: true };
    }
  }
  return { stored: totalStored, alerts: allAlerts, queued: false };
}

export async function flushBrainQueue(db: SQLiteDatabase): Promise<number> {
  const cfg = await getBrainConfig();
  if (!cfg.configured) return 0;

  const items = await getQueuedBrainPayloads(db, 20);
  let flushed = 0;
  for (const item of items) {
    try {
      const parsed = JSON.parse(item.payload) as unknown[];
      if (item.kind === 'events') {
        await requestJson('/events', { method: 'POST', body: { events: parsed }, timeoutMs: 12_000, retries: 0 });
      } else if (item.kind === 'health') {
        await requestJson('/health', { method: 'POST', body: { samples: parsed }, timeoutMs: 15_000, retries: 0 });
      } else if (item.kind === 'facts') {
        await requestJson('/facts', { method: 'POST', body: { facts: parsed }, timeoutMs: 12_000, retries: 0 });
      }
      await deleteQueuedBrainPayload(db, item.id);
      flushed++;
    } catch (e) {
      if (e instanceof BrainError && e.status && e.status >= 400 && e.status < 500) {
        // Drop malformed payload that server permanently rejects.
        await deleteQueuedBrainPayload(db, item.id);
        continue;
      }
      break;
    }
  }
  return flushed;
}

export async function migrateLocalMemoriesToBrain(
  db: SQLiteDatabase,
  opts: { force?: boolean } = {},
): Promise<{ stored: number; alreadyDone: boolean }> {
  const cfg = await getBrainConfig();
  if (!cfg.configured) throw new BrainError('Configure FRIDAY Brain first.');

  if (!opts.force) {
    const done = await getSetting(db, 'brain_migrated');
    if (done === 'true') return { stored: 0, alreadyDone: true };
  }

  const [memories, people] = await Promise.all([getMemories(db), getPeople(db)]);
  const facts: { text: string; kind: string; importance: number }[] = [];

  for (const m of memories) {
    if (m.fact.trim()) facts.push({ text: m.fact.trim(), kind: 'fact', importance: 3 });
  }
  for (const p of people) {
    const parts = [
      p.name,
      p.relationship ? `(${p.relationship})` : '',
      p.phone ? `phone: ${p.phone}` : '',
      p.reply_tone ? `reply tone: ${p.reply_tone}` : '',
      p.notes ? `notes: ${p.notes}` : '',
    ]
      .filter(Boolean)
      .join(' ');
    if (parts.trim()) {
      facts.push({
        text: parts.trim(),
        kind: 'person',
        importance: p.priority === 'vip' ? 5 : p.priority === 'low' ? 2 : 4,
      });
    }
  }

  if (!facts.length) {
    await setSetting(db, 'brain_migrated', 'true');
    return { stored: 0, alreadyDone: false };
  }

  let stored = 0;
  for (let i = 0; i < facts.length; i += 200) {
    const chunk = facts.slice(i, i + 200);
    const res = await requestJson<{ stored: number }>('/facts', {
      method: 'POST',
      body: { facts: chunk },
      timeoutMs: 15_000,
      retries: 1,
    });
    stored += res.stored;
  }

  await setSetting(db, 'brain_migrated', 'true');
  return { stored, alreadyDone: false };
}

/* ------------------------------ Mind & training (Phase F) ------------------------------ */

export type MindQuestion = { id: number; question: string; why: string; topic: string };
export type MindLoop = { id: number; ts: number; kind: string; summary: string; person: string; due: string | null };
export type MindObservation = { id: number; ts: number; source: string; summary: string; importance: number; status: string; when: string };
export type MindMessage = { id: number; ts: number; title: string; body: string; agent: string; when: string };
export type MindActivity = { id: number; ts: number; kind: string; summary: string; when: string };
export type MindPlanned = { id: number; at: string; kind: string; agent: string; what: string };
export type MindRule = { id: number; text: string; fired: number };

export type BrainMind = {
  greeting: string;
  mood?: { loggedToday: boolean; estimate: MoodEstimate };
  interview?: { status: 'not_started' | 'in_progress' | 'paused' | 'done'; topic: string; progress: { index: number; total: number }; saved: number };
  now: string;
  status: 'idle' | 'working';
  working: { id: number; agent: string; what: string; taskId?: number }[];
  needsYou: { questions: MindQuestion[]; loops: MindLoop[]; approvals?: { id: number; kind: string; title: string; reason: string }[] };
  today?: { day: string; focus: string; items: PlanItem[]; week: { total: number; done: number; rate: number | null } };
  noticed: MindObservation[];
  doneForYou: {
    tasks?: { id: number; kind: string; title: string; result: string; noteId: number; when: string }[];
    messages: MindMessage[];
    notes: { id: number; ts: number; title: string; when: string }[];
    activity: MindActivity[];
    lastDay: { day: string; summary: string } | null;
  };
  planned: MindPlanned[];
  goals: { id: number; title: string; progress: number; target_date: string }[];
  learned: {
    facts: number;
    rules: MindRule[];
    correctionsThisWeek: number;
    thumbsUpThisWeek: number;
    thumbsDownThisWeek: number;
    approvalRate: number | null;
    questionsAnswered: number;
    openQuestions: number;
    routineConfidence: string;
    playbook: string;
    autonomy?: Record<string, AutonomyLevel>;
    /** FRIDAY's own ML models (no LLM): they learn from your feedback and behaviour. */
    models?: {
      importance: { examples: number; labelled: number; learnedFrom: number; accuracy: number; mode: 'learning' | 'active' };
      router: { learnedFrom: number; accuracy: number; mode: 'learning' | 'active' };
      timing: { hour: number; mean: number; trials: number }[];
      people: { person: string; tier: string; engagement: number; contacts: number }[];
      report?: { week: { n: number; accuracy: number | null; precision: number | null; recall: number | null } } | null;
    };
  };
};

export type FeedbackTarget = 'chat' | 'observation' | 'outbox' | 'rule' | 'note';

export async function getMind(): Promise<BrainMind> {
  return requestJson<BrainMind>('/mind', { method: 'GET', timeoutMs: 12_000, retries: 1 });
}

/** 👍 (1) / 👎 (-1) / correction text on anything FRIDAY produced. Returns what she changed. */
export async function sendFeedback(input: {
  target_type: FeedbackTarget;
  target_id: number;
  rating: -1 | 0 | 1;
  correction?: string;
}): Promise<{ id: number; applied: string }> {
  return requestJson('/feedback', { method: 'POST', body: input, timeoutMs: 30_000, retries: 0 });
}

export async function answerBrainQuestion(id: number, answer: string): Promise<{ ok: boolean }> {
  return requestJson(`/questions/${id}/answer`, { method: 'POST', body: { answer }, timeoutMs: 12_000, retries: 0 });
}

export async function dismissObservation(id: number): Promise<{ ok: boolean }> {
  return requestJson(`/observations/${id}/dismiss`, { method: 'POST', timeoutMs: 10_000, retries: 0 });
}

export async function closeLoop(id: number, dropped = false): Promise<{ ok: boolean }> {
  return requestJson(`/loops/${id}/${dropped ? 'drop' : 'close'}`, { method: 'POST', timeoutMs: 10_000, retries: 0 });
}

export async function savePlaybook(playbook: string): Promise<{ playbook: string }> {
  return requestJson('/playbook', { method: 'PUT', body: { playbook }, timeoutMs: 12_000, retries: 0 });
}

export async function deleteRule(id: number): Promise<{ ok: boolean }> {
  return requestJson(`/rules/${id}`, { method: 'DELETE', timeoutMs: 10_000, retries: 0 });
}

/* ------------------------------ onboarding interview ------------------------------ */

export type InterviewView = {
  status: 'not_started' | 'in_progress' | 'paused' | 'done';
  topic: string;
  progress: { index: number; total: number };
  question: string;
  saved: number;
  reply?: string;
};

export async function getInterview(): Promise<InterviewView> {
  return requestJson('/interview', { method: 'GET', timeoutMs: 10_000, retries: 1 });
}

export async function interviewAction(
  action: 'start' | 'answer' | 'skip' | 'pause' | 'restart',
  text = '',
): Promise<InterviewView> {
  return requestJson('/interview', { method: 'POST', body: { action, text }, timeoutMs: 45_000, retries: 0 });
}

/* ------------------------------ tasks, plan, autonomy (step 3) ------------------------------ */

export type PlanItem = { id: number; day: string; title: string; source: string; ref_id: number; at: string; status: 'todo' | 'done' | 'skipped' | 'moved' };
export type TaskKind = 'research' | 'quiz_prep' | 'plan_day' | 'draft_replies' | 'weekly_report' | 'custom';
export type AutonomyLevel = 'do' | 'ask_first' | 'never';

export async function setPlanItem(id: number, status: 'done' | 'skip' | 'todo'): Promise<{ ok: boolean }> {
  return requestJson(`/plan/${id}/${status}`, { method: 'POST', timeoutMs: 10_000, retries: 0 });
}

export async function addPlanItem(title: string, at = ''): Promise<{ id: number }> {
  return requestJson('/plan', { method: 'POST', body: { title, at }, timeoutMs: 10_000, retries: 0 });
}

export async function replanToday(): Promise<{ focus: string; items: PlanItem[] }> {
  return requestJson('/plan', { method: 'POST', body: { replan: true }, timeoutMs: 45_000, retries: 0 });
}

export async function startTask(kind: TaskKind, title: string, input: Record<string, unknown> = {}): Promise<{ id: number; status: string; error?: string }> {
  return requestJson('/tasks', { method: 'POST', body: { kind, title, input }, timeoutMs: 12_000, retries: 0 });
}

export async function approveTask(id: number): Promise<{ ok: boolean }> {
  return requestJson(`/tasks/${id}/approve`, { method: 'POST', timeoutMs: 10_000, retries: 0 });
}

export async function cancelTask(id: number): Promise<{ ok: boolean }> {
  return requestJson(`/tasks/${id}/cancel`, { method: 'POST', timeoutMs: 10_000, retries: 0 });
}

export async function setAutonomyLevel(cls: string, level: AutonomyLevel): Promise<{ ok: boolean; error?: string }> {
  return requestJson('/autonomy', { method: 'PUT', body: { class: cls, level }, timeoutMs: 10_000, retries: 0 });
}

/* ------------------------------ mood & models (step 4) ------------------------------ */

export type MoodEstimate = { mood: number; energy: number; confident: boolean; learnedFrom: number; avgError: number };

export async function logMood(mood: number, energy = 0, note = ''): Promise<{ id: number; prediction: MoodEstimate }> {
  return requestJson('/mood', { method: 'POST', body: { mood, energy, note }, timeoutMs: 10_000, retries: 0 });
}

export async function retrainImportanceModel(): Promise<{ ok: boolean; examples: number; accuracy: number }> {
  return requestJson('/models/importance/retrain', { method: 'POST', timeoutMs: 30_000, retries: 0 });
}

export async function resetModel(name: 'importance' | 'router' | 'timing' | 'mood' | 'energy'): Promise<{ ok: boolean }> {
  return requestJson(`/models/${name}/reset`, { method: 'POST', timeoutMs: 10_000, retries: 0 });
}
