// App settings. The API key lives in the phone's secure storage (encrypted),
// never in SQLite, never in the code.

import * as SecureStore from 'expo-secure-store';
import type { SQLiteDatabase } from 'expo-sqlite';
import { getSetting, setSetting } from './db';

const API_KEY_KEY = 'gemini_api_key';
const GROQ_KEY_KEY = 'groq_api_key';
const BRAIN_URL_KEY = 'brain_url';
const BRAIN_TOKEN_KEY = 'brain_token';

export async function getApiKey() {
  const stored = await SecureStore.getItemAsync(API_KEY_KEY);
  return stored?.trim() || process.env.EXPO_PUBLIC_GEMINI_API_KEY?.trim() || null;
}

export async function saveApiKey(key: string) {
  await SecureStore.setItemAsync(API_KEY_KEY, key.trim());
}

export async function deleteApiKey() {
  await SecureStore.deleteItemAsync(API_KEY_KEY);
}

export async function getGroqApiKey() {
  const stored = await SecureStore.getItemAsync(GROQ_KEY_KEY);
  return stored?.trim() || process.env.EXPO_PUBLIC_GROQ_API_KEY?.trim() || null;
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

export type BrainConfig = {
  url: string | null;
  token: string | null;
  configured: boolean;
  fromBuild?: boolean;
};

export function normalizeBrainUrl(raw: string) {
  return raw.trim().replace(/\/+$/, '');
}

export async function getBrainConfig(): Promise<BrainConfig> {
  const [storedUrl, storedToken] = await Promise.all([
    SecureStore.getItemAsync(BRAIN_URL_KEY),
    SecureStore.getItemAsync(BRAIN_TOKEN_KEY),
  ]);
  const envUrl = process.env.EXPO_PUBLIC_BRAIN_URL?.trim() || null;
  const envToken = process.env.EXPO_PUBLIC_FRIDAY_TOKEN?.trim() || null;
  const rawUrl = storedUrl?.trim() || envUrl;
  const rawToken = storedToken?.trim() || envToken;
  const cleanUrl = rawUrl ? normalizeBrainUrl(rawUrl) : null;
  const cleanToken = rawToken || null;
  return {
    url: cleanUrl,
    token: cleanToken,
    configured: Boolean(cleanUrl && cleanToken),
    fromBuild: Boolean(!(storedUrl?.trim() && storedToken?.trim()) && envUrl && envToken),
  };
}

export async function saveBrainConfig(url: string, token: string) {
  const cleanUrl = normalizeBrainUrl(url);
  const cleanToken = token.trim();
  await Promise.all([
    SecureStore.setItemAsync(BRAIN_URL_KEY, cleanUrl),
    SecureStore.setItemAsync(BRAIN_TOKEN_KEY, cleanToken),
  ]);
}

export async function deleteBrainConfig() {
  await Promise.all([
    SecureStore.deleteItemAsync(BRAIN_URL_KEY),
    SecureStore.deleteItemAsync(BRAIN_TOKEN_KEY),
  ]);
}

/** Fast model by default: big "thinking" models can take minutes to reply. */
export const DEFAULT_MODEL = 'gemini-3.5-flash-lite';
export const DEFAULT_GROQ_MODEL = 'qwen/qwen3.8-27b';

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
  /** Language for FRIDAY's quick spoken phrases (C4). */
  language: 'hi' | 'en' | 'hinglish';
  /** Privacy (C7): send message/notification text to AI and the brain? Off = only sender/app/time. */
  shareMessageText: boolean;
  profile: Profile;
};

export async function loadSettings(db: SQLiteDatabase): Promise<AppSettings> {
  const [model, groqModel, speak, onboardingDone, backgroundEnabled, profile, language, shareText] = await Promise.all([
    getSetting(db, 'model'),
    getSetting(db, 'groqModel'),
    getSetting(db, 'speakReplies'),
    getSetting(db, 'onboardingDone'),
    getSetting(db, 'backgroundEnabled'),
    getSetting(db, 'profile'),
    getSetting(db, 'language'),
    getSetting(db, 'shareMessageText'),
  ]);
  return {
    model: model ?? DEFAULT_MODEL,
    groqModel: groqModel ?? DEFAULT_GROQ_MODEL,
    speakReplies: speak === null ? true : speak === 'true',
    onboardingDone: onboardingDone === 'true',
    backgroundEnabled: backgroundEnabled === null ? true : backgroundEnabled === 'true',
    language: language === 'en' || language === 'hinglish' ? language : 'hi',
    shareMessageText: shareText === null ? true : shareText === 'true',
    profile: profile
      ? (JSON.parse(profile) as Profile)
      : { userName: 'Boss', aboutMe: '', replyStyle: '' },
  };
}

export async function saveLanguage(db: SQLiteDatabase, lang: 'hi' | 'en' | 'hinglish') {
  await setSetting(db, 'language', lang);
}

export async function saveShareMessageText(db: SQLiteDatabase, on: boolean) {
  await setSetting(db, 'shareMessageText', String(on));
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
