// Confirm cards created while the app UI was closed (headless wake) are parked in SQLite
// and shown the next time the app opens — so "ready to confirm" is never a dead end.

import type { SQLiteDatabase } from 'expo-sqlite';
import type { PendingReplyAction } from '../ai/tools';
import type { BrainDeviceAction } from './brain';
import { getSetting, setSetting } from './db';

type Parked = { replies: PendingReplyAction[]; actions: BrainDeviceAction[] };
const KEY = 'parked_confirm_cards';

export async function parkCards(db: SQLiteDatabase, replies: PendingReplyAction[] = [], actions: BrainDeviceAction[] = []) {
  if (!replies.length && !actions.length) return;
  const cur = await takeParkedCards(db);
  const next: Parked = { replies: [...cur.replies, ...replies].slice(-10), actions: [...cur.actions, ...actions].slice(-10) };
  await setSetting(db, KEY, JSON.stringify(next));
}

export async function takeParkedCards(db: SQLiteDatabase): Promise<Parked> {
  const raw = await getSetting(db, KEY);
  if (!raw) return { replies: [], actions: [] };
  await setSetting(db, KEY, '');
  try {
    const p = JSON.parse(raw) as Partial<Parked>;
    return { replies: p.replies ?? [], actions: p.actions ?? [] };
  } catch {
    return { replies: [], actions: [] };
  }
}
