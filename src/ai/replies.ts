// Drafts a reply in the user's learned style + person relationship tone.

import type { SQLiteDatabase } from 'expo-sqlite';
import { textOf } from './gemini';
import { generateAiContent, type AiCredentials } from './provider';
import { findPerson, getMemories } from '../lib/db';
import {
  appName,
  getRecentEditedReplies,
  getStyleExamples,
  type Conversation,
} from '../lib/messages';
import type { AppSettings } from '../lib/settings';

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
  const [memories, examples, edits, person] = await Promise.all([
    getMemories(db),
    getStyleExamples(db, c.conversation),
    getRecentEditedReplies(db, 4),
    findPerson(db, c.conversation),
  ]);
  const name = settings.profile.userName.trim() || 'the user';

  const system = [
    `You are FRIDAY, ${name}'s personal assistant. Draft a reply that ${name} will send from their own ${appName(c.app)} account.`,
    `Write exactly as ${name} would: same language mix (e.g. Hinglish if they use it), tone, length, emoji habits. Never mention you are an AI.`,
    'If the message needs information you do not have (a date, a yes/no decision), write a natural short reply that asks or defers instead of inventing facts.',
    '',
    `How ${name} likes to reply: ${settings.profile.replyStyle.trim() || '(not specified; keep it short and natural)'}`,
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

  const reply = await generateAiContent({
    creds,
    settings,
    system,
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    signal: opts.signal,
  });

  const out = textOf(reply);
  const summary = out.match(/SUMMARY:\s*(.+)/i)?.[1]?.trim() ?? '';
  const draft = out.match(/REPLY:\s*([\s\S]+)/i)?.[1]?.trim() ?? out.trim();
  return { summary, reply: draft.replace(/^"|"$/g, '') };
}
