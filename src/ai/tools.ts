// Tools FRIDAY can decide to use. Each tool = a declaration (what Gemini sees)
// + a handler (what actually runs on the phone).
// Add new tools here (phase 2: read notifications, reply to messages, ...).

import * as Location from 'expo-location';
import type { SQLiteDatabase } from 'expo-sqlite';
import type { FunctionDeclaration } from './gemini';
import { addMemory, deleteMemory, getMemories } from '../lib/db';
import { appName, getRecentIncoming, nativeAvailable, syncCapturedMessages } from '../lib/messages';

type ToolContext = { db: SQLiteDatabase };
type Handler = (args: Record<string, unknown>, ctx: ToolContext) => Promise<Record<string, unknown>>;

const WEATHER_CODES: Record<number, string> = {
  0: 'clear sky', 1: 'mainly clear', 2: 'partly cloudy', 3: 'overcast', 45: 'fog', 48: 'fog',
  51: 'light drizzle', 53: 'drizzle', 55: 'heavy drizzle', 61: 'light rain', 63: 'rain', 65: 'heavy rain',
  71: 'light snow', 73: 'snow', 75: 'heavy snow', 80: 'rain showers', 81: 'rain showers', 82: 'violent rain showers',
  95: 'thunderstorm', 96: 'thunderstorm with hail', 99: 'thunderstorm with hail',
};

async function getCoords(city?: string) {
  if (city) {
    const res = await fetch(
      `https://geocoding-api.open-meteo.com/v1/search?count=1&name=${encodeURIComponent(city)}`,
    );
    const data = (await res.json()) as { results?: { latitude: number; longitude: number; name: string; country?: string }[] };
    const hit = data.results?.[0];
    if (!hit) throw new Error(`City "${city}" not found`);
    return { lat: hit.latitude, lon: hit.longitude, place: `${hit.name}${hit.country ? ', ' + hit.country : ''}` };
  }
  const perm = await Location.requestForegroundPermissionsAsync();
  if (perm.status !== 'granted') throw new Error('Location permission denied. Ask the user for a city instead.');
  const pos = await Location.getCurrentPositionAsync({});
  return { lat: pos.coords.latitude, lon: pos.coords.longitude, place: 'your current location' };
}

const TOOLS: { decl: FunctionDeclaration; run: Handler }[] = [
  {
    decl: {
      name: 'get_current_time',
      description: 'Get the current local date, time and weekday on the user\'s phone.',
      parameters: { type: 'object', properties: {} },
    },
    run: async () => {
      const now = new Date();
      return {
        iso: now.toISOString(),
        local: now.toLocaleString(),
        weekday: now.toLocaleDateString(undefined, { weekday: 'long' }),
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      };
    },
  },
  {
    decl: {
      name: 'save_memory',
      description:
        'Save a lasting fact about the user (preferences, people in their life, routines, how they like replies). ' +
        'Use when the user shares something worth remembering or says "remember".',
      parameters: {
        type: 'object',
        properties: { fact: { type: 'string', description: 'One short, self-contained fact, e.g. "User\'s mom is called Sunita".' } },
        required: ['fact'],
      },
    },
    run: async (args, { db }) => {
      const fact = String(args.fact ?? '').trim();
      if (!fact) return { saved: false, error: 'empty fact' };
      const id = await addMemory(db, fact);
      return { saved: true, id };
    },
  },
  {
    decl: {
      name: 'forget_memory',
      description: 'Delete a saved memory when the user asks to forget something or a fact is no longer true.',
      parameters: {
        type: 'object',
        properties: { id: { type: 'number', description: 'Memory id from the memory list in the system prompt.' } },
        required: ['id'],
      },
    },
    run: async (args, { db }) => {
      const id = Number(args.id);
      const exists = (await getMemories(db)).some((m) => m.id === id);
      if (!exists) return { deleted: false, error: `no memory with id ${id}` };
      await deleteMemory(db, id);
      return { deleted: true };
    },
  },
  {
    decl: {
      name: 'get_weather',
      description: 'Current weather. Uses the phone location unless a city is given.',
      parameters: {
        type: 'object',
        properties: { city: { type: 'string', description: 'Optional city name, e.g. "Bengaluru".' } },
      },
    },
    run: async (args) => {
      const { lat, lon, place } = await getCoords(args.city ? String(args.city) : undefined);
      const res = await fetch(
        `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
          '&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m' +
          '&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max&forecast_days=1&timezone=auto',
      );
      const data = (await res.json()) as {
        current?: Record<string, number>;
        daily?: Record<string, number[]>;
      };
      const c = data.current ?? {};
      return {
        place,
        temperature_c: c.temperature_2m,
        feels_like_c: c.apparent_temperature,
        humidity_pct: c.relative_humidity_2m,
        wind_kmh: c.wind_speed_10m,
        conditions: WEATHER_CODES[c.weather_code] ?? `code ${c.weather_code}`,
        today_max_c: data.daily?.temperature_2m_max?.[0],
        today_min_c: data.daily?.temperature_2m_min?.[0],
        rain_chance_pct: data.daily?.precipitation_probability_max?.[0],
      };
    },
  },
];

TOOLS.push({
  decl: {
    name: 'get_recent_messages',
    description:
      'Read recent incoming chat messages (WhatsApp, SMS, Telegram…) captured from the phone\'s notifications. ' +
      'Use for "any new messages?", "what did Mom say?", "summarise my WhatsApp". Results include status: new (unhandled), replied, ignored.',
    parameters: {
      type: 'object',
      properties: {
        contact: { type: 'string', description: 'Optional person or group name to filter by.' },
        limit: { type: 'number', description: 'Max messages, default 20.' },
      },
    },
  },
  run: async (args, { db }) => {
    if (!nativeAvailable) {
      return { error: 'Message reading needs the FRIDAY development build; it is not available in Expo Go.' };
    }
    await syncCapturedMessages(db);
    const rows = await getRecentIncoming(db, {
      contains: args.contact ? String(args.contact) : undefined,
      limit: args.limit ? Number(args.limit) : undefined,
    });
    return {
      count: rows.length,
      messages: rows.map((m) => ({
        app: appName(m.app),
        chat: m.conversation,
        from: m.sender,
        text: m.text,
        at: new Date(m.timestamp).toLocaleString(),
        status: m.status,
      })),
      note: 'Only messages that arrived as notifications after FRIDAY got notification access are available.',
    };
  },
});

export const toolDeclarations = TOOLS.map((t) => t.decl);

export async function runTool(name: string, args: Record<string, unknown>, ctx: ToolContext) {
  const tool = TOOLS.find((t) => t.decl.name === name);
  if (!tool) return { error: `Unknown tool ${name}` };
  try {
    return await tool.run(args, ctx);
  } catch (e) {
    return { error: (e as Error).message };
  }
}
