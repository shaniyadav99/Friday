// Local storage for FRIDAY: chat history, long-term memories and simple settings.
// Everything stays on the phone (SQLite).

import type { SQLiteDatabase } from 'expo-sqlite';

export const DB_NAME = 'friday.db';
const SCHEMA_VERSION = 1;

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
  const r = await db.runAsync(
    'INSERT INTO memories (fact, created_at) VALUES (?, ?)',
    fact.trim(),
    Date.now(),
  );
  return r.lastInsertRowId;
}

export async function getMemories(db: SQLiteDatabase) {
  return db.getAllAsync<Memory>('SELECT * FROM memories ORDER BY id ASC');
}

export async function deleteMemory(db: SQLiteDatabase, id: number) {
  await db.runAsync('DELETE FROM memories WHERE id = ?', id);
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
