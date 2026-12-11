// Background Headless JS wake handler: runs when user closed/swiped FRIDAY away from Recents.

import { AppRegistry } from 'react-native';
import { File } from 'expo-file-system';
import { openDatabaseAsync, type SQLiteDatabase } from 'expo-sqlite';
import FridayNotifications from '../../modules/friday-notifications';
import { askFridayFromAudio } from '../ai/assistant';
import { DB_NAME, migrate } from './db';
import { getAiCredentials, loadSettings } from './settings';
import { speak } from './speech';
import { parkCards } from './pendingCards';

let dbPromise: Promise<SQLiteDatabase> | null = null;
let busy = false;

async function getHeadlessDb(): Promise<SQLiteDatabase> {
  if (!dbPromise) {
    dbPromise = (async () => {
      const db = await openDatabaseAsync(DB_NAME);
      await migrate(db);
      return db;
    })();
  }
  return dbPromise;
}

function captureOneFollowUpAudio(timeoutMs = 12_000): Promise<string | null> {
  return new Promise((resolve) => {
    let settled = false;
    let speechSub: { remove(): void } | undefined;
    let errSub: { remove(): void } | undefined;
    let ttsSub: { remove(): void } | undefined;

    const cleanup = () => {
      clearTimeout(timer);
      speechSub?.remove();
      errSub?.remove();
      ttsSub?.remove();
    };
    const finish = (val: string | null) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(val);
    };

    const timer = setTimeout(() => finish(null), timeoutMs);
    speechSub = FridayNotifications?.addListener('onSpeechAudio', ({ base64Wav }) => finish(base64Wav));
    errSub = FridayNotifications?.addListener('onSpeechError', () => finish(null));
    ttsSub = FridayNotifications?.addListener('onTtsDone', () => {
      setTimeout(() => {
        if (settled) return;
        FridayNotifications?.showIsland('listening', '', 0);
        const started = FridayNotifications?.startListening();
        if (!started) finish(null);
      }, 220);
    });
  });
}

async function runHeadlessWake(taskData: { wavPath?: string }) {
  if (busy || !taskData?.wavPath) return;
  busy = true;
  const wavFile = new File(taskData.wavPath);

  try {
    const base64Wav = await wavFile.base64();
    try {
      if (wavFile.exists) wavFile.delete();
    } catch {
    }

    const db = await getHeadlessDb();
    const [settings, creds] = await Promise.all([loadSettings(db), getAiCredentials()]);
    if (!settings.onboardingDone || !creds.hasAnyKey) {
      FridayNotifications?.hideIsland();
      return;
    }

    FridayNotifications?.showIsland('thinking', '', 0);
    const res = await askFridayFromAudio({
      db,
      creds,
      settings,
      base64Wav,
      isWake: true,
      isFollowUp: false,
    });

    if (res.ignored) {
      FridayNotifications?.hideIsland();
      return;
    }
    await parkCards(db, res.pendingReplies, res.actions);

    FridayNotifications?.showIsland('speaking', '', res.askTask ? 0 : 4000);
    if (res.askTask) {
      const followUpPromise = captureOneFollowUpAudio(14_000);
      await speak(res.text);
      const followWav = await followUpPromise;
      if (followWav) {
        FridayNotifications?.showIsland('thinking', '', 0);
        const followRes = await askFridayFromAudio({
          db,
          creds,
          settings,
          base64Wav: followWav,
          isWake: false,
          isFollowUp: true,
        });
        await parkCards(db, followRes.pendingReplies, followRes.actions);
        if (!followRes.ignored && followRes.text) {
          FridayNotifications?.showIsland('speaking', '', 4000);
          await speak(followRes.text);
        }
      }
      setTimeout(() => FridayNotifications?.hideIsland(), 650);
    } else {
      await speak(res.text);
      setTimeout(() => FridayNotifications?.hideIsland(), 650);
    }
  } catch (e) {
    console.warn('[FRIDAY headless wake error]', (e as Error)?.message ?? e);
    FridayNotifications?.hideIsland();
  } finally {
    try {
      if (wavFile.exists) wavFile.delete();
    } catch {
    }
    busy = false;
  }
}

let registered = false;

export function registerFridayHeadlessTask() {
  if (registered) return;
  registered = true;
  AppRegistry.registerHeadlessTask('FridayWakeTask', () => runHeadlessWake);
}
