// FRIDAY's brain loop: build the persona, send the conversation to Gemini,
// run any tools it asks for, repeat until it answers in plain text.

import type { SQLiteDatabase } from 'expo-sqlite';
import { generateContent, textOf, type Content, type Part } from './gemini';
import { runTool, toolDeclarations } from './tools';
import { addMessage, getMemories, getRecentMessages } from '../lib/db';
import type { AppSettings } from '../lib/settings';

const MAX_TOOL_ROUNDS = 5;
const HISTORY_LIMIT = 40;
const REQUEST_TIMEOUT_MS = 120_000;

export async function buildSystemPrompt(db: SQLiteDatabase, settings: AppSettings) {
  const { profile } = settings;
  const memories = await getMemories(db);
  const name = profile.userName.trim() || 'Boss';

  return [
    `You are FRIDAY, ${name}'s personal AI assistant, inspired by Tony Stark's FRIDAY.`,
    'Personality: warm, sharp, slightly witty, always loyal. Address the user by name occasionally.',
    'Style: short and clear. Replies are often read aloud, so avoid markdown tables, code blocks and long lists unless asked.',
    'Act like a well-trained personal assistant: anticipate needs, suggest the next action, and learn the user\'s preferences.',
    'When the user shares a lasting fact or preference, call save_memory. Never invent facts about the user.',
    'Use get_current_time for anything date/time related and get_weather for weather. Do not guess.',
    '',
    '## About the user',
    `Name: ${name}`,
    profile.aboutMe.trim() ? `About: ${profile.aboutMe.trim()}` : 'About: (not filled in yet)',
    profile.replyStyle.trim()
      ? `How they like replies written on their behalf: ${profile.replyStyle.trim()}`
      : 'Reply style on their behalf: (not set yet)',
    '',
    '## Saved memories (id: fact)',
    memories.length ? memories.map((m) => `${m.id}: ${m.fact}`).join('\n') : '(none yet)',
  ].join('\n');
}

/** History for the model: recent turns, starting at a plain user message. */
async function loadHistory(db: SQLiteDatabase): Promise<Content[]> {
  const rows = await getRecentMessages(db, HISTORY_LIMIT);
  const contents = rows.map((r) => JSON.parse(r.content) as Content);
  // Don't start mid tool-exchange (a functionResponse without its call breaks the request).
  const start = contents.findIndex(
    (c) => c.role === 'user' && c.parts.some((p) => typeof p.text === 'string'),
  );
  return start === -1 ? [] : contents.slice(start);
}

export type AskResult = { text: string; toolsUsed: string[] };

export async function askFriday(opts: {
  db: SQLiteDatabase;
  apiKey: string;
  settings: AppSettings;
  userText: string;
  signal?: AbortSignal;
}): Promise<AskResult> {
  const { db, apiKey, settings, userText } = opts;

  // Timeout + external cancel in one signal.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  const onCancel = () => controller.abort();
  opts.signal?.addEventListener('abort', onCancel);

  try {
    const userContent: Content = { role: 'user', parts: [{ text: userText }] };
    await addMessage(db, 'user', userContent, userText);

    const contents = await loadHistory(db);
    const toolsUsed: string[] = [];

    for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
      // Rebuild each round: a tool (e.g. save_memory) may have changed the memory list.
      const system = await buildSystemPrompt(db, settings);
      const reply = await generateContent({
        apiKey,
        model: settings.model,
        system,
        contents,
        tools: toolDeclarations,
        signal: controller.signal,
      });

      const calls = reply.parts.filter((p) => p.functionCall);
      const text = textOf(reply);
      contents.push(reply);
      await addMessage(db, 'model', reply, calls.length ? null : text || '…');

      if (!calls.length) return { text: text || '…', toolsUsed };

      const responses: Part[] = [];
      for (const p of calls) {
        const call = p.functionCall!;
        toolsUsed.push(call.name);
        const result = await runTool(call.name, call.args ?? {}, { db });
        responses.push({
          functionResponse: { name: call.name, response: result, ...(call.id ? { id: call.id } : {}) },
        });
      }
      const toolTurn: Content = { role: 'user', parts: responses };
      contents.push(toolTurn);
      await addMessage(db, 'user', toolTurn, null);
    }

    return { text: 'I got stuck using my tools. Could you rephrase that?', toolsUsed };
  } catch (e) {
    if ((e as Error).name === 'AbortError') {
      throw new Error(opts.signal?.aborted ? 'Cancelled.' : 'Gemini took too long to answer. Try a faster model in Settings.');
    }
    throw e;
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onCancel);
  }
}
