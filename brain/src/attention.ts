// Attention loop — FRIDAY is always thinking.
// Every synced batch of phone events goes through:
//   1. taught rules (deterministic, free)
//   2. routine moments (first unlock of the day → morning briefing)
//   3. one cheap LLM triage over what is left: ignore / observe / notify / open loop / ask to learn

import type { AgentName, Env, PhoneEvent } from './types';
import type { Store } from './store';
import { complete, parseJsonLoose } from './llm';
import { getProfile } from './memory';
import {
  askLater,
  addLoop,
  describeEvent,
  eventMatches,
  listRules,
  logActivity,
  markFired,
  openLoops,
  type Rule,
} from './training';
import { localParts, logicalDay } from './time';
import { implicitLabels, labelExamples, linkObservation, loadImportance, scoreEvents } from './ml/learn';

export interface Effects {
  /** Tell the user (outbox + push). `urgent` may break quiet hours. */
  notify: (title: string, body: string, priority: 'low' | 'normal' | 'high' | 'urgent', agent: string, urgent?: boolean) => Promise<void>;
  /** Schedule FRIDAY to do something soon (runs an agent in the alarm loop). */
  startTask: (agent: AgentName, reason: string, inMs?: number) => void;
  /** Start a background task (task engine). */
  task?: (kind: string, title: string, reason: string) => void;
}

const NOISE = /\b(otp|one[- ]time|verification code|passcode|cashback|% ?off|discount|sale|offer|deal|coupon|promo|recharge now|kyc|unsubscribe)\b/i;
const UNLOCK = new Set(['unlock', 'user_present', 'screen_on']);

export function addObservation(store: Store, summary: string, importance: number, source: string, now = Date.now()) {
  return store.insert(
    'INSERT INTO observations (ts, source, summary, importance) VALUES (?, ?, ?, ?)',
    now,
    source,
    summary.trim().slice(0, 400),
    Math.max(0, Math.min(5, Math.round(importance))),
  );
}

export async function runRuleAction(store: Store, rule: Rule, context: string, fx: Effects, now = Date.now()) {
  const a = rule.action;
  markFired(store, rule.id, now);
  const msg = (a.message?.trim() || rule.text) + (context ? ` — ${context}` : '');
  switch (a.type) {
    case 'ignore':
      return;
    case 'notify':
    case 'remind':
      await fx.notify('FRIDAY', msg, a.urgent ? 'high' : 'normal', 'rule', !!a.urgent);
      break;
    case 'start_task':
      fx.startTask(a.agent ?? 'companion', `Taught rule #${rule.id} ("${rule.text}") fired. ${context}. Do what the rule asks.`);
      break;
  }
  logActivity(store, 'rule', `Rule #${rule.id} fired: ${rule.text}${context ? ` (${context})` : ''}`, now);
}

interface TriageItem {
  i: number;
  importance?: number;
  action?: 'ignore' | 'observe' | 'notify' | 'loop' | 'ask';
  summary?: string;
  person?: string;
  question?: string;
}

export async function processEvents(
  store: Store,
  env: Env,
  events: PhoneEvent[],
  fx: Effects,
  now: number,
  tz: string,
): Promise<{ ruled: number; triaged: number; observed: number; byModel: number; learned: number }> {
  const rules = listRules(store).filter((r) => r.trigger.type === 'event' || r.trigger.type === 'routine');
  const suppressed = new Set<number>();
  let ruled = 0;

  // 0. FRIDAY's own importance model: behaviour → labels for past examples, then score this batch.
  let learned = implicitLabels(store, events, now);
  const model = loadImportance(store);
  const isCandidate = (e: PhoneEvent) => (e.type === 'notification' || e.type === 'call') && !(e.type === 'call' && e.data?.direction === 'outgoing');
  const candIdx = events.map((e, i) => (isCandidate(e) ? i : -1)).filter((i) => i >= 0);
  const scoredList = scoreEvents(store, model, candIdx.map((i) => events[i]), tz, now);
  const scored = new Map(candIdx.map((ei, k) => [ei, scoredList[k]]));
  const labels: { id: number; y: number; weight: number; source: string }[] = [];

  // 1. Taught rules (and they teach the model: a rule is the user's explicit judgement).
  for (let i = 0; i < events.length; i++) {
    for (const r of rules) {
      if (r.trigger.type !== 'event' || !eventMatches(r.trigger, events[i])) continue;
      suppressed.add(i); // handled by the rule (or ignored by it) — no double triage
      await runRuleAction(store, r, describeEvent(events[i]), fx, now);
      const sc = scored.get(i);
      if (sc) labels.push({ id: sc.exampleId, y: r.action.type === 'ignore' ? 0 : 1, weight: 0.8, source: 'rule' });
      ruled++;
    }
  }

  // 2. First unlock of the (logical) day → routine rules + morning briefing.
  const unlock = events.find((e) => UNLOCK.has(e.type) && localParts(e.ts, tz).hour >= 5 && now - e.ts < 3 * 3_600_000);
  if (unlock) {
    const day = logicalDay(unlock.ts, tz);
    if (store.getKV<string>('first_unlock_day', '') !== day) {
      store.setKV('first_unlock_day', day);
      for (const r of rules) if (r.trigger.type === 'routine' && r.trigger.moment === 'first_unlock') await runRuleAction(store, r, 'first unlock of the day', fx, now);
      fx.task?.('plan_day', `Plan for ${day}`, 'first unlock of the day');
      if (store.getKV<boolean>('morning_briefing', true)) {
        fx.startTask(
          'companion',
          'Morning briefing on first unlock. Greet briefly, then: how they slept (health_summary), what needs them today (open loops, unread important things you noticed), ' +
            "today's plan and its focus (get_plan), and ONE focus suggestion. 3–5 short sentences, spoken style.",
          60_000,
        );
      }
    }
  }

  // 3. Noise filter, then FRIDAY's own model decides what it is sure about; only the rest goes to the LLM.
  let observed = 0;
  let byModel = 0;
  const trusted = model.confident();
  const remaining: { e: PhoneEvent; i: number }[] = [];
  for (const i of candIdx) {
    if (suppressed.has(i)) continue;
    const e = events[i];
    const sc = scored.get(i)!;
    if (NOISE.test(`${e.data?.title ?? ''} ${e.data?.text ?? ''}`)) {
      labels.push({ id: sc.exampleId, y: 0, weight: 0.3, source: 'noise_filter' });
      continue;
    }
    if (trusted && sc.p < 0.15) {
      byModel++;
      continue; // she is confident it does not matter
    }
    if (trusted && sc.p > 0.85) {
      byModel++;
      const summary = describeEvent(e);
      const obsId = addObservation(store, summary, 4, 'model', now);
      linkObservation(store, sc.exampleId, obsId);
      await fx.notify('FRIDAY noticed', summary, 'normal', 'model', false);
      observed++;
      continue;
    }
    remaining.push({ e, i });
  }
  const candidates = remaining.slice(-30);
  if (!candidates.length) {
    learned += labelExamples(store, labels);
    return { ruled, triaged: 0, observed, byModel, learned };
  }

  const people = store.all<{ text: string }>("SELECT text FROM facts WHERE active = 1 AND kind = 'person' ORDER BY importance DESC LIMIT 25");
  const goals = store.all<{ title: string }>("SELECT title FROM goals WHERE status = 'active' LIMIT 8");
  const loops = openLoops(store, 8);
  const recentObs = store.all<{ summary: string }>('SELECT summary FROM observations WHERE ts >= ? ORDER BY ts DESC LIMIT 10', now - 86_400_000);

  let items: TriageItem[] = [];
  try {
    const { message } = await complete(env, {
      tier: 'fast',
      json: true,
      temperature: 0,
      maxTokens: 900,
      messages: [
        {
          role: 'system',
          content: `You are FRIDAY's attention filter for ${env.USER_NAME || 'the user'}. Decide what matters in new phone events.
Return ONLY JSON: {"items":[{"i":<event index>,"importance":0-5,"action":"ignore|observe|notify|loop|ask","summary":"one line","person":"name if any","question":"only for ask"}]}
- ignore: noise, routine chatter, things already known.
- observe: worth remembering / showing in the feed (importance 2-3).
- notify: needs the user soon (importance 4-5): family/VIP calling repeatedly, urgent words, deadlines, things tied to their goals.
- loop: someone is waiting for a reply or the user must do something later (summary = what is pending).
- ask: you cannot judge without knowing something about the user (e.g. who a frequent new contact is) — put the question in "question".
Connect dots with earlier observations (e.g. same person calling and texting). Omit ignored items to save space.`,
        },
        {
          role: 'user',
          content: [
            `About the user: ${getProfile(store).slice(0, 600) || '(still learning)'}`,
            `Known people: ${people.map((p) => p.text).join('; ') || '(none yet)'}`,
            `Goals: ${goals.map((g) => g.title).join('; ') || '(none)'}`,
            `Open loops: ${loops.map((l) => l.summary).join('; ') || '(none)'}`,
            `Earlier today: ${recentObs.map((o) => o.summary).join('; ') || '(nothing)'}`,
            'New events:',
            ...candidates.map(({ e, i }) => `${i}. ${describeEvent(e)}`),
          ].join('\n'),
        },
      ],
    });
    items = parseJsonLoose<{ items?: TriageItem[] }>(message.content)?.items ?? [];
  } catch (e) {
    console.warn('[attention] triage failed', (e as Error).message);
    learned += labelExamples(store, labels);
    return { ruled, triaged: 0, observed, byModel, learned };
  }

  // The LLM's judgement teaches FRIDAY's own model (distillation, low weight) — until she no longer needs it.
  const decided = new Set<number>();
  for (const it of items.slice(0, 15)) {
    const sc = scored.get(Number(it.i));
    const summary = (it.summary ?? '').trim();
    const importance = Number(it.importance ?? 2);
    if (sc) {
      decided.add(Number(it.i));
      const y = it.action === 'ignore' ? 0 : it.action === 'notify' || it.action === 'loop' || importance >= 3 ? 1 : importance <= 1 ? 0 : 0.5;
      labels.push({ id: sc.exampleId, y, weight: 0.3, source: 'llm' });
    }
    if (!summary || it.action === 'ignore') continue;
    let obsId = 0;
    switch (it.action) {
      case 'notify':
        obsId = addObservation(store, summary, importance, 'attention', now);
        await fx.notify('FRIDAY noticed', summary, importance >= 5 ? 'high' : 'normal', 'attention', importance >= 5);
        observed++;
        break;
      case 'loop':
        addLoop(store, summary, 'waiting_reply', it.person ?? '', 0, 'attention', now);
        obsId = addObservation(store, summary, Math.max(importance, 3), 'attention', now);
        observed++;
        break;
      case 'ask':
        if (it.question) askLater(store, it.question, summary, it.person ? 'person' : 'context', now);
        break;
      default:
        if (importance >= 2) {
          obsId = addObservation(store, summary, importance, 'attention', now);
          observed++;
        }
    }
    if (obsId && sc) linkObservation(store, sc.exampleId, obsId);
  }
  // Items the LLM left out were judged unimportant.
  for (const { i } of candidates) {
    const sc = scored.get(i);
    if (sc && !decided.has(i)) labels.push({ id: sc.exampleId, y: 0, weight: 0.3, source: 'llm' });
  }
  learned += labelExamples(store, labels);
  return { ruled, triaged: candidates.length, observed, byModel, learned };
}
