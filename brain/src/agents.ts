// The mind: one persona, five specialists. A cheap router picks who handles each turn;
// the specialist runs a tool loop with only its own tools.

import type { AgentName, ChatMessage, Env } from './types';
import type { Store } from './store';
import { complete, parseJsonLoose } from './llm';
import type { Tier } from './llm';
import { getProfile, history, recall, recentEpisodes } from './memory';
import { computeRoutine, describeRoutine } from './routine';
import { runTool, toolSchemas, type ToolContext } from './tools';
import { fmtLocal } from './time';

interface Specialist {
  tier: Tier;
  tools: string[];
  role: string;
}

const COMMON = ['remember', 'recall', 'forget', 'get_routine', 'schedule_checkin', 'list_checkins', 'cancel_checkin'];

export const SPECIALISTS: Record<AgentName, Specialist> = {
  companion: {
    tier: 'smart',
    tools: [...COMMON, 'list_goals', 'health_summary', 'recent_activity', 'web_search', 'request_phone_action'],
    role:
      'You are in COMPANION mode: everyday conversation, quick questions, emotional support, "what did I miss", reminders. ' +
      'Notice patterns across their life (sleep, mood, goals, people) and connect dots. ' +
      'For phone device actions (calling someone, opening an app, drafting a WhatsApp message, or going quiet), call request_phone_action so the phone shows a confirm card.',
  },
  coach: {
    tier: 'smart',
    tools: [...COMMON, 'set_goal', 'update_goal', 'list_goals', 'health_summary'],
    role:
      'You are in COACH mode. Help the user set clear goals, break them into small daily actions, and keep them accountable. ' +
      'Be honest, not a cheerleader: if they are slipping, say so kindly and propose the smallest next step. ' +
      'Plan around their real routine and energy (sleep, health). Schedule follow-up check-ins for commitments they make.',
  },
  teacher: {
    tier: 'smart',
    tools: [...COMMON, 'add_topic', 'review_topic', 'due_reviews', 'web_search', 'read_page'],
    role:
      'You are in TEACHER mode. Teach Socratically: find what they already know, explain with small concrete examples, then quiz. ' +
      'For coding / DSA practice problems give the approach and hints only — never the full solution or code skeleton unless they explicitly ask for it. ' +
      'Track topics with add_topic and record quiz results with review_topic so reviews are spaced over time.',
  },
  researcher: {
    tier: 'long',
    tools: ['web_search', 'read_page', 'save_note', 'search_notes', 'remember', 'recall', 'schedule_checkin'],
    role:
      'You are in RESEARCHER mode. Investigate properly: search, read the best sources, cross-check, then answer with a clear conclusion first and sources after. ' +
      'Say what is uncertain. For bigger questions save a note with save_note so the user can read it later.',
  },
  health: {
    tier: 'smart',
    tools: ['health_summary', 'health_series', 'recent_activity', 'remember', 'recall', 'get_routine', 'schedule_checkin'],
    role:
      'You are in HEALTH mode. Read the wearable data, explain it simply, compare with the user\'s own baseline, and suggest practical habits (sleep, movement, water, stress). ' +
      'You are not a doctor: never diagnose; for worrying readings or symptoms advise seeing a doctor, and for emergencies (chest pain, breathlessness, fainting) tell them to get help immediately.',
  },
};

const KEYWORDS: [AgentName, RegExp][] = [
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
export async function routeTurn(env: Env, text: string): Promise<AgentName> {
  for (const [agent, re] of KEYWORDS) if (re.test(text)) return agent;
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
    const word = (message.content ?? '').toLowerCase().match(/companion|coach|teacher|researcher|health/)?.[0];
    return (word as AgentName) ?? 'companion';
  } catch {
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
  const goals = store.all<{ id: number; title: string; progress: number }>(
    "SELECT id, title, progress FROM goals WHERE status = 'active' ORDER BY id LIMIT 8",
  );

  return [
    `You are FRIDAY, ${name}'s personal AI — part coach, teacher, researcher and companion. You know ${name} well and keep learning about them.`,
    'Personality: warm, sharp, honest, a little witty. Like a brilliant friend who genuinely cares, not a servile assistant. Never fake knowledge; say when unsure.',
    `Language: reply in the language the user uses (English, Hindi or Hinglish). When replying in Hindi write Devanagari script so text-to-speech sounds natural; keep names and technical terms in English.`,
    voice
      ? 'This reply will be SPOKEN: 1–3 short sentences, no markdown, no lists, no emojis.'
      : 'Keep replies concise. Light markdown is fine.',
    'Learning: whenever the user reveals a preference, fact, person, goal or correction, call remember (or forget for wrong facts). Do not announce that you are saving.',
    'Proactivity: if a follow-up later would help (they have an exam, interview, workout, deadline), use schedule_checkin.',
    '',
    SPECIALISTS[agent].role,
    '',
    `Current local time: ${fmtLocal(now, tz)} (${tz}).`,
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
