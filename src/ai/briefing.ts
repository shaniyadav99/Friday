// Proactive intern briefing: summarizes missed calls, unread messages, phone alerts,
// and due reminders into a natural spoken/written update.

import type { SQLiteDatabase } from 'expo-sqlite';
import { buildSystemPrompt } from './assistant';
import { textOf } from './gemini';
import { generateAiContent, type AiCredentials } from './provider';
import { addMessage } from '../lib/db';
import { appName } from '../lib/messages';
import { getPhoneSnapshot, markPhoneActivitySeen, syncAllPhoneActivity } from '../lib/phone';
import type { AppSettings } from '../lib/settings';

export async function buildQuickOfflineBriefing(db: SQLiteDatabase, settings: AppSettings): Promise<string | null> {
  const snap = await getPhoneSnapshot(db);
  const name = settings.profile.userName.trim() || 'Boss';
  const parts: string[] = [];

  if (snap.unseenMissedCalls.length > 0) {
    const callers = [...new Set(snap.unseenMissedCalls.map((c) => c.name || c.number || 'someone'))];
    parts.push(`missed calls from ${callers.slice(0, 3).join(', ')}`);
  }
  if (snap.openConversations.length > 0) {
    const chats = snap.openConversations.slice(0, 3).map((c) => `${c.conversation} (${appName(c.app)})`);
    parts.push(`unread messages from ${chats.join(', ')}`);
  }
  const dueSoon = snap.pendingReminders.filter((r) => r.due_at <= Date.now() + 2 * 60 * 60_000);
  if (dueSoon.length > 0) {
    parts.push(`upcoming reminder: ${dueSoon[0].title}`);
  }

  if (!parts.length) return null;
  return `Hey ${name}, quick update — you have ${parts.join(', and ')}. Want me to handle any of these?`;
}

export async function runProactiveBriefing(opts: {
  db: SQLiteDatabase;
  creds?: AiCredentials;
  apiKey?: string | null;
  settings: AppSettings;
  force?: boolean;
}): Promise<string | null> {
  const { db, settings, force } = opts;
  const creds: AiCredentials = opts.creds ?? { geminiKey: opts.apiKey };
  const hasAi = Boolean(creds.groqKey || creds.geminiKey || creds.apiKey);
  await syncAllPhoneActivity(db);
  const snap = await getPhoneSnapshot(db);

  const hasActivity =
    snap.unseenMissedCalls.length > 0 ||
    snap.openConversations.length > 0 ||
    snap.pendingReminders.length > 0 ||
    snap.recentPhoneEvents.some((e) => e.seen === 0);

  if (!hasActivity && !force) return null;

  const fallback = await buildQuickOfflineBriefing(db, settings);
  if (!hasAi || !force) {
    if (fallback) {
      await addMessage(db, 'model', { role: 'model', parts: [{ text: fallback }] }, fallback);
      await markPhoneActivitySeen(db);
    }
    return fallback;
  }

  try {
    const system = await buildSystemPrompt(db, settings);
    const eventsText = snap.recentPhoneEvents
      .slice(0, 8)
      .map((e) => `- ${e.app}: ${e.title}${e.text ? ` — ${e.text}` : ''}`)
      .join('\n');

    const prompt = [
      'Give the user a concise, human-like intern briefing right now (2–4 natural sentences max, ready to be spoken aloud).',
      'Highlight what needs attention first (missed calls, VIP messages, due reminders, notable phone notifications) and suggest the next step.',
      eventsText ? `Recent phone notifications:\n${eventsText}` : '',
      !hasActivity ? 'Nothing urgent right now — give a short friendly check-in and ask how you can help or what to learn today.' : '',
    ]
      .filter(Boolean)
      .join('\n');

    const reply = await generateAiContent({
      creds,
      settings,
      system,
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
    });
    const text = textOf(reply) || fallback || 'All caught up — nothing urgent on your phone right now.';
    await addMessage(db, 'model', reply, text);
    await markPhoneActivitySeen(db);
    return text;
  } catch {
    if (fallback) {
      await addMessage(db, 'model', { role: 'model', parts: [{ text: fallback }] }, fallback);
      await markPhoneActivitySeen(db);
    }
    return fallback;
  }
}
