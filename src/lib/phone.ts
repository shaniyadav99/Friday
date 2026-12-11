// Syncs calls, phone notifications, people hints, and permissions between Android and SQLite.

import { PermissionsAndroid, Platform } from 'react-native';
import type { SQLiteDatabase } from 'expo-sqlite';
import FridayNotifications, {
  type PermissionStatuses,
} from '../../modules/friday-notifications';
import { getPeople, getPendingReminders, type Reminder } from './db';
import { getOpenConversations, syncCapturedMessages, type Conversation } from './messages';

export type CallEvent = {
  id: string;
  number: string;
  name: string;
  call_type: string;
  timestamp: number;
  duration_sec: number;
  seen: number;
};

export type PhoneEvent = {
  id: string;
  app: string;
  title: string;
  text: string;
  category: string;
  timestamp: number;
  seen: number;
};

export type PhoneSnapshot = {
  openConversations: Conversation[];
  unseenMissedCalls: CallEvent[];
  recentCalls: CallEvent[];
  recentPhoneEvents: PhoneEvent[];
  pendingReminders: Reminder[];
};

const EMPTY_PERMS: PermissionStatuses = {
  notificationAccess: false,
  listenerConnected: false,
  phoneState: false,
  callLog: false,
  contacts: false,
  callPhone: false,
  recordAudio: false,
  postNotifications: false,
  overlay: false,
  accessibility: false,
  usageStats: false,
};

export function getPermissionStatuses(): PermissionStatuses {
  if (!FridayNotifications) return EMPTY_PERMS;
  return FridayNotifications.getPermissionStatuses();
}

export async function requestPhonePermissions(): Promise<PermissionStatuses> {
  if (Platform.OS !== 'android') return EMPTY_PERMS;
  const perms: (typeof PermissionsAndroid.PERMISSIONS)[keyof typeof PermissionsAndroid.PERMISSIONS][] = [
    PermissionsAndroid.PERMISSIONS.READ_PHONE_STATE,
    PermissionsAndroid.PERMISSIONS.READ_CALL_LOG,
    PermissionsAndroid.PERMISSIONS.READ_CONTACTS,
    PermissionsAndroid.PERMISSIONS.CALL_PHONE,
    PermissionsAndroid.PERMISSIONS.RECORD_AUDIO,
  ];
  if (Number(Platform.Version) >= 33 && PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS) {
    perms.push(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS);
  }
  await PermissionsAndroid.requestMultiple(perms);
  return getPermissionStatuses();
}

export async function syncPeopleHintsToNative(db: SQLiteDatabase) {
  if (!FridayNotifications) return;
  const people = await getPeople(db);
  FridayNotifications.syncPeopleHints(
    JSON.stringify(
      people.map((p) => ({
        name: p.name,
        phone: p.phone,
        relationship: p.relationship,
        priority: p.priority,
      })),
    ),
  );
}

export async function syncCalls(db: SQLiteDatabase): Promise<number> {
  if (!FridayNotifications) return 0;
  let added = 0;

  const [liveCalls, systemCalls] = await Promise.all([
    FridayNotifications.drainCalls(),
    FridayNotifications.getRecentCallLog(20),
  ]);

  for (const c of [...liveCalls, ...systemCalls]) {
    const r = await db.runAsync(
      `INSERT OR IGNORE INTO call_events (id, number, name, call_type, timestamp, duration_sec, seen)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      c.id,
      c.number ?? '',
      c.name ?? '',
      c.callType ?? 'incoming',
      Math.round(c.timestamp || Date.now()),
      Math.round(c.durationSec ?? 0),
      c.id.startsWith('calllog|') ? 1 : 0, // Historical call log entries don't spam as unseen live alerts.
    );
    added += r.changes;
  }
  return added;
}

export async function syncPhoneEvents(db: SQLiteDatabase): Promise<number> {
  if (!FridayNotifications) return 0;
  const events = await FridayNotifications.drainEvents();
  let added = 0;
  for (const e of events) {
    const r = await db.runAsync(
      `INSERT OR IGNORE INTO phone_events (id, app, title, text, category, timestamp, seen)
       VALUES (?, ?, ?, ?, ?, ?, 0)`,
      e.id,
      e.app ?? '',
      e.title ?? '',
      e.text ?? '',
      e.category ?? '',
      Math.round(e.timestamp || Date.now()),
    );
    added += r.changes;
  }
  return added;
}

export async function syncAllPhoneActivity(db: SQLiteDatabase, bossName?: string) {
  if (FridayNotifications && bossName?.trim()) {
    FridayNotifications.setBossName(bossName.trim());
  }
  await Promise.all([
    syncCapturedMessages(db),
    syncCalls(db),
    syncPhoneEvents(db),
    syncPeopleHintsToNative(db),
  ]);
}

export async function getRecentCalls(db: SQLiteDatabase, opts?: { contact?: string; limit?: number }) {
  const limit = Math.min(opts?.limit ?? 20, 50);
  if (opts?.contact) {
    const like = `%${opts.contact}%`;
    return db.getAllAsync<CallEvent>(
      'SELECT * FROM call_events WHERE name LIKE ? OR number LIKE ? ORDER BY timestamp DESC LIMIT ?',
      like,
      like,
      limit,
    );
  }
  return db.getAllAsync<CallEvent>('SELECT * FROM call_events ORDER BY timestamp DESC LIMIT ?', limit);
}

export async function getRecentPhoneEvents(db: SQLiteDatabase, opts?: { appOrTopic?: string; limit?: number }) {
  const limit = Math.min(opts?.limit ?? 25, 50);
  if (opts?.appOrTopic) {
    const like = `%${opts.appOrTopic}%`;
    return db.getAllAsync<PhoneEvent>(
      'SELECT * FROM phone_events WHERE app LIKE ? OR title LIKE ? OR text LIKE ? ORDER BY timestamp DESC LIMIT ?',
      like,
      like,
      like,
      limit,
    );
  }
  return db.getAllAsync<PhoneEvent>('SELECT * FROM phone_events ORDER BY timestamp DESC LIMIT ?', limit);
}

export async function markPhoneActivitySeen(db: SQLiteDatabase) {
  await Promise.all([
    db.runAsync('UPDATE call_events SET seen = 1 WHERE seen = 0'),
    db.runAsync('UPDATE phone_events SET seen = 1 WHERE seen = 0'),
  ]);
}

export async function getPhoneSnapshot(db: SQLiteDatabase): Promise<PhoneSnapshot> {
  const dayAgo = Date.now() - 24 * 60 * 60 * 1000;
  const [openConversations, unseenMissedCalls, recentCalls, recentPhoneEvents, pendingReminders] =
    await Promise.all([
      getOpenConversations(db),
      db.getAllAsync<CallEvent>(
        "SELECT * FROM call_events WHERE seen = 0 AND call_type IN ('missed', 'incoming') AND timestamp >= ? ORDER BY timestamp DESC LIMIT 10",
        dayAgo,
      ),
      db.getAllAsync<CallEvent>('SELECT * FROM call_events WHERE timestamp >= ? ORDER BY timestamp DESC LIMIT 10', dayAgo),
      db.getAllAsync<PhoneEvent>('SELECT * FROM phone_events WHERE timestamp >= ? ORDER BY timestamp DESC LIMIT 15', dayAgo),
      getPendingReminders(db),
    ]);

  return {
    openConversations,
    unseenMissedCalls,
    recentCalls,
    recentPhoneEvents,
    pendingReminders,
  };
}
