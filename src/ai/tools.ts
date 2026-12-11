// Tools FRIDAY uses to understand the user's phone, learn continuously like an intern,
// prepare replies, manage people & reminders, and place calls safely.

import * as Location from 'expo-location';
import type { SQLiteDatabase } from 'expo-sqlite';
import FridayNotifications from '../../modules/friday-notifications';
import type { FunctionDeclaration } from './gemini';
import { searchWeb } from '../lib/webSearch';
import {
  addMemory,
  createReminder,
  deleteMemory,
  findPerson,
  getMemories,
  getPeople,
  getPendingReminders,
  updateReminderStatus,
  upsertPerson,
} from '../lib/db';
import {
  appName,
  getOpenConversations,
  getRecentIncoming,
  nativeAvailable,
  saveSentReply,
  sendQuickReply,
  setConversationStatus,
  syncCapturedMessages,
} from '../lib/messages';
import type { BrainDeviceAction } from '../lib/brain';
import {
  getRecentCalls,
  getRecentPhoneEvents,
  syncCalls,
  syncPeopleHintsToNative,
  syncPhoneEvents,
} from '../lib/phone';

export type PendingReplyAction = {
  app: string;
  appLabel: string;
  conversation: string;
  incomingPreview: string;
  notifKey: string;
  canReply: boolean;
  replyText: string;
};

export type ToolContext = {
  db: SQLiteDatabase;
  apiKey?: string;
  model?: string;
  pendingReplies?: PendingReplyAction[];
  /** Outward actions (WhatsApp messages) waiting for the user's Confirm tap. */
  pendingActions?: BrainDeviceAction[];
  /**
   * true ONLY when the user already tapped Confirm/Send on a card (deviceActions.ts).
   * Without it, outward tools never send — they queue a confirm card instead (ROADMAP C1).
   */
  confirmed?: boolean;
};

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

async function resolvePhoneTarget(
  db: SQLiteDatabase,
  query: string,
): Promise<{ name: string; phone: string } | null> {
  const q = query.trim();
  if (!q) return null;
  if (/^[+\d][\d\s-]{5,}$/.test(q)) {
    return { name: q, phone: q };
  }

  const aliases: Record<string, string[]> = {
    mom: ['mom', 'mummy', 'mother', 'maa', 'ma', 'amma'],
    mother: ['mom', 'mummy', 'mother', 'maa', 'ma', 'amma'],
    mummy: ['mummy', 'mom', 'mother', 'maa', 'ma', 'amma'],
    मम्मी: ['mummy', 'mom', 'mother', 'maa'],
    माँ: ['mummy', 'mom', 'mother', 'maa'],
    मां: ['mummy', 'mom', 'mother', 'maa'],
    dad: ['dad', 'papa', 'father', 'abba'],
    father: ['dad', 'papa', 'father', 'abba'],
    papa: ['papa', 'dad', 'father', 'abba'],
    पापा: ['papa', 'dad', 'father', 'abba'],
  };

  const person = await findPerson(db, q);
  if (person?.phone) {
    return { name: person.name, phone: person.phone };
  }

  const candidates = [person?.name, q, ...(aliases[q.toLowerCase()] ?? [])].filter(
    (x): x is string => Boolean(x && x.trim()),
  );
  for (const term of candidates) {
    const contacts = (await FridayNotifications?.searchContacts(term)) ?? [];
    if (contacts.length > 0) {
      return { name: contacts[0].name, phone: contacts[0].phone };
    }
  }

  // Fallback to recent call log names in case a number isn't saved under that alias in Contacts.
  try {
    const calls = await getRecentCalls(db, { limit: 30 });
    const lowerQ = q.toLowerCase();
    const callHit = calls.find(
      (c) =>
        (c.name && c.name.toLowerCase().includes(lowerQ)) ||
        (c.number && c.number.includes(q)),
    );
    if (callHit?.number) {
      return { name: callHit.name || q, phone: callHit.number };
    }
  } catch {
  }
  return null;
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
        'Save a lasting rule, preference, correction, routine, or fact about the user. ' +
        'Call this proactively whenever the user corrects you or reveals how they like things done — do not wait for them to say "remember".',
      parameters: {
        type: 'object',
        properties: { fact: { type: 'string', description: 'One short, self-contained fact or preference rule.' } },
        required: ['fact'],
      },
    },
    run: async (args, { db }) => {
      const fact = String(args.fact ?? '').trim();
      if (!fact) return { saved: false, error: 'empty fact' };
      const id = await addMemory(db, fact);
      return { saved: true, id, fact };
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
      name: 'save_person_profile',
      description:
        'Save or update information about a person in the user\'s life (relationship, VIP/priority, preferred reply tone, phone number, notes). ' +
        'Call this proactively whenever the user mentions who someone is or how to handle their calls/messages.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Person name as shown in contacts or chats.' },
          relationship: { type: 'string', description: 'e.g. Mom, Best Friend, Sister, Manager, Client.' },
          priority: { type: 'string', enum: ['vip', 'normal', 'low'], description: 'vip = always announce immediately; low = quiet.' },
          reply_tone: { type: 'string', description: 'How the user likes to talk/reply to this person.' },
          phone: { type: 'string', description: 'Optional phone number if mentioned.' },
          notes: { type: 'string', description: 'Any useful context about this person.' },
        },
        required: ['name'],
      },
    },
    run: async (args, { db }) => {
      const name = String(args.name ?? '').trim();
      if (!name) return { saved: false, error: 'name required' };
      const pRaw = String(args.priority ?? '').toLowerCase();
      const priority = pRaw === 'vip' || pRaw === 'low' || pRaw === 'normal' ? pRaw : undefined;
      const id = await upsertPerson(db, {
        name,
        relationship: args.relationship ? String(args.relationship) : undefined,
        priority,
        replyTone: args.reply_tone ? String(args.reply_tone) : undefined,
        phone: args.phone ? String(args.phone) : undefined,
        notes: args.notes ? String(args.notes) : undefined,
      });
      await syncPeopleHintsToNative(db);
      return { saved: true, id, name };
    },
  },
  {
    decl: {
      name: 'get_people',
      description: 'List all people FRIDAY knows about (relationships, priorities, reply tones).',
      parameters: { type: 'object', properties: {} },
    },
    run: async (_, { db }) => {
      const people = await getPeople(db);
      return { count: people.length, people };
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
  {
    decl: {
      name: 'get_recent_messages',
      description:
        'Read recent incoming chat messages (WhatsApp, SMS, Telegram, Instagram) captured from phone notifications. ' +
        'Use for "any new messages?", "what did Mom say?", "summarize my WhatsApp".',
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
          canReply: !!m.can_reply,
        })),
      };
    },
  },
  {
    decl: {
      name: 'prepare_reply',
      description:
        'Prepare a WhatsApp/SMS quick-reply card right inside chat when the user asks to reply to someone (e.g. "Tell Rahul I\'ll be late"). ' +
        'The user gets a 1-tap Send button in chat (never auto-sent silently).',
      parameters: {
        type: 'object',
        properties: {
          contact: { type: 'string', description: 'Person or group name to reply to.' },
          reply_text: { type: 'string', description: 'Exact reply text written in the user\'s style.' },
        },
        required: ['contact', 'reply_text'],
      },
    },
    run: async (args, { db, pendingReplies }) => {
      if (!nativeAvailable) return { error: 'Quick reply needs the FRIDAY development build.' };
      await syncCapturedMessages(db);
      const target = String(args.contact ?? '').trim().toLowerCase();
      const replyText = String(args.reply_text ?? '').trim();
      if (!target || !replyText) return { prepared: false, error: 'contact and reply_text required' };

      const open = await getOpenConversations(db);
      const match =
        open.find((c) => c.conversation.toLowerCase() === target) ??
        open.find((c) => c.conversation.toLowerCase().includes(target));

      if (!match) {
        const recent = await getRecentIncoming(db, { contains: target, limit: 1 });
        const last = recent[0];
        if (!last) {
          return { prepared: false, error: `No recent notification found for "${args.contact}".` };
        }
        pendingReplies?.push({
          app: last.app,
          appLabel: appName(last.app),
          conversation: last.conversation,
          incomingPreview: last.text,
          notifKey: last.notif_key,
          canReply: !!last.can_reply,
          replyText,
        });
        return { prepared: true, conversation: last.conversation, app: appName(last.app), canReply: !!last.can_reply };
      }

      pendingReplies?.push({
        app: match.app,
        appLabel: appName(match.app),
        conversation: match.conversation,
        incomingPreview: match.messages[match.messages.length - 1]?.text ?? '',
        notifKey: match.latestKey,
        canReply: match.canReply,
        replyText,
      });
      return { prepared: true, conversation: match.conversation, app: appName(match.app), canReply: match.canReply };
    },
  },
  {
    decl: {
      name: 'get_recent_calls',
      description:
        'Check who called recently (incoming, missed, answered, outgoing calls) from live call detection and Android Call Log.',
      parameters: {
        type: 'object',
        properties: {
          contact: { type: 'string', description: 'Optional caller name or number to filter by.' },
          limit: { type: 'number', description: 'Max calls, default 15.' },
        },
      },
    },
    run: async (args, { db }) => {
      if (!nativeAvailable) return { error: 'Call log access needs the FRIDAY development build.' };
      await syncCalls(db);
      const rows = await getRecentCalls(db, {
        contact: args.contact ? String(args.contact) : undefined,
        limit: args.limit ? Number(args.limit) : 15,
      });
      const perms = FridayNotifications?.getPermissionStatuses();
      return {
        count: rows.length,
        callLogPermissionGranted: perms?.callLog ?? false,
        calls: rows.map((c) => ({
          name: c.name || 'Unknown',
          number: c.number,
          type: c.call_type,
          durationSec: c.duration_sec,
          at: new Date(c.timestamp).toLocaleString(),
        })),
      };
    },
  },
  {
    decl: {
      name: 'get_phone_activity',
      description:
        'Read recent non-chat phone notifications (emails, banking/UPI alerts, food deliveries, calendar, system alerts) so FRIDAY understands what is happening across the whole phone.',
      parameters: {
        type: 'object',
        properties: {
          topic: { type: 'string', description: 'Optional app name or keyword filter, e.g. "Gmail" or "Swiggy".' },
          limit: { type: 'number', description: 'Max notifications, default 20.' },
        },
      },
    },
    run: async (args, { db }) => {
      if (!nativeAvailable) return { error: 'Notification reading needs the FRIDAY development build.' };
      await syncPhoneEvents(db);
      const rows = await getRecentPhoneEvents(db, {
        appOrTopic: args.topic ? String(args.topic) : undefined,
        limit: args.limit ? Number(args.limit) : 20,
      });
      return {
        count: rows.length,
        events: rows.map((e) => ({
          app: e.app,
          title: e.title,
          text: e.text,
          at: new Date(e.timestamp).toLocaleString(),
        })),
      };
    },
  },
  {
    decl: {
      name: 'schedule_reminder',
      description: 'Schedule a reminder notification on the phone at a future time (use minutes_from_now or ISO due_at).',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'What to remind the user about.' },
          minutes_from_now: { type: 'number', description: 'Relative delay in minutes (e.g. 15, 60).' },
          due_at_iso: { type: 'string', description: 'Optional exact local/ISO date-time string.' },
        },
        required: ['title'],
      },
    },
    run: async (args, { db }) => {
      const title = String(args.title ?? '').trim();
      if (!title) return { scheduled: false, error: 'title required' };
      const mins = Number(args.minutes_from_now);
      let dueAt = Number.isFinite(mins) && mins > 0 ? Date.now() + mins * 60_000 : NaN;
      if (!Number.isFinite(dueAt) && args.due_at_iso) {
        dueAt = Date.parse(String(args.due_at_iso));
      }
      if (!Number.isFinite(dueAt) || dueAt <= Date.now()) {
        dueAt = Date.now() + 15 * 60_000;
      }
      const id = await createReminder(db, title, dueAt);
      FridayNotifications?.scheduleReminder(id, 'FRIDAY Reminder', title, dueAt);
      return { scheduled: true, id, title, dueAt: new Date(dueAt).toLocaleString() };
    },
  },
  {
    decl: {
      name: 'list_reminders',
      description: 'List pending reminders scheduled with FRIDAY.',
      parameters: { type: 'object', properties: {} },
    },
    run: async (_, { db }) => {
      const rows = await getPendingReminders(db);
      return {
        count: rows.length,
        reminders: rows.map((r) => ({ id: r.id, title: r.title, dueAt: new Date(r.due_at).toLocaleString() })),
      };
    },
  },
  {
    decl: {
      name: 'complete_reminder',
      description: 'Mark a pending reminder as done or cancelled.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'number', description: 'Reminder ID.' },
          status: { type: 'string', enum: ['done', 'cancelled'] },
        },
        required: ['id'],
      },
    },
    run: async (args, { db }) => {
      const id = Number(args.id);
      const status = args.status === 'cancelled' ? 'cancelled' : 'done';
      await updateReminderStatus(db, id, status);
      FridayNotifications?.cancelReminder(id);
      return { updated: true, id, status };
    },
  },
  {
    decl: {
      name: 'dial_contact',
      description:
        'Place a normal phone call OR a WhatsApp voice/video call to a contact or phone number. ' +
        'ALWAYS use this when the user asks to call someone on phone or WhatsApp (e.g. "Call Mummy", "WhatsApp call Mause Jio", "video call Bharat on WhatsApp").',
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: 'Contact name, relationship (e.g. Mom, Mause Jio), or phone number (prefer Roman/English spelling if known).',
          },
          mode: {
            type: 'string',
            enum: ['phone', 'whatsapp_voice', 'whatsapp_video'],
            description: 'Use "whatsapp_voice" or "whatsapp_video" when user asks to call on WhatsApp; default "phone".',
          },
        },
        required: ['query'],
      },
    },
    run: async (args, { db }) => {
      const q = String(args.query ?? '').trim();
      const mode = String(args.mode ?? 'phone').trim();
      if (!q) return { called: false, error: 'query required' };

      const target = await resolvePhoneTarget(db, q);
      if (mode === 'whatsapp_voice' || mode === 'whatsapp_video') {
        if (!FridayNotifications) return { called: false, error: 'Needs the FRIDAY Android build.' };
        return FridayNotifications.placeWhatsAppCall(
          target?.phone || q,
          mode === 'whatsapp_video',
        );
      }

      if (!target?.phone) {
        return {
          called: false,
          error: `Could not find a phone number for "${q}". Check Contacts permission or save their number in Intern Training.`,
        };
      }
      const perms = FridayNotifications?.getPermissionStatuses();
      const placedDirectly = perms?.callPhone ?? false;
      const called = FridayNotifications?.dialNumber(target.phone) ?? false;
      return { called, mode: 'phone', placedDirectly, name: target.name, phone: target.phone };
    },
  },
  {
    decl: {
      name: 'send_reply',
      description:
        'Prepare a WhatsApp/SMS quick reply to a contact who messaged recently ' +
        '(e.g. "check WhatsApp message of Bharat and reply him I am busy"). ' +
        'It is NOT sent until the user taps Send on the card — tell them it is ready to send.',
      parameters: {
        type: 'object',
        properties: {
          contact: { type: 'string', description: 'Person or group name to reply to.' },
          reply_text: { type: 'string', description: 'Exact message text to send in the user\'s style.' },
        },
        required: ['contact', 'reply_text'],
      },
    },
    run: async (args, { db, pendingReplies, confirmed }) => {
      if (!nativeAvailable) return { sent: false, error: 'Quick reply needs the FRIDAY Android build.' };
      await syncCapturedMessages(db);
      const target = String(args.contact ?? '').trim().toLowerCase();
      const replyText = String(args.reply_text ?? '').trim();
      if (!target || !replyText) return { sent: false, error: 'contact and reply_text required' };

      const open = await getOpenConversations(db);
      const match =
        open.find((c) => c.conversation.toLowerCase() === target) ??
        open.find((c) => c.conversation.toLowerCase().includes(target));
      const recent = !match ? await getRecentIncoming(db, { contains: target, limit: 1 }) : [];
      const fallback = recent[0];

      const notifKey = match?.latestKey ?? fallback?.notif_key ?? '';
      const canReply = match ? match.canReply : !!fallback?.can_reply;
      const app = match?.app ?? fallback?.app ?? '';
      const conversation = match?.conversation ?? fallback?.conversation ?? String(args.contact);
      const preview = match?.messages[match.messages.length - 1]?.text ?? fallback?.text ?? '';

      if (!notifKey) {
        return { sent: false, error: `No notification found from "${args.contact}".` };
      }
      if (!canReply) {
        pendingReplies?.push({
          app,
          appLabel: appName(app),
          conversation,
          incomingPreview: preview,
          notifKey,
          canReply: false,
          replyText,
        });
        return { sent: false, error: `The notification from ${conversation} has no active reply button right now.` };
      }

      // Never send on the model's say-so: queue an editable card; the user taps Send.
      if (!confirmed) {
        pendingReplies?.push({
          app,
          appLabel: appName(app),
          conversation,
          incomingPreview: preview,
          notifKey,
          canReply,
          replyText,
        });
        return { sent: false, queued: true, requiresUserConfirm: true, conversation, app: appName(app), replyText };
      }

      try {
        await sendQuickReply(notifKey, replyText);
        await saveSentReply(db, {
          app,
          conversation,
          incomingText: preview,
          replyText,
          wasEdited: false,
        });
        await setConversationStatus(db, app, conversation, 'replied');
        return { sent: true, conversation, app: appName(app), replyText };
      } catch (e) {
        pendingReplies?.push({
          app,
          appLabel: appName(app),
          conversation,
          incomingPreview: preview,
          notifKey,
          canReply,
          replyText,
        });
        return { sent: false, error: (e as Error).message };
      }
    },
  },
  {
    decl: {
      name: 'send_whatsapp_message',
      description:
        'Prepare a NEW WhatsApp message to any contact (even if they did not message recently). ' +
        'Shows the user a card with the message; only when they tap Confirm does FRIDAY open the chat and send it. Tell them it is ready to confirm.',
      parameters: {
        type: 'object',
        properties: {
          contact: { type: 'string', description: 'Contact name, relationship (e.g. Bharat, Mummy), or phone number.' },
          message: { type: 'string', description: 'Exact message text to send.' },
        },
        required: ['contact', 'message'],
      },
    },
    run: async (args, { db, pendingActions, confirmed }) => {
      if (!FridayNotifications) return { ok: false, error: 'Needs the FRIDAY Android build.' };
      const contactQuery = String(args.contact ?? '').trim();
      const message = String(args.message ?? '').trim();
      if (!contactQuery || !message) return { ok: false, error: 'contact and message required' };
      const resolved = await resolvePhoneTarget(db, contactQuery);
      if (!confirmed) {
        pendingActions?.push({ type: 'send_whatsapp', contact: resolved?.name || contactQuery, message });
        return { ok: true, queued: true, requiresUserConfirm: true, name: resolved?.name || contactQuery, message };
      }
      return FridayNotifications.sendWhatsAppMessage(resolved?.phone || contactQuery, message);
    },
  },
  {
    decl: {
      name: 'type_screen_text',
      description: 'Type text into the currently focused or editable input field on screen (for Instagram, WhatsApp search, etc.; requires Accessibility Screen Control).',
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string', description: 'Text to type into the focused input.' },
        },
        required: ['text'],
      },
    },
    run: async (args) => {
      if (!FridayNotifications) return { typed: false, error: 'Needs the FRIDAY Android build.' };
      return { typed: FridayNotifications.typeScreenText(String(args.text ?? '')) };
    },
  },
  {
    decl: {
      name: 'open_app',
      description: 'Open any installed non-payment app on the phone by name (e.g. "WhatsApp", "YouTube", "Camera", "Swiggy", "Gmail").',
      parameters: {
        type: 'object',
        properties: {
          app_name: { type: 'string', description: 'App name or package name to open.' },
        },
        required: ['app_name'],
      },
    },
    run: async (args) => {
      if (!FridayNotifications) return { opened: false, error: 'Needs the FRIDAY Android build.' };
      return FridayNotifications.openApp(String(args.app_name ?? ''));
    },
  },
  {
    decl: {
      name: 'web_search',
      description: 'Search the live internet for news, movie box office collections, sports scores, prices, facts, or any online question.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Clean English search query for best results (e.g. "Matrubhoomi movie box office collection").' },
        },
        required: ['query'],
      },
    },
    run: async (args) => {
      const q = String(args.query ?? '').trim();
      if (!q) return { error: 'query required' };
      const res = await searchWeb(q);
      if (!res.results.length) return { query: q, results: [], note: 'No web snippets found for this exact query. Try rephrasing.' };
      return res;
    },
  },
  {
    decl: {
      name: 'read_screen',
      description: 'Read visible text on the current phone screen (for non-payment apps; requires Accessibility Screen Control).',
      parameters: { type: 'object', properties: {} },
    },
    run: async () => {
      if (!FridayNotifications) return { ok: false, error: 'Needs the FRIDAY Android build.' };
      return FridayNotifications.readCurrentScreen();
    },
  },
  {
    decl: {
      name: 'click_screen',
      description: 'Tap a button or text item currently visible on the phone screen (requires Accessibility Screen Control).',
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string', description: 'Visible button or label text to tap.' },
        },
        required: ['text'],
      },
    },
    run: async (args) => {
      if (!FridayNotifications) return { clicked: false, error: 'Needs the FRIDAY Android build.' };
      return { clicked: FridayNotifications.clickScreenText(String(args.text ?? '')) };
    },
  },
  {
    decl: {
      name: 'navigate_phone',
      description: 'Perform phone navigation actions: back, home, recents, or notifications shade.',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['back', 'home', 'recents', 'notifications'] },
        },
        required: ['action'],
      },
    },
    run: async (args) => {
      if (!FridayNotifications) return { ok: false };
      const act = String(args.action ?? 'back') as 'back' | 'home' | 'recents' | 'notifications';
      return { ok: FridayNotifications.performScreenAction(act) };
    },
  },
  {
    decl: {
      name: 'go_quiet',
      description: 'Mute FRIDAY wake listening AND call/message voice announcements immediately when the user says "keep quiet", "be quiet", "stop listening", or "chup raho".',
      parameters: {
        type: 'object',
        properties: {
          minutes: { type: 'number', description: 'Minutes to stay quiet, default 10.' },
        },
      },
    },
    run: async (args) => {
      const mins = Number(args.minutes);
      const duration = Number.isFinite(mins) && mins > 0 ? mins : 10;
      FridayNotifications?.stopSpeaking();
      FridayNotifications?.muteWakeMinutes(duration);
      return { muted: true, minutes: duration };
    },
  },
];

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
