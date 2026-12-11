// FRIDAY's intern brain loop: builds a rich human-assistant persona with live phone
// context, people knowledge, and learned preferences; runs tools; supports fast 1-shot audio.

import type { SQLiteDatabase } from 'expo-sqlite';
import FridayNotifications from '../../modules/friday-notifications';
import { textOf, type Content, type Part } from './gemini';
import { transcribeAudioWithGroq } from './groq';
import { generateAiContent, type AiCredentials } from './provider';
import { runTool, toolDeclarations, type PendingReplyAction } from './tools';
import { addMessage, getPeople, getRecentMemories, getRecentMessages } from '../lib/db';
import { BrainError, chatWithBrain, type BrainDeviceAction } from '../lib/brain';
import { appName, getRecentEditedReplies } from '../lib/messages';
import { getPhoneSnapshot } from '../lib/phone';
import { getBrainConfig, type AppSettings } from '../lib/settings';
import { say, type Lang } from '../lib/i18n';

const MAX_TOOL_ROUNDS = 4;
const HISTORY_LIMIT = 24;
const REQUEST_TIMEOUT_MS = 25_000;

/** Instant 1-round spoken confirmations for terminal phone actions so we skip a wasted 2nd LLM roundtrip. */
function instantConfirmationForTool(
  name: string,
  res: Record<string, unknown>,
  userName: string,
  lang: Lang,
): string | null {
  const boss = userName || 'Boss';
  if (name === 'dial_contact' && res.called) {
    const who = String(res.name || res.phone || 'them');
    if (res.mode === 'whatsapp_video') return say(lang, 'callingWaVideo', { boss, who });
    if (res.mode === 'whatsapp_voice') return say(lang, 'callingWa', { boss, who });
    return say(lang, 'calling', { boss, who });
  }
  if (name === 'open_app' && res.opened) {
    return say(lang, 'opened', { boss, app: String(res.app || 'App') });
  }
  if (name === 'send_whatsapp_message' && res.ok && res.requiresUserConfirm) {
    return say(lang, 'waReady', { boss, who: String(res.name || 'contact') });
  }
  if (name === 'send_reply' && res.requiresUserConfirm) {
    return say(lang, 'replyReady', { boss, who: String(res.conversation || 'chat') });
  }
  if (name === 'go_quiet') {
    return say(lang, 'quiet');
  }
  return null;
}

/** Zero-LLM fast-path for unambiguous local commands like "keep quiet" or "what time is it". */
async function tryInstantLocalCommand(
  db: SQLiteDatabase,
  settings: AppSettings,
  rawText: string,
): Promise<AskResult | null> {
  const clean = rawText.trim().replace(/^(?:hey|hi|ok|okay|suno|सुनो)?\s*(?:friday|फ्राइडे)[,\s]*/i, '').trim();
  if (!clean) return null;
  if (/^(?:keep quiet|be quiet|quiet|shut up|stop talking|chup|chup raho|chup ho jao|चुप|चुप रहो|चुप हो जाओ)[.!?।]*$/i.test(clean)) {
    await runTool('go_quiet', { minutes: 10 }, { db });
    return { text: say(settings.language, 'quiet'), toolsUsed: ['go_quiet'], pendingReplies: [] };
  }
  if (/^(?:what(?:'s| is) the time|time kya hua|kitne baje hain|current time|abhi kya time hai)[?!.।]*$/i.test(clean)) {
    const res = await runTool('get_current_time', {}, { db });
    const nowStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    return {
      text: say(settings.language, 'time', { boss: settings.profile.userName.trim() || 'Boss', time: nowStr }),
      toolsUsed: res ? ['get_current_time'] : [],
      pendingReplies: [],
    };
  }
  return null;
}

export async function buildSystemPrompt(
  db: SQLiteDatabase,
  settings: AppSettings,
  opts?: { compact?: boolean },
) {
  const compact = opts?.compact ?? false;
  const { profile } = settings;
  const [memories, people, edits, snapshot] = await Promise.all([
    getRecentMemories(db, 60),
    getPeople(db),
    getRecentEditedReplies(db, compact ? 3 : 5),
    getPhoneSnapshot(db),
  ]);
  const name = profile.userName.trim() || 'Boss';

  const openMsgLines = snapshot.openConversations.slice(0, compact ? 3 : 6).map((c) => {
    const last = c.messages[c.messages.length - 1];
    // Privacy (C7): only include what people wrote if the user allows it.
    return `- ${c.conversation} (${appName(c.app)}, ${c.messages.length} msg)${settings.shareMessageText ? `: "${last?.text ?? ''}"` : ''}`;
  });
  const callLines = snapshot.recentCalls.slice(0, compact ? 3 : 5).map(
    (c) => `- ${c.name || c.number || 'Unknown'} (${c.call_type}, ${new Date(c.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})`,
  );
  const reminderLines = snapshot.pendingReminders.slice(0, compact ? 3 : 5).map(
    (r) => `- [#${r.id}] ${r.title} (due ${new Date(r.due_at).toLocaleString()})`,
  );
  const appActivityLines = snapshot.recentPhoneEvents.slice(0, compact ? 3 : 6).map(
    (e) => `- [${e.app}] ${e.title}${e.text && settings.shareMessageText ? `: ${e.text.slice(0, 90)}` : ''}`,
  );

  return [
    `You are FRIDAY, ${name}'s dedicated human-like personal AI assistant and smart intern.`,
    'Do NOT act like a generic chatbot that only answers questions. Act like a trusted personal intern who runs the user\'s phone life:',
    '1. Be warm, natural, crisp, and human like a smart young Indian female assistant. Replies are spoken aloud — keep answers short (1–2 sentences) and avoid markdown tables or code blocks.',
    '   IMPORTANT for Hindi: whenever you reply in Hindi, ALWAYS write Hindi words in clear Devanagari script (e.g. "ठीक है बॉस, मैं शांत हो जाती हूँ।") instead of Romanized Hinglish — keep only names/English app terms like WhatsApp or Boss in English so your Indian female voice speaks fluently.',
    '2. Connect dots proactively: if someone called AND texted, point it out and offer the next step.',
    '3. Learn continuously without being asked: whenever the user corrects you, states a preference, or mentions who someone is, IMMEDIATELY call save_memory or save_person_profile.',
    '4. When the user says to reply to someone who messaged recently, check get_recent_messages and call send_reply. When the user says to send a NEW WhatsApp message to any contact (e.g. "send message to Bharat on WhatsApp: bro kab aaoge"), call send_whatsapp_message. Both only PREPARE a card: nothing is sent until the user taps Confirm/Send. Never say a message was sent — say it is ready to confirm.',
    '5. When asked about messages, calls, or phone activity, call get_recent_messages, get_recent_calls, or get_phone_activity. Use open_app to open any app, and read_screen / type_screen_text / click_screen / navigate_phone to inspect, type, or tap inside non-payment apps.',
    '6. When the user says "call [person]" or "WhatsApp call [person]" or "video call [person]", ALWAYS call dial_contact immediately (set mode="whatsapp_voice" or "whatsapp_video" for WhatsApp calls, mode="phone" for normal calls; NEVER call get_recent_calls unless they asked who called).',
    '7. Use web_search (with a clear English search query) for ANY live internet question, movie box office, news, prices, or general facts. Actually execute web_search and tell the user the answer — never just say "I can search the internet". Use get_current_time for date/time and get_weather for weather.',
    '8. If the user says "keep quiet", "be quiet", "stop", or "chup", IMMEDIATELY call go_quiet and give a tiny 3-word confirmation.',
    '',
    '## About the user',
    `Name: ${name}`,
    profile.aboutMe.trim() ? `About: ${profile.aboutMe.trim()}` : 'About: (not filled in yet — learn naturally from chats)',
    profile.replyStyle.trim()
      ? `Reply style on their behalf: ${profile.replyStyle.trim()}`
      : 'Reply style: (not set yet — observe and learn from edits)',
    '',
    '## People FRIDAY knows',
    people.length
      ? people
          .map(
            (p) =>
              `- ${p.name}${p.relationship ? ` (${p.relationship})` : ''} [${p.priority}]` +
              `${p.reply_tone ? ` | tone: ${p.reply_tone}` : ''}` +
              `${p.notes ? ` | notes: ${p.notes}` : ''}`,
          )
          .join('\n')
      : '(none yet — learn as the user mentions people)',
    '',
    '## Learned memories & rules (id: fact)',
    memories.length ? memories.map((m) => `${m.id}: ${m.fact}`).join('\n') : '(none yet)',
    '',
    edits.length
      ? `## Style corrections from user's edited replies\n${edits
          .map((e) => `- [${e.conversation}] "${e.incoming_text}" → user sent: "${e.reply_text}"`)
          .join('\n')}`
      : '',
    '',
    '## Live phone snapshot right now',
    `Unhandled chats (${snapshot.openConversations.length}):`,
    openMsgLines.length ? openMsgLines.join('\n') : '(none)',
    `Recent calls (${snapshot.recentCalls.length} in last 24h):`,
    callLines.length ? callLines.join('\n') : '(none)',
    `Recent phone app alerts (excluding payment apps):`,
    appActivityLines.length ? appActivityLines.join('\n') : '(none)',
    `Pending reminders (${snapshot.pendingReminders.length}):`,
    reminderLines.length ? reminderLines.join('\n') : '(none)',
  ]
    .filter(Boolean)
    .join('\n');
}

/** History for the model: recent turns, starting at a plain user message. */
async function loadHistory(db: SQLiteDatabase, maxTurns = HISTORY_LIMIT): Promise<Content[]> {
  const rows = await getRecentMessages(db, maxTurns);
  const contents = rows.map((r) => JSON.parse(r.content) as Content);
  const start = contents.findIndex(
    (c) => c.role === 'user' && c.parts.some((p) => typeof p.text === 'string'),
  );
  return start === -1 ? [] : contents.slice(start);
}

export type AskResult = {
  text: string;
  toolsUsed: string[];
  pendingReplies: PendingReplyAction[];
  actions?: BrainDeviceAction[];
  /** Brain message id for 👍/👎/Correct (only when the brain answered). */
  messageId?: number;
  ignored?: boolean;
  askTask?: boolean;
};

async function runToolLoop(opts: {
  db: SQLiteDatabase;
  creds: AiCredentials;
  settings: AppSettings;
  contents: Content[];
  signal: AbortSignal;
  persistToDb: boolean;
  compactPrompt?: boolean;
}): Promise<AskResult> {
  const { db, creds, settings, contents, signal, persistToDb, compactPrompt } = opts;
  const toolsUsed: string[] = [];
  const pendingReplies: PendingReplyAction[] = [];
  const pendingActions: BrainDeviceAction[] = [];
  let cachedSystem: string | null = null;
  const primaryApiKey = creds.geminiKey ?? creds.apiKey ?? undefined;

  for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
    if (!cachedSystem) {
      cachedSystem = await buildSystemPrompt(db, settings, { compact: compactPrompt });
    }
    const t0 = Date.now();
    const reply = await generateAiContent({
      creds,
      settings,
      system: cachedSystem,
      contents,
      tools: toolDeclarations,
      signal,
    });
    console.log(`[FridayTiming] AI round=${round} took ${Date.now() - t0}ms`);

    const calls = reply.parts.filter((p) => p.functionCall);
    const text = textOf(reply);
    contents.push(reply);

    if (!calls.length) {
      if (text.trim() === '[IGNORE]') {
        return { text: '', toolsUsed, pendingReplies, actions: pendingActions, ignored: true };
      }
      if (text.trim() === '[ASK_TASK]') {
        const name = settings.profile.userName.trim() || 'Boss';
        const prompt = say(settings.language, 'askTask', { boss: name });
        if (persistToDb) {
          await addMessage(db, 'model', { role: 'model', parts: [{ text: prompt }] }, prompt);
        }
        return { text: prompt, toolsUsed, pendingReplies, actions: pendingActions, askTask: true };
      }
      if (persistToDb) {
        await addMessage(db, 'model', reply, text || '…');
      }
      return { text: text || '…', toolsUsed, pendingReplies, actions: pendingActions };
    }

    if (persistToDb) {
      await addMessage(db, 'model', reply, null);
    }

    const responses: Part[] = [];
    for (const p of calls) {
      const call = p.functionCall!;
      toolsUsed.push(call.name);
      if (call.name === 'save_memory' || call.name === 'save_person_profile' || call.name === 'forget_memory') {
        cachedSystem = null;
      }
      const result = await runTool(call.name, call.args ?? {}, {
        db,
        apiKey: primaryApiKey,
        model: settings.model,
        pendingReplies,
        pendingActions,
      });
      responses.push({
        functionResponse: { name: call.name, response: result, ...(call.id ? { id: call.id } : {}) },
      });
    }

    if (calls.length === 1) {
      const onlyCall = calls[0].functionCall!;
      const onlyResult = responses[0].functionResponse?.response ?? {};
      const shortcut = instantConfirmationForTool(onlyCall.name, onlyResult, settings.profile.userName.trim() || 'बॉस', settings.language);
      if (shortcut) {
        if (persistToDb) {
          const toolTurn: Content = { role: 'user', parts: responses };
          await addMessage(db, 'user', toolTurn, null);
          await addMessage(db, 'model', { role: 'model', parts: [{ text: shortcut }] }, shortcut);
        }
        return { text: shortcut, toolsUsed, pendingReplies, actions: pendingActions };
      }
    }

    const toolTurn: Content = { role: 'user', parts: responses };
    contents.push(toolTurn);
    if (persistToDb) {
      await addMessage(db, 'user', toolTurn, null);
    }
  }

  return { text: 'I got stuck using my tools. Could you rephrase that?', toolsUsed, pendingReplies, actions: pendingActions };
}

export async function askFriday(opts: {
  db: SQLiteDatabase;
  creds?: AiCredentials;
  apiKey?: string | null;
  settings: AppSettings;
  userText: string;
  signal?: AbortSignal;
}): Promise<AskResult> {
  const { db, settings, userText } = opts;
  const creds: AiCredentials = opts.creds ?? { geminiKey: opts.apiKey };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  const onCancel = () => controller.abort();
  opts.signal?.addEventListener('abort', onCancel);

  try {
    const instant = await tryInstantLocalCommand(db, settings, userText);
    if (instant) {
      await addMessage(db, 'user', { role: 'user', parts: [{ text: userText }] }, userText);
      await addMessage(db, 'model', { role: 'model', parts: [{ text: instant.text }] }, instant.text);
      return instant;
    }

    const hasLocalKey = Boolean(creds.groqKey?.trim() || creds.geminiKey?.trim() || creds.apiKey?.trim());
    const brainCfg = await getBrainConfig();
    if (brainCfg.configured) {
      try {
        const brainRes = await chatWithBrain(userText, { voice: false, signal: controller.signal });
        const replyText = brainRes.reply || '…';
        await addMessage(db, 'user', { role: 'user', parts: [{ text: userText }] }, userText);
        await addMessage(db, 'model', { role: 'model', parts: [{ text: replyText }] }, replyText);
        return {
          text: replyText,
          toolsUsed: brainRes.toolsUsed,
          pendingReplies: [],
          actions: brainRes.actions,
          messageId: brainRes.messageId,
        };
      } catch (e) {
        if (e instanceof BrainError && e.status && e.status >= 400 && e.status < 500) {
          throw e;
        }
        if (!hasLocalKey || opts.signal?.aborted) {
          throw e;
        }
        console.warn('[FRIDAY brain] /chat unreachable, falling back to local AI:', (e as Error).message);
      }
    }

    if (!hasLocalKey) {
      throw new Error('Configure FRIDAY Brain or add a Groq/Gemini API key in Settings.');
    }

    const userContent: Content = { role: 'user', parts: [{ text: userText }] };
    await addMessage(db, 'user', userContent, userText);
    const contents = await loadHistory(db);
    return await runToolLoop({ db, creds, settings, contents, signal: controller.signal, persistToDb: true });
  } catch (e) {
    if ((e as Error).name === 'AbortError') {
      throw new Error(opts.signal?.aborted ? 'Cancelled.' : 'AI took too long to answer. Try a faster model in Settings.');
    }
    throw e;
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onCancel);
  }
}

const WAKE_WORD_RE = /(friday|fryday|frida|फ्राइडे|फ़्राइडे|फ्रायडे|फ्राईडे)/i;
const BARE_WAKE_RE =
  /^(?:hey|hi|hello|ok|okay|suno|सुनो|हे|हेलो)?[\s,]*(?:friday|fryday|frida|फ्राइडे|फ़्राइडे|फ्रायडे|फ्राईडे)(?:[\s,]*(?:are you listening|listening|are you there|sun rahi ho|सुन रही हो|bolo|haan|हाँ|जी))?[\s?!.,।]*$/i;

let cachedContactHints: { names: string[]; at: number } = { names: [], at: 0 };

async function getWhisperContactHints(db: SQLiteDatabase): Promise<string[]> {
  if (Date.now() - cachedContactHints.at < 120_000 && cachedContactHints.names.length) {
    return cachedContactHints.names;
  }
  const [people, deviceContacts] = await Promise.all([
    getPeople(db).catch(() => []),
    FridayNotifications?.getContactHints(30).catch(() => []) ?? Promise.resolve([]),
  ]);
  const merged = [...new Set([...people.map((p) => p.name), ...deviceContacts])].slice(0, 30);
  cachedContactHints = { names: merged, at: Date.now() };
  return merged;
}

/**
 * Fast voice turn:
 * - If a Groq key is set: transcribes via Groq Whisper v3 Turbo (~250ms, 2,000/day free),
 *   filters non-speech & bare wake words locally with 0 LLM tokens, then runs Groq LPU (Gemini backup).
 * - Otherwise uses Gemini 1-shot multimodal audio.
 */
export async function askFridayFromAudio(opts: {
  db: SQLiteDatabase;
  creds?: AiCredentials;
  apiKey?: string | null;
  settings: AppSettings;
  base64Wav: string;
  isWake: boolean;
  isFollowUp?: boolean;
  signal?: AbortSignal;
}): Promise<AskResult> {
  const { db, settings, base64Wav, isWake, isFollowUp } = opts;
  const creds: AiCredentials = opts.creds ?? { geminiKey: opts.apiKey };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  const onCancel = () => controller.abort();
  opts.signal?.addEventListener('abort', onCancel);

  try {
    const groqKey = creds.groqKey?.trim();
    const geminiKey = (creds.geminiKey ?? creds.apiKey)?.trim();

    if (groqKey) {
      try {
        const contactHints = await getWhisperContactHints(db);
        const tStt = Date.now();
        const stt = await transcribeAudioWithGroq(groqKey, base64Wav, controller.signal, contactHints);
        console.log(`[FridayTiming] Groq Whisper took ${Date.now() - tStt}ms text="${stt.text}"`);
        if (!stt.isSpeech) {
          return { text: '', toolsUsed: [], pendingReplies: [], ignored: true };
        }
        if (isWake && !WAKE_WORD_RE.test(stt.text)) {
          return { text: '', toolsUsed: [], pendingReplies: [], ignored: true };
        }
        if (isWake && BARE_WAKE_RE.test(stt.text)) {
          const boss = settings.profile.userName.trim() || 'Boss';
          return { text: say(settings.language, 'askTask', { boss }), toolsUsed: [], pendingReplies: [], askTask: true };
        }
        if (isFollowUp && BARE_WAKE_RE.test(stt.text)) {
          return { text: '', toolsUsed: [], pendingReplies: [], ignored: true };
        }

        const instant = await tryInstantLocalCommand(db, settings, stt.text);
        if (instant) {
          await addMessage(db, 'user', { role: 'user', parts: [{ text: stt.text }] }, stt.text);
          await addMessage(db, 'model', { role: 'model', parts: [{ text: instant.text }] }, instant.text);
          return instant;
        }

        const brainCfg = await getBrainConfig();
        if (brainCfg.configured) {
          try {
            const brainRes = await chatWithBrain(stt.text, { voice: true, signal: controller.signal });
            const replyText = brainRes.reply || '…';
            await addMessage(db, 'user', { role: 'user', parts: [{ text: stt.text }] }, stt.text);
            await addMessage(db, 'model', { role: 'model', parts: [{ text: replyText }] }, replyText);
            return {
              text: replyText,
              toolsUsed: brainRes.toolsUsed,
              pendingReplies: [],
              actions: brainRes.actions,
              messageId: brainRes.messageId,
            };
          } catch (brainErr) {
            if (brainErr instanceof BrainError && brainErr.status && brainErr.status >= 400 && brainErr.status < 500) {
              throw brainErr;
            }
            console.warn('[FRIDAY voice] Brain /chat failed, falling back to local AI:', (brainErr as Error).message);
          }
        }

        const history = await loadHistory(db, 4);
        const spokenTurn: Content = { role: 'user', parts: [{ text: stt.text }] };
        const result = await runToolLoop({
          db,
          creds,
          settings,
          contents: [...history, spokenTurn],
          signal: controller.signal,
          persistToDb: false,
          compactPrompt: true,
        });
        if (!result.ignored && !result.askTask) {
          await addMessage(db, 'user', spokenTurn, stt.text);
          await addMessage(db, 'model', { role: 'model', parts: [{ text: result.text }] }, result.text);
        }
        return result;
      } catch (groqVoiceErr) {
        if ((groqVoiceErr as Error).name === 'AbortError' || !geminiKey) {
          throw groqVoiceErr;
        }
        console.warn('[FRIDAY voice] Groq Whisper failed, falling back to Gemini:', (groqVoiceErr as Error).message);
      }
    }

    if (!geminiKey) {
      throw new Error('Add a Groq or Gemini API key in Settings first.');
    }

    const history = await loadHistory(db, 6);
    const formatNote =
      'On your FINAL text response (after any tools), always output exactly two lines:\n' +
      'HEARD: <short exact transcript of what the user said>\n' +
      'REPLY: <your concise spoken response>';
    const hint = isWake
      ? 'The user spoke via hands-free wake mic (English, Hindi, or Hinglish). ' +
        'If the audio is unclear, silent, or does NOT clearly address "Friday", respond ONLY with [IGNORE]. ' +
        'If they ONLY called "Hey Friday" / "Friday" / "Are you listening?" with no specific request, respond ONLY with [ASK_TASK]. ' +
        `Otherwise call any needed tools immediately, then answer.\n${formatNote}`
      : isFollowUp
        ? 'The user is replying to "what do you want me to do?" (English, Hindi, or Hinglish). ' +
          'If the audio is silent, unclear noise, or just "Friday" with no task, respond ONLY with [IGNORE]. ' +
          `NEVER ask "what do you want me to do?" again. Otherwise call any needed tools, then answer.\n${formatNote}`
        : `Listen to the user voice command (English, Hindi, or Hinglish). If no clear speech, respond ONLY with [IGNORE]. Otherwise call any needed tools, then answer.\n${formatNote}`;

    const audioTurn: Content = {
      role: 'user',
      parts: [{ inlineData: { mimeType: 'audio/wav', data: base64Wav } }, { text: hint }],
    };

    const contents = [...history, audioTurn];
    const result = await runToolLoop({
      db,
      creds: { geminiKey },
      settings,
      contents,
      signal: controller.signal,
      persistToDb: false,
      compactPrompt: true,
    });

    if (!result.ignored && !result.askTask) {
      const heard = result.text.match(/HEARD:\s*(.+)/i)?.[1]?.trim() || '🎙 Voice command';
      const reply = result.text.match(/REPLY:\s*([\s\S]+)/i)?.[1]?.trim() || result.text;
      result.text = reply;
      await addMessage(db, 'user', { role: 'user', parts: [{ text: heard }] }, heard);
      await addMessage(db, 'model', { role: 'model', parts: [{ text: reply }] }, reply);
    }
    return result;
  } catch (e) {
    if ((e as Error).name === 'AbortError') {
      throw new Error(opts.signal?.aborted ? 'Cancelled.' : 'AI took too long to answer.');
    }
    throw e;
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onCancel);
  }
}
