// App settings. The API key lives in the phone's secure storage (encrypted),
// never in SQLite, never in the code.

import * as SecureStore from 'expo-secure-store';
import type { SQLiteDatabase } from 'expo-sqlite';
import { getSetting, setSetting } from './db';

const API_KEY_KEY = 'gemini_api_key';
const GROQ_KEY_KEY = 'groq_api_key';

export async function getApiKey() {
  return SecureStore.getItemAsync(API_KEY_KEY);
}

export async function saveApiKey(key: string) {
  await SecureStore.setItemAsync(API_KEY_KEY, key.trim());
}

export async function deleteApiKey() {
  await SecureStore.deleteItemAsync(API_KEY_KEY);
}

export async function getGroqApiKey() {
  return SecureStore.getItemAsync(GROQ_KEY_KEY);
}

export async function saveGroqApiKey(key: string) {
  await SecureStore.setItemAsync(GROQ_KEY_KEY, key.trim());
}

export async function deleteGroqApiKey() {
  await SecureStore.deleteItemAsync(GROQ_KEY_KEY);
}

export async function getAiCredentials() {
  const [geminiKey, groqKey] = await Promise.all([getApiKey(), getGroqApiKey()]);
  return {
    geminiKey,
    groqKey,
    hasAnyKey: Boolean(geminiKey || groqKey),
  };
}

/** Fast model by default: big "thinking" models can take minutes to reply. */
export const DEFAULT_MODEL = 'gemini-2.5-flash-lite';
export const DEFAULT_GROQ_MODEL = 'llama-3.1-8b-instant';

export type Profile = {
  userName: string;
  aboutMe: string;
  replyStyle: string;
};

export type AppSettings = {
  model: string;
  groqModel: string;
  speakReplies: boolean;
  onboardingDone: boolean;
  backgroundEnabled: boolean;
  profile: Profile;
};

export async function loadSettings(db: SQLiteDatabase): Promise<AppSettings> {
  const [model, groqModel, speak, onboardingDone, backgroundEnabled, profile] = await Promise.all([
    getSetting(db, 'model'),
    getSetting(db, 'groqModel'),
    getSetting(db, 'speakReplies'),
    getSetting(db, 'onboardingDone'),
    getSetting(db, 'backgroundEnabled'),
    getSetting(db, 'profile'),
  ]);
  return {
    model: model ?? DEFAULT_MODEL,
    groqModel: groqModel ?? DEFAULT_GROQ_MODEL,
    speakReplies: speak === null ? true : speak === 'true',
    onboardingDone: onboardingDone === 'true',
    backgroundEnabled: backgroundEnabled === null ? true : backgroundEnabled === 'true',
    profile: profile
      ? (JSON.parse(profile) as Profile)
      : { userName: 'Boss', aboutMe: '', replyStyle: '' },
  };
}

export async function saveModel(db: SQLiteDatabase, model: string) {
  await setSetting(db, 'model', model);
}

export async function saveGroqModel(db: SQLiteDatabase, model: string) {
  await setSetting(db, 'groqModel', model);
}

export async function saveSpeakReplies(db: SQLiteDatabase, on: boolean) {
  await setSetting(db, 'speakReplies', String(on));
}

export async function saveOnboardingDone(db: SQLiteDatabase, done: boolean) {
  await setSetting(db, 'onboardingDone', String(done));
}

export async function saveBackgroundEnabled(db: SQLiteDatabase, on: boolean) {
  await setSetting(db, 'backgroundEnabled', String(on));
}

export async function saveProfile(db: SQLiteDatabase, profile: Profile) {
  await setSetting(db, 'profile', JSON.stringify(profile));
}
