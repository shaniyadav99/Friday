// App settings. The API key lives in the phone's secure storage (encrypted),
// never in SQLite, never in the code.

import * as SecureStore from 'expo-secure-store';
import type { SQLiteDatabase } from 'expo-sqlite';
import { getSetting, setSetting } from './db';

const API_KEY_KEY = 'gemini_api_key';

export async function getApiKey() {
  return SecureStore.getItemAsync(API_KEY_KEY);
}

export async function saveApiKey(key: string) {
  await SecureStore.setItemAsync(API_KEY_KEY, key.trim());
}

export async function deleteApiKey() {
  await SecureStore.deleteItemAsync(API_KEY_KEY);
}

/** Fast model by default: big "thinking" models can take minutes to reply. */
export const DEFAULT_MODEL = 'gemini-flash-lite-latest';

export type Profile = {
  userName: string;
  aboutMe: string;
  replyStyle: string;
};

export type AppSettings = {
  model: string;
  speakReplies: boolean;
  profile: Profile;
};

export async function loadSettings(db: SQLiteDatabase): Promise<AppSettings> {
  const [model, speak, profile] = await Promise.all([
    getSetting(db, 'model'),
    getSetting(db, 'speakReplies'),
    getSetting(db, 'profile'),
  ]);
  return {
    model: model ?? DEFAULT_MODEL,
    speakReplies: speak === null ? true : speak === 'true',
    profile: profile
      ? (JSON.parse(profile) as Profile)
      : { userName: '', aboutMe: '', replyStyle: '' },
  };
}

export async function saveModel(db: SQLiteDatabase, model: string) {
  await setSetting(db, 'model', model);
}

export async function saveSpeakReplies(db: SQLiteDatabase, on: boolean) {
  await setSetting(db, 'speakReplies', String(on));
}

export async function saveProfile(db: SQLiteDatabase, profile: Profile) {
  await setSetting(db, 'profile', JSON.stringify(profile));
}
