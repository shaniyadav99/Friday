// Local storage for FRIDAY: chat history, long-term memories, people notebook,
// call events, phone notifications, reminders, and simple settings.
// Everything stays on the phone (SQLite).

import type { SQLiteDatabase } from 'expo-sqlite';

export const DB_NAME = 'friday.db';
const SCHEMA_VERSION = 5;

export async function migrate(db: SQLiteDatabase) {
  const row = await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version');
  const current = row?.user_version ?? 0;
  if (current >= SCHEMA_VERSION) return;

  if (current < 1) {
    await db.execAsync(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        role TEXT NOT NULL,            -- 'user' | 'model'
        content TEXT NOT NULL,         -- raw Gemini Content JSON (keeps tool calls + thought signatures)
        display_text TEXT,             -- what the chat UI shows (null = hidden, e.g. tool results)
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS memories (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        fact TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY NOT NULL,
        value TEXT NOT NULL
      );
    `);
  }

  if (current < 2) {
    await db.execAsync(`
      CREATE TABLE IF NOT EXISTS incoming_messages (
        id TEXT PRIMARY KEY NOT NULL,
        notif_key TEXT NOT NULL,
        app TEXT NOT NULL,
        conversation TEXT NOT NULL,
        sender TEXT NOT NULL,
        text TEXT NOT NULL,
        is_group INTEGER NOT NULL DEFAULT 0,
        can_reply INTEGER NOT NULL DEFAULT 0,
        timestamp INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'new'
      );
      CREATE INDEX IF NOT EXISTS idx_incoming_conv ON incoming_messages (app, conversation, timestamp);
      CREATE TABLE IF NOT EXISTS sent_replies (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        app TEXT NOT NULL,
        conversation TEXT NOT NULL,
        incoming_text TEXT NOT NULL,
        reply_text TEXT NOT NULL,
        was_edited INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_replies_conv ON sent_replies (conversation, created_at);
    `);
  }

  if (current < 3) {
    // Phase 3 / Intern brain: people notebook, calls, broader phone notifications, reminders.
    await db.execAsync(`
      CREATE TABLE IF NOT EXISTS people (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL UNIQUE COLLATE NOCASE,
        phone TEXT NOT NULL DEFAULT '',
        relationship TEXT NOT NULL DEFAULT '',
        priority TEXT NOT NULL DEFAULT 'normal', -- 'vip' | 'normal' | 'low'
        reply_tone TEXT NOT NULL DEFAULT '',
        notes TEXT NOT NULL DEFAULT '',
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS call_events (
        id TEXT PRIMARY KEY NOT NULL,
        number TEXT NOT NULL DEFAULT '',
        name TEXT NOT NULL DEFAULT '',
        call_type TEXT NOT NULL, -- 'incoming' | 'missed' | 'answered' | 'outgoing' | 'rejected' | 'blocked' | 'other'
        timestamp INTEGER NOT NULL,
        duration_sec INTEGER NOT NULL DEFAULT 0,
        seen INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_calls_ts ON call_events (timestamp DESC);
      CREATE TABLE IF NOT EXISTS phone_events (
        id TEXT PRIMARY KEY NOT NULL,
        app TEXT NOT NULL,
        title TEXT NOT NULL DEFAULT '',
        text TEXT NOT NULL DEFAULT '',
        category TEXT NOT NULL DEFAULT '',
        timestamp INTEGER NOT NULL,
        seen INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_phone_events_ts ON phone_events (timestamp DESC);
      CREATE TABLE IF NOT EXISTS reminders (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        due_at INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending', -- 'pending' | 'done' | 'cancelled'
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_reminders_due ON reminders (status, due_at ASC);
    `);
  }

  if (current < 4) {
    // Clean up any prior wake-loop repetitions from messages history.
    await db.runAsync(
      "DELETE FROM messages WHERE display_text = 'Boss, what do you want me to do?' OR display_text = '🎙 Voice command'",
    );
  }

  if (current < 5) {
    await db.execAsync(`
      CREATE TABLE IF NOT EXISTS brain_queue (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        kind TEXT NOT NULL,            -- 'events' | 'health' | 'facts'
        payload TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
    `);
  }

  await db.execAsync(`PRAGMA user_version = ${SCHEMA_VERSION}`);
}

/* ----------------------------- messages ----------------------------- */

export type StoredMessage = {
  id: number;
  role: 'user' | 'model';
  content: string;
  display_text: string | null;
  created_at: number;
};

export async function addMessage(
  db: SQLiteDatabase,
  role: 'user' | 'model',
  content: unknown,
  displayText: string | null,
) {
  const r = await db.runAsync(
    'INSERT INTO messages (role, content, display_text, created_at) VALUES (?, ?, ?, ?)',
    role,
    JSON.stringify(content),
    displayText,
    Date.now(),
  );
  return r.lastInsertRowId;
}

/** Most recent messages, oldest first. */
export async function getRecentMessages(db: SQLiteDatabase, limit = 60) {
  const rows = await db.getAllAsync<StoredMessage>(
    'SELECT * FROM messages ORDER BY id DESC LIMIT ?',
    limit,
  );
  return rows.reverse();
}

export async function clearMessages(db: SQLiteDatabase) {
  await db.runAsync('DELETE FROM messages');
}

/* ----------------------------- memories ----------------------------- */

export type Memory = { id: number; fact: string; created_at: number };

export async function addMemory(db: SQLiteDatabase, fact: string) {
  const clean = fact.trim();
  const existing = await db.getFirstAsync<{ id: number }>(
    'SELECT id FROM memories WHERE lower(fact) = lower(?)',
    clean,
  );
  if (existing) return existing.id;
  const r = await db.runAsync(
    'INSERT INTO memories (fact, created_at) VALUES (?, ?)',
    clean,
    Date.now(),
  );
  return r.lastInsertRowId;
}

export async function getMemories(db: SQLiteDatabase) {
  return db.getAllAsync<Memory>('SELECT * FROM memories ORDER BY id ASC');
}

/** Newest `limit` memories (oldest first) — keeps prompts bounded (ROADMAP C6). */
export async function getRecentMemories(db: SQLiteDatabase, limit = 60) {
  return db.getAllAsync<Memory>('SELECT * FROM (SELECT * FROM memories ORDER BY id DESC LIMIT ?) ORDER BY id ASC', limit);
}

export async function deleteMemory(db: SQLiteDatabase, id: number) {
  await db.runAsync('DELETE FROM memories WHERE id = ?', id);
}

/* ----------------------------- people notebook ----------------------------- */

export type PersonProfile = {
  id: number;
  name: string;
  phone: string;
  relationship: string;
  priority: 'vip' | 'normal' | 'low';
  reply_tone: string;
  notes: string;
  updated_at: number;
};

export async function upsertPerson(
  db: SQLiteDatabase,
  p: {
    name: string;
    phone?: string;
    relationship?: string;
    priority?: 'vip' | 'normal' | 'low';
    replyTone?: string;
    notes?: string;
  },
) {
  const cleanName = p.name.trim();
  const existing = await db.getFirstAsync<PersonProfile>(
    'SELECT * FROM people WHERE lower(name) = lower(?)',
    cleanName,
  );
  const now = Date.now();
  if (existing) {
    await db.runAsync(
      `UPDATE people SET phone = ?, relationship = ?, priority = ?, reply_tone = ?, notes = ?, updated_at = ? WHERE id = ?`,
      p.phone?.trim() || existing.phone,
      p.relationship?.trim() || existing.relationship,
      p.priority || existing.priority,
      p.replyTone?.trim() || existing.reply_tone,
      p.notes?.trim() || existing.notes,
      now,
      existing.id,
    );
    return existing.id;
  }
  const r = await db.runAsync(
    `INSERT INTO people (name, phone, relationship, priority, reply_tone, notes, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    cleanName,
    p.phone?.trim() ?? '',
    p.relationship?.trim() ?? '',
    p.priority ?? 'normal',
    p.replyTone?.trim() ?? '',
    p.notes?.trim() ?? '',
    now,
  );
  return r.lastInsertRowId;
}

export async function getPeople(db: SQLiteDatabase) {
  return db.getAllAsync<PersonProfile>('SELECT * FROM people ORDER BY priority DESC, name ASC');
}

export async function findPerson(db: SQLiteDatabase, query: string) {
  const q = query.trim();
  if (!q) return null;
  const rows = await getPeople(db);
  const lower = q.toLowerCase();
  const exact = rows.find(
    (p) =>
      p.name.toLowerCase() === lower ||
      p.relationship.toLowerCase() === lower ||
      p.name.toLowerCase().includes(lower) ||
      lower.includes(p.name.toLowerCase()),
  );
  if (exact) return exact;
  const tokens = lower.split(/\s+/).filter((t) => t.length >= 2);
  if (!tokens.length) return null;
  return (
    rows.find((p) => {
      const target = `${p.name} ${p.relationship}`.toLowerCase();
      return tokens.some((tok) => target.includes(tok));
    }) ?? null
  );
}

export async function deletePerson(db: SQLiteDatabase, id: number) {
  await db.runAsync('DELETE FROM people WHERE id = ?', id);
}

/* ----------------------------- reminders ----------------------------- */

export type Reminder = {
  id: number;
  title: string;
  due_at: number;
  status: 'pending' | 'done' | 'cancelled';
  created_at: number;
};

export async function createReminder(db: SQLiteDatabase, title: string, dueAt: number) {
  const r = await db.runAsync(
    'INSERT INTO reminders (title, due_at, status, created_at) VALUES (?, ?, ?, ?)',
    title.trim(),
    Math.round(dueAt),
    'pending',
    Date.now(),
  );
  return r.lastInsertRowId;
}

export async function getPendingReminders(db: SQLiteDatabase) {
  return db.getAllAsync<Reminder>(
    "SELECT * FROM reminders WHERE status = 'pending' ORDER BY due_at ASC",
  );
}

export async function updateReminderStatus(
  db: SQLiteDatabase,
  id: number,
  status: 'done' | 'cancelled',
) {
  await db.runAsync('UPDATE reminders SET status = ? WHERE id = ?', status, id);
}

/* ----------------------------- settings ----------------------------- */

export async function getSetting(db: SQLiteDatabase, key: string) {
  const row = await db.getFirstAsync<{ value: string }>(
    'SELECT value FROM settings WHERE key = ?',
    key,
  );
  return row?.value ?? null;
}

export async function setSetting(db: SQLiteDatabase, key: string, value: string) {
  await db.runAsync(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    key,
    value,
  );
}

/* ----------------------------- brain offline queue ----------------------------- */

export type BrainQueueItem = {
  id: number;
  kind: 'events' | 'health' | 'facts';
  payload: string;
  created_at: number;
};

export async function enqueueBrainPayload(
  db: SQLiteDatabase,
  kind: BrainQueueItem['kind'],
  payload: unknown,
) {
  const r = await db.runAsync(
    'INSERT INTO brain_queue (kind, payload, created_at) VALUES (?, ?, ?)',
    kind,
    JSON.stringify(payload),
    Date.now(),
  );
  // Keep offline queue bounded to latest 200 batches.
  await db.runAsync(
    'DELETE FROM brain_queue WHERE id NOT IN (SELECT id FROM brain_queue ORDER BY id DESC LIMIT 200)',
  );
  return r.lastInsertRowId;
}

export async function getQueuedBrainPayloads(db: SQLiteDatabase, limit = 20) {
  return db.getAllAsync<BrainQueueItem>('SELECT * FROM brain_queue ORDER BY id ASC LIMIT ?', limit);
}

export async function deleteQueuedBrainPayload(db: SQLiteDatabase, id: number) {
  await db.runAsync('DELETE FROM brain_queue WHERE id = ?', id);
}
