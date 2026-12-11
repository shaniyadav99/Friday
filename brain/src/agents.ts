// The mind: one persona, five specialists. A cheap router picks who handles each turn;
// the specialist runs a tool loop with only its own tools.

import type { AgentName, ChatMessage, Env } from './types';
import type { Store } from './store';
import { complete, parseJsonLoose } from './llm';
import type { Tier } from './llm';
import { getProfile, history, recall, recentEpisodes } from './memory';
import { getPlaybook, listRules, openLoops, openQuestions } from './training';
import { routerLearn, routerPredict } from './ml/learn';
import { describeMood } from './ml/mood';
import { computeRoutine, describeRoutine } from './routine';
import { runTool, toolSchemas, type ToolContext } from './tools';
import { fmtLocal } from './time';

interface Specialist {
  tier: Tier;
  tools: string[];
  role: string;
}

const COMMON = ['remember', 'recall', 'forget', 'get_routine', 'schedule_checkin', 'list_checkins', 'cancel_checkin'];
/** Every specialist can be trained. */
const TRAINING = ['learn_rule', 'list_rules', 'disable_rule', 'update_playbook', 'track_loop', 'close_loop', 'list_loops', 'ask_later', 'learn_skill', 'list_skills', 'run_skill'];
/** Working on her own: background tasks, the daily plan, and the autonomy policy. */
const WORK = ['start_task', 'list_tasks', 'get_plan', 'update_plan_item', 'add_plan_item', 'replan_day', 'get_autonomy', 'set_autonomy', 'log_mood', 'estimate_mood'];

export const SPECIALISTS: Record<AgentName, Specialist> = {
  companion: {
    tier: 'smart',
    tools: [...COMMON, ...TRAINING, ...WORK, 'list_goals', 'health_summary', 'recent_activity', 'web_search', 'request_phone_action'],
    role:
      'You are in COMPANION mode: everyday conversation, quick questions, emotional support, "what did I miss", reminders. ' +
      'Notice patterns across their life (sleep, mood, goals, people) and connect dots. ' +
      'For phone device actions (calling someone, opening an app, drafting a WhatsApp message, or going quiet), call request_phone_action so the phone shows a confirm card.',
  },
  coach: {
    tier: 'smart',
    tools: [...COMMON, ...TRAINING, ...WORK, 'set_goal', 'update_goal', 'list_goals', 'health_summary'],
    role:
      'You are in COACH mode. Help the user set clear goals, break them into small daily actions, and keep them accountable. ' +
      'Be honest, not a cheerleader: if they are slipping, say so kindly and propose the smallest next step. ' +
      'Plan around their real routine and energy (sleep, health). Schedule follow-up check-ins for commitments they make.',
  },
  teacher: {
    tier: 'smart',
    tools: [...COMMON, ...TRAINING, ...WORK, 'add_topic', 'review_topic', 'due_reviews', 'web_search', 'read_page'],
    role:
      'You are in TEACHER mode. Teach Socratically: find what they already know, explain with small concrete examples, then quiz. ' +
      'For coding / DSA practice problems give the approach and hints only — never the full solution or code skeleton unless they explicitly ask for it. ' +
      'Track topics with add_topic and record quiz results with review_topic so reviews are spaced over time.',
  },
  researcher: {
    tier: 'long',
    tools: ['web_search', 'read_page', 'save_note', 'search_notes', 'remember', 'recall', 'schedule_checkin', ...TRAINING, ...WORK],
    role:
      'You are in RESEARCHER mode. Investigate properly: search, read the best sources, cross-check, then answer with a clear conclusion first and sources after. ' +
      'Say what is uncertain. For bigger questions save a note with save_note so the user can read it later.',
  },
  health: {
    tier: 'smart',
    tools: ['health_summary', 'health_series', 'recent_activity', 'remember', 'recall', 'get_routine', 'schedule_checkin', ...TRAINING, ...WORK],
    role:
      'You are in HEALTH mode. Read the wearable data, explain it simply, compare with the user\'s own baseline, and suggest practical habits (sleep, movement, water, stress). ' +
      'You are not a doctor: never diagnose; for worrying readings or symptoms advise seeing a doctor, and for emergencies (chest pain, breathlessness, fainting) tell them to get help immediately.',
  },
};

const KEYWORDS: [AgentName, RegExp][] = [
  // Teaching a standing rule → companion (all specialists can learn, companion handles it best).
  ['companion', /\b(whenever|every time|from now on|teach you|my (?:morning|evening|night) routine)\b/i],
  ['researcher', /\b(research|find out|look up|investigate|latest|news|what is the best|sources?|report on)\b/i],
  ['companion', /\b(remind(?:er|ers)?|check-?ins?)\b/i],
  ['coach', /\b(goals?|habits?|plan my|motivat\w*|accountab\w*|procrastinat\w*|discipline|productiv\w*|focus|career|progress)\b/i],
  [
    'health',
    /\b(heart|bpm|pulse|sleep|slept|spo2|oxygen|hrv|stress|tired|fever|health|smartwatch|wristband|wearable|workout|exercise|calorie|calories|weight|step count)\b|(?:fitness|smart|mi|wrist|health)\s*(?:band|watch)|(?:my|daily|how many|today'?s?)\s+steps?\b|\b\d+\s*steps\b|नींद|थका|सेहत/i,
  ],
  ['researcher', /\bcompare\b/i],
  ['teacher', /\b(teach|explain|quiz|learn|lesson|practice|dsa|leetcode|system design|concept|revise|revision)\b|पढ़ा|सिखा/i],
];

/** Fast routing: keyword hit first (free), otherwise a tiny LLM call, fallback companion. */
export async function routeTurn(env: Env, text: string, store?: Store): Promise<AgentName> {
  // 1. Keywords (free) — also teach FRIDAY's own router.
  for (const [agent, re] of KEYWORDS) {
    if (re.test(text)) {
      if (store) routerLearn(store, text, agent, 0.5);
      return agent;
    }
  }
  // 2. FRIDAY's own router, once it has learned enough to be trusted.
  if (store) {
    const own = routerPredict(store, text);
    if (own.confident) return own.label;
  }
  // 3. LLM router — its answer becomes a training label for the own router.
  try {
    const { message } = await complete(env, {
      tier: 'fast',
      temperature: 0,
      maxTokens: 128,
      messages: [
        {
          role: 'system',
          content:
            'Classify the user message for a personal assistant. Answer with ONE word: companion, coach, teacher, researcher, or health.\n' +
            'coach = goals/habits/planning/motivation; teacher = learning/explaining/quizzes; researcher = needs web investigation; health = body/sleep/fitness data; companion = everything else.',
        },
        { role: 'user', content: text.slice(0, 600) },
      ],
    });
    const word = (message.content ?? '').toLowerCase().match(/companion|coach|teacher|researcher|health/)?.[0] as AgentName | undefined;
    if (word && store) routerLearn(store, text, word, 0.7);
    return word ?? 'companion';
  } catch {
    if (store) {
      const own = routerPredict(store, text);
      if (own.p >= 0.5) return own.label;
    }
    return 'companion';
  }
}

export function buildSystemPrompt(store: Store, env: Env, agent: AgentName, query: string, now: number, voice: boolean) {
  const tz = env.TIMEZONE;
  const name = env.USER_NAME || 'Boss';
  const profile = getProfile(store);
  const facts = recall(store, query, 12, now);
  const episodes = recentEpisodes(store, 2);
  const routine = describeRoutine(computeRoutine(store, tz, now));
  const playbook = getPlaybook(store);
  const loops = openLoops(store, 8);
  const rules = listRules(store).slice(0, 20);
  const questions = openQuestions(store, 2);
  const noticed = store.all<{ summary: string }>(
    "SELECT summary FROM observations WHERE status != 'dismissed' AND ts >= ? ORDER BY importance DESC, ts DESC LIMIT 6",
    now - 2 * 86_400_000,
  );
  const goals = store.all<{ id: number; title: string; progress: number }>(
    "SELECT id, title, progress FROM goals WHERE status = 'active' ORDER BY id LIMIT 8",
  );

  return [
    `You are FRIDAY, ${name}'s personal AI colleague — part coach, teacher, researcher and companion. ${name} is training you; every day you understand them better.`,
    'Personality: warm, sharp, honest, a little witty. Act like a capable colleague, not a servile chatbot: report what you did, what you found, and what needs their decision ("Done: … Found: … Need your call on: …"). Never fake knowledge; say when unsure.',
    `Language: reply in the language the user uses (English, Hindi or Hinglish). When replying in Hindi write Devanagari script so text-to-speech sounds natural; keep names and technical terms in English.`,
    voice
      ? 'This reply will be SPOKEN: 1–3 short sentences, no markdown, no lists, no emojis.'
      : 'Keep replies concise. Light markdown is fine.',
    'Learning: whenever the user reveals a preference, fact, person, goal or correction, call remember (or forget for wrong facts). Do not announce that you are saving.',
    'Training: when the user teaches a standing rule ("whenever/every time/always/never …"), use learn_rule — draft first, read it back in one sentence, save after they agree. ' +
      'When they say how they want you to work (tone, priorities, do/don\'t), use update_playbook and follow your playbook strictly. ' +
      'When they promise something or someone is waiting on them, use track_loop; close it when done. ' +
      'When you are unsure about something important, use ask_later instead of guessing. Mention what you learned when it is useful ("you told me … so I …").',
    'Proactivity: if a follow-up later would help (they have an exam, interview, workout, deadline), use schedule_checkin.',
    'Initiative: for anything that needs real work (deep research, preparing a quiz, drafting replies, a weekly report), start_task and tell them you are on it — do not make them wait. Keep today\'s plan (get_plan / update_plan_item) in sync with what they tell you. Respect your autonomy policy.',
    '',
    SPECIALISTS[agent].role,
    '',
    '## Your playbook — how to work with the user (follow it)',
    playbook,
    '',
    `Current local time: ${fmtLocal(now, tz)} (${tz}).`,
    describeMood(store, now, tz),
    '',
    '## Who the user is (your own running summary)',
    profile || '(Nothing yet — you are just getting to know them. Be curious, ask one natural question at a time.)',
    '',
    '## Relevant memories (id: fact)',
    facts.length ? facts.map((f) => `${f.id}: ${f.text}`).join('\n') : '(none yet)',
    '',
    routine,
    goals.length ? `\n## Active goals\n${goals.map((g) => `- [#${g.id}] ${g.title} (${g.progress}%)`).join('\n')}` : '',
    episodes.length ? `\n## Recent days\n${episodes.map((e) => `- ${e.day}: ${e.summary}`).join('\n')}` : '',
    loops.length ? `\n## Open loops (id: pending)\n${loops.map((l) => `- ${l.id}: ${l.summary}${l.person ? ` [${l.person}]` : ''}`).join('\n')}` : '',
    noticed.length ? `\n## What you noticed recently\n${noticed.map((o) => `- ${o.summary}`).join('\n')}` : '',
    rules.length ? `\n## Rules the user taught you (id: rule)\n${rules.map((r) => `- ${r.id}: ${r.text}`).join('\n')}` : '',
    questions.length
      ? `\n## Things you want to learn (ask at most ONE, only if the moment fits naturally)\n${questions.map((q) => `- ${q.question}`).join('\n')}`
      : '',
  ]
    .filter((l) => l !== undefined)
    .join('\n');
}

export interface AgentRun {
  reply: string;
  toolsUsed: string[];
}

const MAX_ROUNDS = 6;

export async function runAgent(opts: {
  agent: AgentName;
  userText: string;
  ctx: ToolContext;
  voice?: boolean;
  historyTurns?: number;
  /** Extra system instruction (used for self-initiated check-ins). */
  extraSystem?: string;
}): Promise<AgentRun> {
  const { agent, userText, ctx } = opts;
  const spec = SPECIALISTS[agent];
  const system = buildSystemPrompt(ctx.store, ctx.env, agent, userText, ctx.now, !!opts.voice);
  const past = history(ctx.store, opts.historyTurns ?? 14).map<ChatMessage>((h) => ({ role: h.role, content: h.content }));

  const messages: ChatMessage[] = [
    { role: 'system', content: opts.extraSystem ? `${system}\n\n${opts.extraSystem}` : system },
    ...past,
    { role: 'user', content: userText },
  ];
  const tools = toolSchemas(spec.tools);
  const toolsUsed: string[] = [];

  for (let round = 0; round < MAX_ROUNDS; round++) {
    const { message } = await complete(ctx.env, { tier: spec.tier, messages, tools });
    messages.push(message);
    if (!message.tool_calls?.length) {
      return { reply: (message.content ?? '').trim(), toolsUsed };
    }
    for (const call of message.tool_calls) {
      toolsUsed.push(call.function.name);
      const result = await runTool(call.function.name, call.function.arguments, ctx);
      messages.push({ role: 'tool', tool_call_id: call.id, content: result });
    }
  }

  // Out of rounds: ask for a final answer without tools.
  const { message } = await complete(ctx.env, {
    tier: spec.tier,
    messages: [...messages, { role: 'user', content: '(Stop using tools now and give your best final answer.)' }],
  });
  return { reply: (message.content ?? '').trim(), toolsUsed };
}

export { parseJsonLoose };
