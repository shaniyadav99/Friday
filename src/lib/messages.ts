// Phase 2: messages captured from phone notifications (WhatsApp, SMS, …).

import type { SQLiteDatabase } from 'expo-sqlite';
import FridayNotifications, { type CapturedMessage } from '../../modules/friday-notifications';

export const SUPPORTED_APPS: { pkg: string; name: string }[] = [
  { pkg: 'com.whatsapp', name: 'WhatsApp' },
  { pkg: 'com.whatsapp.w4b', name: 'WhatsApp Business' },
  { pkg: 'com.google.android.apps.messaging', name: 'Google Messages (SMS)' },
  { pkg: 'com.samsung.android.messaging', name: 'Samsung Messages (SMS)' },
  { pkg: 'org.telegram.messenger', name: 'Telegram' },
  { pkg: 'com.instagram.android', name: 'Instagram' },
];

export function appName(pkg: string) {
  return SUPPORTED_APPS.find((a) => a.pkg === pkg)?.name.replace(/ \(SMS\)$/, '') ?? pkg;
}

/** true when this build contains the native notification module (not Expo Go). */
export const nativeAvailable = FridayNotifications !== null;

export type IncomingMessage = {
  id: string;
  notif_key: string;
  app: string;
  conversation: string;
  sender: string;
  text: string;
  is_group: number;
  can_reply: number;
  timestamp: number;
  status: 'new' | 'replied' | 'ignored';
};

export type Conversation = {
  app: string;
  conversation: string;
  isGroup: boolean;
  messages: IncomingMessage[]; // oldest → newest, only status 'new'
  latestKey: string;
  canReply: boolean;
  lastAt: number;
};

/** Move messages captured by the native service into SQLite. Returns how many were new. */
export async function syncCapturedMessages(db: SQLiteDatabase): Promise<number> {
  if (!FridayNotifications) return 0;
  const captured: CapturedMessage[] = await FridayNotifications.drainPending();
  let added = 0;
  for (const m of captured) {
    const r = await db.runAsync(
      `INSERT OR IGNORE INTO incoming_messages
        (id, notif_key, app, conversation, sender, text, is_group, can_reply, timestamp)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      m.id,
      m.key,
      m.app,
      m.conversation,
      m.sender,
      m.text,
      m.isGroup ? 1 : 0,
      m.canReply ? 1 : 0,
      Math.round(m.timestamp),
    );
    added += r.changes;
    // Newer notification for the same chat → use its key for replying.
    await db.runAsync(
      'UPDATE incoming_messages SET notif_key = ?, can_reply = ? WHERE app = ? AND conversation = ? AND status = ?',
      m.key,
      m.canReply ? 1 : 0,
      m.app,
      m.conversation,
      'new',
    );
  }
  return added;
}

/** Unhandled messages grouped by chat, newest chat first. */
export async function getOpenConversations(db: SQLiteDatabase): Promise<Conversation[]> {
  const rows = await db.getAllAsync<IncomingMessage>(
    "SELECT * FROM incoming_messages WHERE status = 'new' ORDER BY timestamp ASC",
  );
  const map = new Map<string, Conversation>();
  for (const r of rows) {
    const id = `${r.app}|${r.conversation}`;
    let c = map.get(id);
    if (!c) {
      c = { app: r.app, conversation: r.conversation, isGroup: !!r.is_group, messages: [], latestKey: r.notif_key, canReply: false, lastAt: 0 };
      map.set(id, c);
    }
    c.messages.push(r);
    c.latestKey = r.notif_key;
    c.canReply = !!r.can_reply;
    c.lastAt = r.timestamp;
  }
  return [...map.values()].sort((a, b) => b.lastAt - a.lastAt);
}

export async function setConversationStatus(
  db: SQLiteDatabase,
  app: string,
  conversation: string,
  status: 'replied' | 'ignored',
) {
  await db.runAsync(
    "UPDATE incoming_messages SET status = ? WHERE app = ? AND conversation = ? AND status = 'new'",
    status,
    app,
    conversation,
  );
}

/** Recent messages (any status), for FRIDAY's chat tool. */
export async function getRecentIncoming(db: SQLiteDatabase, opts: { contains?: string; limit?: number }) {
  const limit = Math.min(opts.limit ?? 20, 50);
  if (opts.contains) {
    const like = `%${opts.contains}%`;
    return db.getAllAsync<IncomingMessage>(
      'SELECT * FROM incoming_messages WHERE conversation LIKE ? OR sender LIKE ? ORDER BY timestamp DESC LIMIT ?',
      like,
      like,
      limit,
    );
  }
  return db.getAllAsync<IncomingMessage>('SELECT * FROM incoming_messages ORDER BY timestamp DESC LIMIT ?', limit);
}

/* ----------------------------- replies ----------------------------- */

export type SentReply = { incoming_text: string; reply_text: string; conversation: string };

export async function saveSentReply(
  db: SQLiteDatabase,
  r: { app: string; conversation: string; incomingText: string; replyText: string; wasEdited: boolean },
) {
  await db.runAsync(
    `INSERT INTO sent_replies (app, conversation, incoming_text, reply_text, was_edited, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    r.app,
    r.conversation,
    r.incomingText,
    r.replyText,
    r.wasEdited ? 1 : 0,
    Date.now(),
  );
}

/** Your past replies: same chat first, then others — used as style examples. */
export async function getStyleExamples(db: SQLiteDatabase, conversation: string, limit = 8) {
  const same = await db.getAllAsync<SentReply>(
    'SELECT incoming_text, reply_text, conversation FROM sent_replies WHERE conversation = ? ORDER BY created_at DESC LIMIT ?',
    conversation,
    limit,
  );
  if (same.length >= limit) return same;
  const others = await db.getAllAsync<SentReply>(
    'SELECT incoming_text, reply_text, conversation FROM sent_replies WHERE conversation != ? ORDER BY created_at DESC LIMIT ?',
    conversation,
    limit - same.length,
  );
  return [...same, ...others];
}

/** Recent replies the user manually edited, so FRIDAY learns preferred phrasing. */
export async function getRecentEditedReplies(db: SQLiteDatabase, limit = 6) {
  return db.getAllAsync<SentReply>(
    'SELECT incoming_text, reply_text, conversation FROM sent_replies WHERE was_edited = 1 ORDER BY created_at DESC LIMIT ?',
    limit,
  );
}

/** Send through the notification's quick-reply action. */
export async function sendQuickReply(notifKey: string, text: string) {
  if (!FridayNotifications) throw new Error('Needs the FRIDAY development build (not Expo Go).');
  if (!FridayNotifications.isListenerConnected()) {
    throw new Error('Notification access is off or not connected yet. Enable it in Settings → Messages.');
  }
  const ok = await FridayNotifications.reply(notifKey, text);
  if (!ok) {
    throw new Error('Could not reply: the notification is gone (opened or swiped away). Reply in the app instead.');
  }
}
