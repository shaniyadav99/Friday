// Onboarding interview — FRIDAY's first conversation with Shani, like a new colleague's first day.
// ~8 topics, a few follow-ups each. Every answer is turned into facts, goals, people, playbook bullets
// and (only when explicit) rules. Can be paused, skipped topic-by-topic, and resumed any time.

import type { Env } from './types';
import type { Store } from './store';
import { complete, parseJsonLoose } from './llm';
import { addFact, setProfile } from './memory';
import { addToPlaybook, logActivity, saveRule, validateRule, type RuleAction, type RuleTrigger } from './training';

interface Topic {
  id: string;
  goal: string; // what FRIDAY needs to learn
  opener: (name: string) => string;
}

export const TOPICS: Topic[] = [
  {
    id: 'intro',
    goal: 'who they are: what to call them, work or studies, city, life situation right now',
    opener: (n) => `Hi ${n}! I'm FRIDAY. I'd like to really understand you, so let's talk for a few minutes — you can pause any time. First: what do you do these days, and what's life like right now?`,
  },
  {
    id: 'goals',
    goal: 'the 2–3 most important goals for the next 3 months and one big goal for the next year, with why they matter',
    opener: () => 'What are the 2–3 things you most want to achieve in the next 3 months? And is there one big goal for this year?',
  },
  {
    id: 'routine',
    goal: 'a normal weekday and weekend: wake/sleep, work hours, commute, free time, best time to focus',
    opener: () => 'Walk me through a normal weekday — when you wake up, work, have free time, and sleep. Is the weekend different?',
  },
  {
    id: 'people',
    goal: 'the most important people (family, partner, close friends, manager/colleagues): names, relationship, how to treat their messages',
    opener: () => 'Who are the most important people in your life I should know? Family, close friends, people at work — and whose messages should never be missed?',
  },
  {
    id: 'learning',
    goal: 'what they are learning or want to improve, current level, how they like to learn, how much time per day',
    opener: () => 'What are you learning or trying to get better at right now? How do you like to learn — reading, practice problems, videos, being quizzed?',
  },
  {
    id: 'health',
    goal: 'health and fitness context: wristband, sleep quality, exercise, stress, anything to watch (no diagnosis)',
    opener: () => 'Anything about your health, sleep or fitness I should keep an eye on? Do you wear a fitness band or watch?',
  },
  {
    id: 'style',
    goal: 'how FRIDAY should talk and coach: strict or gentle, short or detailed, language (English/Hindi/Hinglish), when to stay quiet',
    opener: () => 'How should I talk to you — strict or gentle, short or detailed, English or Hindi? And when should I stay quiet?',
  },
  {
    id: 'boundaries',
    goal: 'hard rules: things FRIDAY must never do, always do, or always ask before doing',
    opener: () => 'Last one: is there anything I must never do, or should always do, or always ask you first about?',
  },
];

const MAX_FOLLOWUPS = 2;

export interface InterviewState {
  status: 'not_started' | 'in_progress' | 'paused' | 'done';
  topic: number;
  followUps: number;
  history: { topic: string; q: string; a: string }[];
  question: string;
  saved: number;
  startedAt: number;
  finishedAt: number;
}

const fresh = (): InterviewState => ({
  status: 'not_started',
  topic: 0,
  followUps: 0,
  history: [],
  question: '',
  saved: 0,
  startedAt: 0,
  finishedAt: 0,
});

export function interviewState(store: Store): InterviewState {
  return { ...fresh(), ...store.getKV<Partial<InterviewState>>('interview', {}) };
}

function save(store: Store, s: InterviewState) {
  store.setKV('interview', s);
}

export function publicView(s: InterviewState) {
  return {
    status: s.status,
    topic: TOPICS[Math.min(s.topic, TOPICS.length - 1)]?.id,
    progress: { index: Math.min(s.topic + 1, TOPICS.length), total: TOPICS.length },
    question: s.status === 'in_progress' ? s.question : '',
    saved: s.saved,
  };
}

interface Extracted {
  facts?: { text: string; kind?: string; importance?: number }[];
  goals?: { title: string; why?: string; target_date?: string }[];
  people?: { name: string; relationship?: string; notes?: string; never_miss?: boolean }[];
  playbook?: { section: string; bullet: string }[];
  rules?: { text: string; trigger: RuleTrigger; action: RuleAction }[];
  topic_done?: boolean;
  follow_up?: string | null;
  reply?: string;
}

function apply(store: Store, x: Extracted, now: number) {
  let n = 0;
  for (const f of x.facts ?? []) if (f?.text && addFact(store, f.text, f.kind ?? 'fact', f.importance ?? 4, now)) n++;
  for (const g of x.goals ?? []) {
    if (!g?.title) continue;
    store.insert(
      'INSERT INTO goals (title, why, target_date, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
      g.title,
      g.why ?? '',
      g.target_date ?? '',
      now,
      now,
    );
    n++;
  }
  for (const p of x.people ?? []) {
    if (!p?.name) continue;
    const text = [p.name, p.relationship && `(${p.relationship})`, p.notes, p.never_miss && '— never miss their messages/calls'].filter(Boolean).join(' ');
    if (addFact(store, text, 'person', p.never_miss ? 5 : 4, now)) n++;
    if (p.never_miss) {
      const trigger: RuleTrigger = { type: 'event', person: p.name };
      const action: RuleAction = { type: 'notify', message: `${p.name} is trying to reach you`, urgent: true };
      saveRule(store, `Always tell me right away when ${p.name} calls or messages`, trigger, action, now);
      n++;
    }
  }
  for (const b of x.playbook ?? []) if (b?.bullet) { addToPlaybook(store, b.section || 'Do', b.bullet); n++; }
  for (const r of x.rules ?? []) {
    if (r?.text && r.trigger && r.action && !validateRule(r.trigger, r.action)) {
      saveRule(store, r.text, r.trigger, r.action, now);
      n++;
    }
  }
  return n;
}

async function extract(env: Env, s: InterviewState, topic: Topic, answer: string, name: string): Promise<Extracted> {
  const transcript = s.history
    .filter((h) => h.topic === topic.id)
    .map((h) => `FRIDAY: ${h.q}\n${name}: ${h.a}`)
    .join('\n');
  const { message } = await complete(env, {
    tier: 'smart',
    json: true,
    temperature: 0.3,
    maxTokens: 1200,
    messages: [
      {
        role: 'system',
        content: `You are FRIDAY, a personal AI colleague, interviewing ${name} on your first day to understand them.
Current topic: "${topic.id}" — you need to learn: ${topic.goal}.
From the latest answer, extract what is worth remembering and decide whether to ask ONE follow-up.
Return ONLY JSON:
{
  "facts": [{"text": "third person, specific", "kind": "fact|preference|routine|health|goal", "importance": 1-5}],
  "goals": [{"title": "...", "why": "...", "target_date": "YYYY-MM-DD or empty"}],
  "people": [{"name": "...", "relationship": "...", "notes": "...", "never_miss": true|false}],
  "playbook": [{"section": "Priorities|How to talk to me|Do|Don't|People|Work & learning style", "bullet": "instruction to yourself"}],
  "rules": [only if they explicitly state an always/never rule: {"text": "...", "trigger": {...}, "action": {...}}],
  "topic_done": true if you know enough about this topic or they want to move on,
  "follow_up": "one short, warm, specific follow-up question (same language as the answer), or null",
  "reply": "one short natural acknowledgement (max 15 words), same language as the answer"
}
Rule schema — trigger: {"type":"event","event_type":"notification|call","person":"name","app":"substring","text_contains":"..."} | {"type":"time","local_time":"HH:MM","days":[0-6]}; action: {"type":"notify|remind|ignore","message":"...","urgent":false}.
Never invent facts. Empty arrays are fine.`,
      },
      { role: 'user', content: `${transcript ? `Earlier in this topic:\n${transcript}\n\n` : ''}FRIDAY asked: ${s.question}\n${name} answered: ${answer}` },
    ],
  });
  return parseJsonLoose<Extracted>(message.content) ?? {};
}

async function finish(store: Store, env: Env, s: InterviewState, name: string, now: number) {
  s.status = 'done';
  s.finishedAt = now;
  s.question = '';
  save(store, s);
  // First profile summary from everything she just heard.
  try {
    const all = s.history.map((h) => `Q: ${h.q}\nA: ${h.a}`).join('\n').slice(0, 20_000);
    const { message } = await complete(env, {
      tier: 'long',
      json: true,
      temperature: 0.3,
      maxTokens: 700,
      messages: [
        { role: 'system', content: `Write FRIDAY's private summary of ${name} (<= 1200 characters): who they are, goals, routine, people, learning, health context, how to work with them. Return ONLY JSON {"profile_summary": "..."}` },
        { role: 'user', content: all },
      ],
    });
    const out = parseJsonLoose<{ profile_summary?: string }>(message.content);
    if (out?.profile_summary) setProfile(store, out.profile_summary);
  } catch (e) {
    console.warn('[interview] summary failed', (e as Error).message);
  }
  logActivity(store, 'learned', `Finished getting-to-know-you interview: saved ${s.saved} things about you.`, now);
}

/** One step of the interview. action: start | answer | skip | pause | restart */
export async function interviewStep(store: Store, env: Env, action: string, text = '', now = Date.now()) {
  const name = env.USER_NAME || 'Boss';
  let s = interviewState(store);
  let reply = '';

  if (action === 'restart') s = fresh();
  if (action === 'start' || action === 'restart') {
    if (s.status === 'done' && action === 'start') return { ...publicView(s), reply: 'We already did this — say "restart" to do it again.' };
    if (s.status === 'not_started') {
      s.startedAt = now;
      s.question = TOPICS[0].opener(name);
    }
    s.status = 'in_progress';
    save(store, s);
    return { ...publicView(s), reply };
  }

  if (s.status !== 'in_progress') return { ...publicView(s), reply: 'The interview is not running. Start it first.' };

  if (action === 'pause') {
    s.status = 'paused';
    save(store, s);
    return { ...publicView(s), reply: 'Paused — continue whenever you like.' };
  }

  const topic = TOPICS[s.topic];
  let moveOn = action === 'skip';

  if (action === 'answer') {
    const answer = text.trim().slice(0, 4000);
    if (!answer) return { ...publicView(s), reply: 'I did not catch that.' };
    s.history.push({ topic: topic.id, q: s.question, a: answer });
    const x = await extract(env, s, topic, answer, name);
    s.saved += apply(store, x, now);
    reply = x.reply?.trim() ?? '';
    if (x.topic_done || !x.follow_up || s.followUps >= MAX_FOLLOWUPS) moveOn = true;
    else {
      s.followUps += 1;
      s.question = x.follow_up;
    }
  }

  if (moveOn) {
    s.topic += 1;
    s.followUps = 0;
    if (s.topic >= TOPICS.length) {
      await finish(store, env, s, name, now);
      return { ...publicView(s), reply: `${reply ? `${reply} ` : ''}Thank you, ${name}. I learned ${s.saved} things about you — you can see and correct them on the Mind screen.` };
    }
    s.question = TOPICS[s.topic].opener(name);
  }
  // Keep the transcript bounded.
  if (s.history.length > 60) s.history = s.history.slice(-60);
  save(store, s);
  return { ...publicView(s), reply };
}
