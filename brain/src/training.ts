// Training — how Shani teaches FRIDAY like a new colleague.
//   rules      "whenever X, do Y" (structured, deterministic matching)
//   playbook   living "how to work with Shani" document, in every prompt
//   feedback   👍/👎/corrections on anything she produced → turned into facts / rules / playbook edits
//   questions  things she wants to learn instead of guessing
//   open loops promises, people waiting on a reply, follow-ups

import type { AgentName, Env, PhoneEvent } from './types';
import type { Store } from './store';
import { complete, parseJsonLoose } from './llm';
import { addFact, forgetFact, recall } from './memory';
import { localParts, nextLocalTime } from './time';

/* ------------------------------ activity log ------------------------------ */

export function logActivity(store: Store, kind: string, summary: string, now = Date.now()) {
  store.run('INSERT INTO activity_log (ts, kind, summary) VALUES (?, ?, ?)', now, kind, summary.slice(0, 500));
}

/* ------------------------------ playbook ------------------------------ */

export const DEFAULT_PLAYBOOK = `## Priorities
(learning)
## How to talk to me
(learning)
## Do
(learning)
## Don't
(learning)
## People
(learning)
## Work & learning style
(learning)`;

export function getPlaybook(store: Store) {
  return store.getKV<string>('playbook', DEFAULT_PLAYBOOK);
}

export function setPlaybook(store: Store, text: string) {
  store.setKV('playbook', text.trim().slice(0, 4000));
}

/** Add a bullet under a section (creates the section if missing). */
export function addToPlaybook(store: Store, section: string, bullet: string) {
  const clean = bullet.trim().replace(/^[-•]\s*/, '');
  if (!clean) return getPlaybook(store);
  const lines = getPlaybook(store).split('\n');
  const header = `## ${section.trim()}`;
  let idx = lines.findIndex((l) => l.trim().toLowerCase() === header.toLowerCase());
  if (idx === -1) {
    lines.push(header);
    idx = lines.length - 1;
  }
  // Drop the "(learning)" placeholder under this section.
  if (lines[idx + 1]?.trim() === '(learning)') lines.splice(idx + 1, 1);
  let insertAt = idx + 1;
  while (insertAt < lines.length && !lines[insertAt].startsWith('## ')) insertAt++;
  lines.splice(insertAt, 0, `- ${clean}`);
  const text = lines.join('\n');
  setPlaybook(store, text);
  return text;
}

export function removeFromPlaybook(store: Store, contains: string) {
  const needle = contains.trim().toLowerCase();
  if (!needle) return getPlaybook(store);
  const text = getPlaybook(store)
    .split('\n')
    .filter((l) => !(l.startsWith('- ') && l.toLowerCase().includes(needle)))
    .join('\n');
  setPlaybook(store, text);
  return text;
}

/* ------------------------------ rules ------------------------------ */

export interface RuleTrigger {
  type: 'event' | 'time' | 'health' | 'routine';
  // event
  event_type?: string; // notification | call | app_open | ...
  app?: string; // substring of data.app / package
  person?: string; // substring of data.name / data.title / data.sender
  direction?: string; // call direction
  text_contains?: string;
  // time
  local_time?: string; // HH:MM
  days?: number[]; // 0=Sun..6=Sat; empty = every day
  // health
  metric?: string;
  op?: '<' | '>';
  value?: number;
  // routine
  moment?: 'first_unlock';
}

export interface RuleAction {
  type: 'notify' | 'remind' | 'start_task' | 'ignore';
  message?: string; // what to tell the user
  agent?: AgentName; // for start_task
  urgent?: boolean; // allowed to break quiet hours
}

export interface Rule {
  id: number;
  text: string;
  trigger: RuleTrigger;
  action: RuleAction;
  enabled: number;
  fired_count: number;
  last_fired_at: number;
}

const safeParse = <T>(s: string, fallback: T): T => {
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
};

export function listRules(store: Store, onlyEnabled = true): Rule[] {
  return store
    .all<{ id: number; text: string; trigger_json: string; action_json: string; enabled: number; fired_count: number; last_fired_at: number }>(
      onlyEnabled ? 'SELECT * FROM rules WHERE enabled = 1 ORDER BY id' : 'SELECT * FROM rules ORDER BY id',
    )
    .map((r) => ({
      id: r.id,
      text: r.text,
      trigger: safeParse<RuleTrigger>(r.trigger_json, { type: 'event' }),
      action: safeParse<RuleAction>(r.action_json, { type: 'notify' }),
      enabled: r.enabled,
      fired_count: r.fired_count,
      last_fired_at: r.last_fired_at,
    }));
}

export function validateRule(trigger: RuleTrigger, action: RuleAction): string | null {
  if (!['event', 'time', 'health', 'routine'].includes(trigger?.type)) return 'trigger.type must be event | time | health | routine';
  if (!['notify', 'remind', 'start_task', 'ignore'].includes(action?.type)) return 'action.type must be notify | remind | start_task | ignore';
  if (trigger.type === 'time' && !/^\d{1,2}:\d{2}$/.test(trigger.local_time ?? '')) return 'time trigger needs local_time HH:MM';
  if (trigger.type === 'health' && (!trigger.metric || !trigger.op || !Number.isFinite(trigger.value))) return 'health trigger needs metric, op, value';
  if (trigger.type === 'event' && !trigger.event_type && !trigger.app && !trigger.person && !trigger.text_contains) return 'event trigger needs at least one filter';
  return null;
}

export function saveRule(store: Store, text: string, trigger: RuleTrigger, action: RuleAction, now = Date.now()) {
  return store.insert(
    'INSERT INTO rules (text, trigger_json, action_json, created_at) VALUES (?, ?, ?, ?)',
    text.trim(),
    JSON.stringify(trigger),
    JSON.stringify(action),
    now,
  );
}

export function disableRule(store: Store, id: number) {
  store.run('UPDATE rules SET enabled = 0 WHERE id = ?', id);
}

/** Next time a time-rule should fire (respects `days`). */
export function nextRuleTime(trigger: RuleTrigger, tz: string, now: number) {
  let t = nextLocalTime(trigger.local_time ?? '09:00', tz, now);
  const days = trigger.days?.filter((d) => d >= 0 && d <= 6) ?? [];
  for (let i = 0; days.length && i < 7 && !days.includes(localParts(t, tz).dow); i++) t = nextLocalTime(trigger.local_time ?? '09:00', tz, t);
  return t;
}

const lc = (v: unknown) => (typeof v === 'string' ? v.toLowerCase() : '');

export function eventMatches(t: RuleTrigger, e: PhoneEvent) {
  if (t.type !== 'event') return false;
  const d = e.data ?? {};
  if (t.event_type && lc(t.event_type) !== lc(e.type)) return false;
  if (t.app && !(lc(d.app).includes(lc(t.app)) || lc(d.appLabel).includes(lc(t.app)))) return false;
  if (t.direction && lc(d.direction) !== lc(t.direction)) return false;
  if (t.person) {
    const who = [d.name, d.title, d.sender, d.conversation, d.number].map(lc).join(' | ');
    if (!who.includes(lc(t.person))) return false;
  }
  if (t.text_contains) {
    const text = [d.title, d.text].map(lc).join(' ');
    if (!text.includes(lc(t.text_contains))) return false;
  }
  return true;
}

export function healthMatches(t: RuleTrigger, metric: string, value: number) {
  if (t.type !== 'health' || t.metric !== metric || !Number.isFinite(t.value)) return false;
  return t.op === '<' ? value < Number(t.value) : value > Number(t.value);
}

export function markFired(store: Store, id: number, now = Date.now()) {
  store.run('UPDATE rules SET fired_count = fired_count + 1, last_fired_at = ? WHERE id = ?', now, id);
}

export function describeEvent(e: PhoneEvent) {
  const d = e.data ?? {};
  const who = String(d.name ?? d.title ?? d.sender ?? d.number ?? '');
  const app = String(d.appLabel ?? d.app ?? '');
  const text = String(d.text ?? '').slice(0, 120);
  return [e.type, d.direction, app && `(${app})`, who, text && `: ${text}`].filter(Boolean).join(' ');
}

/* ------------------------------ open loops ------------------------------ */

export function addLoop(store: Store, summary: string, kind = 'todo', person = '', dueAt = 0, source = 'chat', now = Date.now()) {
  const dup = store.first<{ id: number }>("SELECT id FROM open_loops WHERE status = 'open' AND lower(summary) = lower(?)", summary.trim());
  if (dup) return dup.id;
  return store.insert(
    'INSERT INTO open_loops (ts, kind, summary, person, due_at, source) VALUES (?, ?, ?, ?, ?, ?)',
    now,
    kind,
    summary.trim(),
    person,
    dueAt,
    source,
  );
}

export function closeLoop(store: Store, id: number, status: 'done' | 'dropped' = 'done') {
  store.run('UPDATE open_loops SET status = ? WHERE id = ?', status, id);
}

export function openLoops(store: Store, limit = 10) {
  return store.all<{ id: number; ts: number; kind: string; summary: string; person: string; due_at: number }>(
    "SELECT id, ts, kind, summary, person, due_at FROM open_loops WHERE status = 'open' ORDER BY (due_at = 0), due_at, ts DESC LIMIT ?",
    limit,
  );
}

/* ------------------------------ questions ------------------------------ */

export function askLater(store: Store, question: string, why = '', topic = '', now = Date.now()) {
  const q = question.trim();
  if (!q) return 0;
  const dup = store.first<{ id: number }>("SELECT id FROM questions WHERE status = 'open' AND lower(question) = lower(?)", q);
  if (dup) return dup.id;
  // Don't pile up: max 10 open questions.
  const open = store.first<{ n: number }>("SELECT COUNT(*) AS n FROM questions WHERE status = 'open'");
  if (Number(open?.n ?? 0) >= 10) return 0;
  return store.insert('INSERT INTO questions (ts, question, why, topic) VALUES (?, ?, ?, ?)', now, q, why, topic);
}

export function openQuestions(store: Store, limit = 3) {
  return store.all<{ id: number; question: string; why: string; topic: string }>(
    "SELECT id, question, why, topic FROM questions WHERE status = 'open' ORDER BY ts LIMIT ?",
    limit,
  );
}

export function answerQuestion(store: Store, id: number, answer: string, now = Date.now()) {
  const q = store.first<{ question: string; topic: string }>('SELECT question, topic FROM questions WHERE id = ?', id);
  if (!q) return { ok: false, error: 'No such question' };
  const a = answer.trim();
  if (!a) return { ok: false, error: 'answer required' };
  store.run("UPDATE questions SET status = 'answered', answer = ?, answered_at = ? WHERE id = ?", a, now, id);
  const factId = addFact(store, `${q.question} → ${a}`, q.topic === 'person' ? 'person' : 'fact', 4, now);
  logActivity(store, 'learned', `Learned from your answer: ${q.question} → ${a}`, now);
  return { ok: true, factId };
}

/* ------------------------------ feedback ------------------------------ */

interface FeedbackOps {
  ack?: string;
  facts_add?: { text: string; kind?: string; importance?: number }[];
  fact_ids_forget?: number[];
  playbook_add?: { section: string; bullet: string }[];
  rule?: { text: string; trigger: RuleTrigger; action: RuleAction } | null;
}

function targetText(store: Store, type: string, id: number): string {
  const q: Record<string, string> = {
    chat: 'SELECT content AS t FROM chat WHERE id = ?',
    observation: 'SELECT summary AS t FROM observations WHERE id = ?',
    outbox: "SELECT title || ': ' || body AS t FROM outbox WHERE id = ?",
    rule: 'SELECT text AS t FROM rules WHERE id = ?',
    note: "SELECT title || ': ' || substr(body, 1, 800) AS t FROM notes WHERE id = ?",
  };
  if (!q[type]) return '';
  return String(store.first<{ t: string }>(q[type], id)?.t ?? '');
}

export async function applyFeedback(
  store: Store,
  env: Env,
  input: { target_type: string; target_id: number; rating: number; correction?: string },
  now = Date.now(),
): Promise<{ id: number; applied: string }> {
  const rating = input.rating > 0 ? 1 : input.rating < 0 ? -1 : 0;
  const correction = (input.correction ?? '').trim().slice(0, 2000);
  const target = targetText(store, input.target_type, input.target_id);
  const id = store.insert(
    'INSERT INTO feedback (ts, target_type, target_id, rating, correction) VALUES (?, ?, ?, ?, ?)',
    now,
    input.target_type,
    input.target_id,
    rating,
    correction,
  );

  // Dismissing an observation with 👎 also hides it.
  if (input.target_type === 'observation' && rating < 0) store.run("UPDATE observations SET status = 'dismissed' WHERE id = ?", input.target_id);

  let applied = '';
  if (correction) {
    const facts = recall(store, `${target} ${correction}`, 10, now);
    const { message } = await complete(env, {
      tier: 'smart',
      json: true,
      temperature: 0.2,
      maxTokens: 900,
      messages: [
        {
          role: 'system',
          content: `You are FRIDAY, a personal AI colleague being trained by the user. The user corrected something you did.
Turn the correction into concrete changes to how you work. Return ONLY JSON:
{
  "ack": "one short sentence telling the user exactly what you changed (same language as the correction)",
  "facts_add": [{"text": "durable fact, third person", "kind": "fact|preference|person|goal|health|routine", "importance": 1-5}],
  "fact_ids_forget": [ids of listed facts that the correction proves wrong],
  "playbook_add": [{"section": "Priorities|How to talk to me|Do|Don't|People|Work & learning style", "bullet": "short instruction to yourself"}],
  "rule": null or {"text": "plain-language rule", "trigger": {...}, "action": {...}}
}
Only create a rule for "whenever X happens" style corrections. Rule schema:
trigger: {"type":"event","event_type":"notification|call|app_open","app":"substring","person":"substring","direction":"incoming|outgoing|missed|answered","text_contains":"substring"}
       | {"type":"time","local_time":"HH:MM","days":[0-6]} | {"type":"health","metric":"...","op":"<|>","value":n} | {"type":"routine","moment":"first_unlock"}
action:  {"type":"notify|remind|start_task|ignore","message":"what to tell the user","agent":"companion|coach|teacher|researcher|health","urgent":false}`,
        },
        {
          role: 'user',
          content: [
            `What you produced (${input.target_type} #${input.target_id}): ${target || '(not found)'}`,
            `Rating: ${rating}`,
            `Correction: ${correction}`,
            `Current playbook:\n${getPlaybook(store)}`,
            `Possibly related facts (id: text):\n${facts.map((f) => `${f.id}: ${f.text}`).join('\n') || '(none)'}`,
          ].join('\n\n'),
        },
      ],
    });
    const ops = parseJsonLoose<FeedbackOps>(message.content) ?? {};
    const changes: string[] = [];
    for (const f of ops.facts_add ?? []) if (f?.text) { addFact(store, f.text, f.kind ?? 'preference', f.importance ?? 4, now); changes.push(`fact: ${f.text}`); }
    for (const fid of ops.fact_ids_forget ?? []) if (Number.isFinite(Number(fid))) { forgetFact(store, Number(fid)); changes.push(`forgot fact #${fid}`); }
    for (const p of ops.playbook_add ?? []) if (p?.bullet) { addToPlaybook(store, p.section || 'Do', p.bullet); changes.push(`playbook: ${p.bullet}`); }
    if (ops.rule?.text && ops.rule.trigger && ops.rule.action && !validateRule(ops.rule.trigger, ops.rule.action)) {
      const rid = saveRule(store, ops.rule.text, ops.rule.trigger, ops.rule.action, now);
      changes.push(`rule #${rid}: ${ops.rule.text}`);
    }
    applied = ops.ack?.trim() || (changes.length ? `Updated: ${changes.join('; ')}` : 'Noted.');
    logActivity(store, 'trained', `${applied}${changes.length ? ` (${changes.join('; ')})` : ''}`, now);
  } else if (rating < 0 && target) {
    // 👎 without words: ask instead of guessing.
    askLater(store, `You gave 👎 to: "${target.slice(0, 140)}". What should I have done instead?`, 'negative feedback without a correction', 'feedback', now);
    applied = "I'll ask what to do differently.";
  } else if (rating > 0) {
    applied = 'Noted 👍';
  }

  store.run('UPDATE feedback SET applied = ? WHERE id = ?', applied, id);
  return { id, applied };
}

/** Stats used by /mind and /state to show she is getting better. */
export function learningStats(store: Store, now = Date.now()) {
  const week = now - 7 * 86_400_000;
  const n = (q: string, ...b: unknown[]) => Number(store.first<{ n: number }>(q, ...b)?.n ?? 0);
  const up = n('SELECT COUNT(*) AS n FROM feedback WHERE rating = 1 AND ts >= ?', week);
  const down = n('SELECT COUNT(*) AS n FROM feedback WHERE rating = -1 AND ts >= ?', week);
  return {
    facts: n('SELECT COUNT(*) AS n FROM facts WHERE active = 1'),
    rules: n('SELECT COUNT(*) AS n FROM rules WHERE enabled = 1'),
    correctionsThisWeek: n("SELECT COUNT(*) AS n FROM feedback WHERE correction != '' AND ts >= ?", week),
    thumbsUpThisWeek: up,
    thumbsDownThisWeek: down,
    approvalRate: up + down ? Math.round((up / (up + down)) * 100) : null,
    questionsAnswered: n("SELECT COUNT(*) AS n FROM questions WHERE status = 'answered'"),
    openQuestions: n("SELECT COUNT(*) AS n FROM questions WHERE status = 'open'"),
  };
}
