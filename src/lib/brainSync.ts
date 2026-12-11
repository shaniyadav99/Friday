// Coordinates periodic + foreground sync between phone sensors / Health Connect and FRIDAY Brain:
// - B4: uploads batched notification, call, screen_on, unlock, and app_open events to /events
// - B5: uploads incremental Health Connect wristband samples to /health
// - B6: drains /outbox, posts local notifications, and speaks when voice is on outside quiet hours

import { AppRegistry } from 'react-native';
import { openDatabaseAsync, type SQLiteDatabase } from 'expo-sqlite';
import FridayNotifications from '../../modules/friday-notifications';
import {
  drainBrainOutbox,
  flushBrainQueue,
  postEvents,
  postHealth,
  type BrainEvent,
  type BrainOutboxItem,
} from './brain';
import { DB_NAME, getSetting, migrate, setSetting } from './db';
import { appName } from './messages';
import { syncAllPhoneActivity } from './phone';
import { getBrainConfig, loadSettings, type AppSettings } from './settings';
import { speak } from './speech';

const LAST_EVENT_TS_KEY = 'brain_last_event_ts';
/** JSON { at, ok, eventsSent?, healthSent?, outbox?, error? } — read by Diagnostics. */
export const LAST_SYNC_KEY = 'brain_last_sync';

let syncInFlight: Promise<BrainSyncSummary> | null = null;
let headlessDbPromise: Promise<SQLiteDatabase> | null = null;
let registered = false;

export type BrainSyncSummary = {
  eventsSent: number;
  healthSent: number;
  outboxItems: BrainOutboxItem[];
};

function isQuietHoursLocal(now = new Date()): boolean {
  const h = now.getHours();
  return h >= 23 || h < 7;
}

async function getHeadlessDb(): Promise<SQLiteDatabase> {
  if (!headlessDbPromise) {
    headlessDbPromise = (async () => {
      const db = await openDatabaseAsync(DB_NAME);
      await migrate(db);
      return db;
    })();
  }
  return headlessDbPromise;
}

async function collectSqlEventsSince(
  db: SQLiteDatabase,
  sinceMs: number,
  shareText = true,
): Promise<{ events: BrainEvent[]; maxTs: number }> {
  // Privacy (C7): with sharing off, only who / which app / when leaves the phone.
  const txt = (s: string, n: number) => (shareText ? s.slice(0, n) : '');
  const [phoneEvts, msgEvts, callEvts, replies] = await Promise.all([
    db.getAllAsync<{ app: string; title: string; text: string; timestamp: number }>(
      'SELECT app, title, text, timestamp FROM phone_events WHERE timestamp > ? ORDER BY timestamp ASC LIMIT 200',
      sinceMs,
    ),
    db.getAllAsync<{ app: string; sender: string; text: string; timestamp: number }>(
      'SELECT app, sender, text, timestamp FROM incoming_messages WHERE timestamp > ? ORDER BY timestamp ASC LIMIT 200',
      sinceMs,
    ),
    db.getAllAsync<{ call_type: string; name: string; number: string; timestamp: number }>(
      'SELECT call_type, name, number, timestamp FROM call_events WHERE timestamp > ? ORDER BY timestamp ASC LIMIT 100',
      sinceMs,
    ),
    // Replies the user really sent — the brain learns their writing style per person from these.
    db.getAllAsync<{ app: string; conversation: string; incoming_text: string; reply_text: string; was_edited: number; created_at: number }>(
      'SELECT app, conversation, incoming_text, reply_text, was_edited, created_at FROM sent_replies WHERE created_at > ? ORDER BY created_at ASC LIMIT 100',
      sinceMs,
    ),
  ]);

  const events: BrainEvent[] = [];
  let maxTs = sinceMs;

  for (const e of phoneEvts) {
    if (e.timestamp > maxTs) maxTs = e.timestamp;
    events.push({
      type: 'notification',
      ts: e.timestamp,
      data: { app: e.app, title: e.title, text: txt(e.text, 140) },
    });
  }
  for (const m of msgEvts) {
    if (m.timestamp > maxTs) maxTs = m.timestamp;
    events.push({
      type: 'notification',
      ts: m.timestamp,
      data: { app: appName(m.app), title: m.sender, text: txt(m.text, 140) },
    });
  }
  for (const c of callEvts) {
    if (c.timestamp > maxTs) maxTs = c.timestamp;
    events.push({
      type: 'call',
      ts: c.timestamp,
      data: { direction: c.call_type, name: c.name || c.number || 'Unknown' },
    });
  }
  for (const r of replies) {
    if (r.created_at > maxTs) maxTs = r.created_at;
    events.push({
      type: 'reply_sent',
      ts: r.created_at,
      data: {
        app: appName(r.app),
        name: r.conversation,
        incoming: txt(r.incoming_text, 200),
        reply: txt(r.reply_text, 400),
        edited: r.was_edited === 1,
      },
    });
  }
  return { events, maxTs };
}

export async function syncBrainNow(
  db: SQLiteDatabase,
  settings: AppSettings | null,
  opts: { speakOutbox?: boolean } = {},
): Promise<BrainSyncSummary> {
  if (syncInFlight) return syncInFlight;

  syncInFlight = (async (): Promise<BrainSyncSummary> => {
    const cfg = await getBrainConfig();
    if (!cfg.configured) {
      return { eventsSent: 0, healthSent: 0, outboxItems: [] };
    }

    await flushBrainQueue(db).catch(() => 0);

    // 1. Drain native calls, notifications, screen_on/unlock, and UsageStats app_open events.
    if (FridayNotifications) {
      await syncAllPhoneActivity(db, settings?.profile.userName).catch(() => {});
    }

    const lastStr = await getSetting(db, LAST_EVENT_TS_KEY);
    const defaultSince = Date.now() - 6 * 3_600_000;
    const sinceMs = lastStr ? Math.max(Number(lastStr) || defaultSince, Date.now() - 7 * 86_400_000) : defaultSince;

    const [{ events: sqlEvents, maxTs }, activityEvents, appOpenEvents] = await Promise.all([
      collectSqlEventsSince(db, sinceMs, settings?.shareMessageText ?? true),
      FridayNotifications?.drainActivityEvents().catch(() => []) ?? Promise.resolve([]),
      FridayNotifications?.getNewAppOpenEvents().catch(() => []) ?? Promise.resolve([]),
    ]);

    const allEvents: BrainEvent[] = [
      ...sqlEvents,
      ...activityEvents.map((e) => ({ type: e.type, ts: e.ts, data: e.data })),
      ...appOpenEvents.map((e) => ({ type: e.type, ts: e.ts, data: e.data })),
    ];

    let eventsSent = 0;
    if (allEvents.length > 0) {
      const res = await postEvents(db, allEvents);
      eventsSent = res.stored;
      const nextCursor = Math.max(maxTs, ...allEvents.map((e) => e.ts));
      await setSetting(db, LAST_EVENT_TS_KEY, String(Math.round(nextCursor)));
    } else if (!lastStr) {
      await setSetting(db, LAST_EVENT_TS_KEY, String(Date.now()));
    }

    // 2. Sync Health Connect wristband metrics incrementally.
    let healthSent = 0;
    if (FridayNotifications) {
      const samples = await FridayNotifications.syncHealthConnectChanges().catch(() => []);
      if (samples.length > 0) {
        const res = await postHealth(db, samples);
        healthSent = res.stored;
      }
    }

    // 3. Poll /outbox, notify locally, and speak if voice is enabled outside quiet hours.
    const outboxItems = await drainBrainOutbox().catch(() => [] as BrainOutboxItem[]);
    const quiet = isQuietHoursLocal();
    const canSpeak = (opts.speakOutbox ?? true) && Boolean(settings?.speakReplies);

    for (const item of outboxItems) {
      const urgent = item.priority === 'urgent' || item.priority === 'high';
      FridayNotifications?.postBrainNotification(8000 + (item.id % 1000), item.title || 'FRIDAY', item.body, urgent);
      if (canSpeak && (!quiet || item.priority === 'urgent')) {
        await speak(item.body).catch(() => {});
      }
    }

    await setSetting(
      db,
      LAST_SYNC_KEY,
      JSON.stringify({ at: Date.now(), ok: true, eventsSent, healthSent, outbox: outboxItems.length }),
    ).catch(() => {});
    return { eventsSent, healthSent, outboxItems };
  })()
    .catch(async (e: unknown) => {
      // Remember the failure so Settings → Diagnostics can show it.
      await setSetting(db, LAST_SYNC_KEY, JSON.stringify({ at: Date.now(), ok: false, error: (e as Error)?.message ?? String(e) })).catch(() => {});
      throw e;
    })
    .finally(() => {
    syncInFlight = null;
  });

  return syncInFlight;
}

async function runHeadlessBrainSync() {
  try {
    const cfg = await getBrainConfig();
    if (!cfg.configured) return;
    const db = await getHeadlessDb();
    const settings = await loadSettings(db);
    await syncBrainNow(db, settings, { speakOutbox: true });
  } catch (e) {
    console.warn('[FRIDAY brain sync error]', (e as Error)?.message ?? e);
  }
}

export function registerBrainSyncTask() {
  if (registered) return;
  registered = true;
  AppRegistry.registerHeadlessTask('FridayBrainSyncTask', () => runHeadlessBrainSync);
}
