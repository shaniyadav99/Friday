// Autonomy policy — what FRIDAY may do on her own.
// Internal work (research, notes, plans, quizzes, reminders, check-ins, drafts) defaults to "do".
// Anything that reaches other people (messages, replies, calls, posts) is at most "ask_first".
// Payments / banking are always "never". Only the user can change levels (via chat read-back or PUT /autonomy).

import type { Store } from './store';
import { logActivity } from './training';

export type Level = 'do' | 'ask_first' | 'never';

export const INTERNAL = ['research', 'notes', 'plans', 'quizzes', 'reminders', 'checkins', 'drafts', 'reports'] as const;
export const OUTWARD = ['message', 'reply', 'call', 'open_app', 'post'] as const;
export const FORBIDDEN = ['payment'] as const;
export type ActionClass = (typeof INTERNAL)[number] | (typeof OUTWARD)[number] | (typeof FORBIDDEN)[number];

const DEFAULTS: Record<ActionClass, Level> = {
  research: 'do',
  notes: 'do',
  plans: 'do',
  quizzes: 'do',
  reminders: 'do',
  checkins: 'do',
  drafts: 'do',
  reports: 'do',
  message: 'ask_first',
  reply: 'ask_first',
  call: 'ask_first',
  open_app: 'ask_first',
  post: 'ask_first',
  payment: 'never',
};

export function getAutonomy(store: Store): Record<ActionClass, Level> {
  const saved = store.getKV<Partial<Record<ActionClass, Level>>>('autonomy', {});
  const out = { ...DEFAULTS };
  for (const k of Object.keys(out) as ActionClass[]) if (saved[k]) out[k] = saved[k]!;
  out.payment = 'never';
  for (const k of OUTWARD) if (out[k] === 'do') out[k] = 'ask_first';
  return out;
}

export function levelFor(store: Store, cls: ActionClass): Level {
  return getAutonomy(store)[cls] ?? 'ask_first';
}

/** Returns an error string if the change is not allowed. */
export function setAutonomy(store: Store, cls: string, level: string, now = Date.now()): string | null {
  if (!(cls in DEFAULTS)) return `Unknown action class "${cls}". Known: ${Object.keys(DEFAULTS).join(', ')}`;
  if (!['do', 'ask_first', 'never'].includes(level)) return 'level must be do | ask_first | never';
  if (cls === 'payment' && level !== 'never') return 'Payments are always "never".';
  if ((OUTWARD as readonly string[]).includes(cls) && level === 'do') return 'Actions that reach other people always need your confirmation (ask_first or never).';
  const saved = store.getKV<Record<string, Level>>('autonomy', {});
  saved[cls] = level as Level;
  store.setKV('autonomy', saved);
  logActivity(store, 'trained', `Autonomy: "${cls}" is now ${level.replace('_', ' ')}.`, now);
  return null;
}

/** Which class a task kind belongs to. */
export function classForTask(kind: string): ActionClass {
  switch (kind) {
    case 'research':
      return 'research';
    case 'quiz_prep':
      return 'quizzes';
    case 'plan_day':
      return 'plans';
    case 'draft_replies':
      return 'drafts';
    case 'weekly_report':
      return 'reports';
    default:
      return 'notes';
  }
}

export function classForDeviceAction(type: string): ActionClass {
  return type === 'send_whatsapp' ? 'message' : type === 'call' ? 'call' : type === 'open_app' ? 'open_app' : 'reminders';
}
