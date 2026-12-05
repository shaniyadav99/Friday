# FRIDAY — personal AI assistant (Android)

A personal assistant inspired by Tony Stark's FRIDAY. React Native (Expo) app with Google Gemini as the brain.

## Status

| Phase | Feature | Status |
|---|---|---|
| 1 | Chat with FRIDAY, long-term memory, profile, voice replies, weather/time tools, secure API key | ✅ Built |
| 2 | Read incoming WhatsApp/SMS notifications, summarise, suggest replies in your style, approve → send | ✅ Built (needs the development build) |
| 3 | Announce incoming calls by voice, call log Q&A | ⏳ |
| 4 | Hands-free "Hey FRIDAY" wake word | ⏳ |
| 5 | Proactive: morning briefing, reminders, urgent-message alerts | ⏳ |

## Phase 2 — Messages

- **Native module** `modules/friday-notifications` (Kotlin): a `NotificationListenerService` that reads new chat notifications from the apps you enable (default: WhatsApp, WhatsApp Business, Google Messages), keeps them even while the app is closed, can announce the sender aloud, and sends replies through the notification's quick-reply action.
- **Inbox tab:** new messages grouped by chat → **Suggest reply** (drafted in your style from your profile, memories and past replies) → edit → **Send** or **Ignore**. An optional hint like "say I'll call later" steers the draft.
- **Learning:** every reply you send is saved per chat and used as a style example for future drafts.
- **Chat tool:** ask FRIDAY "any new messages?" or "what did Mom say?" (`get_recent_messages`).
- **Safety:** FRIDAY never sends on her own — you tap Send. Automated WhatsApp replies can break WhatsApp's terms.

Limits: only messages that arrive as notifications **after** access is granted (no chat history, nothing from muted chats); replying needs the notification to still be showing.

## How it works

```
src/
  app/                  screens (Expo Router, native bottom tabs)
    _layout.tsx         tabs + SQLite + app state providers
    index.tsx           chat
    profile.tsx         "about me", reply style, saved memories
    settings.tsx        API key, model picker, voice, privacy
  ai/
    gemini.ts           Gemini REST client (generateContent + function calling)
    assistant.ts        FRIDAY persona + tool loop
    tools.ts            tools FRIDAY can use: time, save/forget memory, weather
  lib/
    db.ts               SQLite: messages, memories, settings
    settings.ts         settings + API key in encrypted SecureStore
    speech.ts           text-to-speech
    AppContext.tsx      shared settings state
    theme.ts            light/dark colors
```

- **Brain:** Gemini via REST. FRIDAY decides when to call tools (e.g. `save_memory`, `get_weather`) — this is how she "learns" you: facts and preferences are saved and included in every request.
- **Storage:** everything (chat, memories, profile) is on the phone in SQLite. The API key is in encrypted SecureStore — never in code or git.
- **Default model:** `gemini-flash-lite-latest` (fastest). Change in Settings → Model.

## Run the full app (phase 2+) on your Android phone

Needs: Node.js, JDK 17, Android SDK (Android Studio installs it), phone with **USB debugging** on and connected by USB.

```sh
npm install
npx expo run:android     # builds + installs FRIDAY on the connected phone, starts Metro
```

Then on the phone: **Settings tab → Messages → Turn on** notification access for FRIDAY, choose apps, add your Gemini key.

## Quick try in Expo Go (phase 1 only)

1. Install **Expo Go** (SDK 58) from the Play Store.
2. On your Mac:
   ```sh
   npm install
   npx expo start
   ```
3. Scan the QR code with Expo Go (phone and Mac on the same Wi-Fi).
4. In the app: **Settings → paste your Gemini API key → Test & save key**.
5. Fill in **Profile**, then chat.

Talk instead of typing: tap the microphone on your keyboard.

## Get a Gemini API key (free)

aistudio.google.com → sign in with your personal Google account → **Get API key** → **Create API key**. Don't add billing if you want to stay on the free tier.

> ⚠️ Never commit the key or paste it into chats/screenshots. If it leaks, delete it in AI Studio and create a new one.

## Privacy

- Each message, plus your profile and saved memories, is sent to Google Gemini.
- On the free tier Google may use this data to improve its models — don't share passwords or very private information. A paid tier doesn't train on your data.
- A key stored on the phone is fine for a personal app installed only on your device. If you ever share the app, move the key to a small backend proxy instead.

## Checks

```sh
npx tsc --noEmit     # typecheck
npx expo-doctor      # dependency health
```

Some Expo packages are pinned one patch version below Expo's latest because the npm mirror used on this machine didn't have the newest patch yet. `npx expo install --fix` will bump them when available.
