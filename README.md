# FRIDAY — personal AI assistant (Android)

A personal assistant inspired by Tony Stark's FRIDAY. React Native (Expo) app with Google Gemini as the brain.

## Status

| Phase | Feature | Status |
|---|---|---|
| 1 | Chat with FRIDAY, long-term memory, profile, voice replies, weather/time tools, secure API key | ✅ Built |
| 2 | Read incoming WhatsApp/SMS notifications, summarise, suggest replies in your style, approve → send | ⏳ Next (needs a development build) |
| 3 | Announce incoming calls by voice, call log Q&A | ⏳ |
| 4 | Hands-free "Hey FRIDAY" wake word | ⏳ |
| 5 | Proactive: morning briefing, reminders, urgent-message alerts | ⏳ |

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

## Run it on your phone (phase 1 works in Expo Go)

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
