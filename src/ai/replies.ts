// Drafts a reply in the user's learned style + person relationship tone.

import type { SQLiteDatabase } from 'expo-sqlite';
import { textOf } from './gemini';
import { generateAiContent, type AiCredentials } from './provider';
import { findPerson, getRecentMemories } from '../lib/db';
import {
  appName,
  getRecentEditedReplies,
  getStyleExamples,
  type Conversation,
} from '../lib/messages';
import type { AppSettings } from '../lib/settings';
import { describeStyle, reuseReply, similarReplies, styleProfile } from './replyStyle';

export type Draft = { summary: string; reply: string };

export async function draftReply(opts: {
  db: SQLiteDatabase;
  creds?: AiCredentials;
  apiKey?: string | null;
  settings: AppSettings;
  conversation: Conversation;
  hint?: string;
  signal?: AbortSignal;
}): Promise<Draft> {
  const { db, settings, conversation: c } = opts;
  const creds: AiCredentials = opts.creds ?? { geminiKey: opts.apiKey };
  const lastIncoming = c.messages[c.messages.length - 1]?.text ?? '';
  const [memories, recentExamples, edits, person, profile, similar] = await Promise.all([
    getRecentMemories(db, 40),
    getStyleExamples(db, c.conversation),
    getRecentEditedReplies(db, 4),
    findPerson(db, c.conversation),
    styleProfile(db),
    similarReplies(db, c.conversation, c.messages.slice(-3).map((m) => m.text).join(' '), 6),
  ]);
  // Most relevant past replies first (own reply-style model), then recent ones for this chat.
  const seen = new Set<string>();
  const examples = [...similar.filter((x) => x.sim > 0.05), ...recentExamples]
    .filter((e) => {
      const key = `${e.incoming_text}|${e.reply_text}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 8);
  const styleLine = describeStyle(profile);
  const name = settings.profile.userName.trim() || 'the user';

  const system = [
    `You are FRIDAY, ${name}'s personal assistant. Draft a reply that ${name} will send from their own ${appName(c.app)} account.`,
    `Write exactly as ${name} would: same language mix (e.g. Hinglish if they use it), tone, length, emoji habits. Never mention you are an AI.`,
    'If the message needs information you do not have (a date, a yes/no decision), write a natural short reply that asks or defers instead of inventing facts.',
    '',
    `How ${name} likes to reply: ${settings.profile.replyStyle.trim() || '(not specified; keep it short and natural)'}`,
    styleLine ? `Measured style: ${styleLine}` : '',
    settings.profile.aboutMe.trim() ? `About ${name}: ${settings.profile.aboutMe.trim()}` : '',
    person
      ? `About ${c.conversation}: ${person.relationship || 'contact'}` +
        `${person.reply_tone ? `; preferred tone: ${person.reply_tone}` : ''}` +
        `${person.notes ? `; notes: ${person.notes}` : ''}`
      : '',
    memories.length ? `Things to remember about ${name}:\n${memories.map((m) => `- ${m.fact}`).join('\n')}` : '',
    examples.length
      ? `Past replies ${name} actually sent (match this style):\n` +
        examples.map((e) => `[${e.conversation}] They: "${e.incoming_text}" → ${name}: "${e.reply_text}"`).join('\n')
      : '',
    edits.length
      ? `Corrections ${name} made to earlier drafts:\n` +
        edits.map((e) => `[${e.conversation}] "${e.incoming_text}" → "${e.reply_text}"`).join('\n')
      : '',
    '',
    'Respond with exactly two lines:',
    'SUMMARY: <one short sentence: what they want / why it matters>',
    'REPLY: <the reply text only>',
  ]
    .filter(Boolean)
    .join('\n');

  const chat = c.messages
    .slice(-15)
    .map((m) => `${c.isGroup ? m.sender : 'They'}: ${m.text}`)
    .join('\n');

  const prompt =
    `Chat: ${c.conversation}${c.isGroup ? ' (group)' : ''} on ${appName(c.app)}\n` +
    `New messages:\n${chat}` +
    (opts.hint ? `\n\n${name}'s instruction for this reply: ${opts.hint}` : '');

  let reply;
  try {
    reply = await generateAiContent({
      creds,
      settings,
      system,
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      signal: opts.signal,
    });
  } catch (e) {
    // No AI available: fall back to what they actually said last time to a near-identical message.
    const reused = reuseReply(similar);
    if (reused && (e as Error).name !== 'AbortError') {
      return { summary: `Reused your earlier reply to a similar message: "${lastIncoming.slice(0, 60)}"`, reply: reused };
    }
    throw e;
  }

  const out = textOf(reply);
  const summary = out.match(/SUMMARY:\s*(.+)/i)?.[1]?.trim() ?? '';
  const draft = out.match(/REPLY:\s*([\s\S]+)/i)?.[1]?.trim() ?? out.trim();
  return { summary, reply: draft.replace(/^"|"$/g, '') };
}
