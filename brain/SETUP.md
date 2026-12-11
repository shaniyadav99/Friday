# FRIDAY Brain — setup on your personal laptop

The brain is a Cloudflare Worker + one Durable Object (`FridayBrain`). It runs 24/7 on Cloudflare's free plan.

> **Important:** this code was written on a machine where nothing could be installed or compiled.
> It has **never been type-checked or run**. Step 5 (`npm run check`) will probably show a few
> TypeScript errors — fix them (or open Claude Code in this folder and ask it to) before deploying.

---

## What it does (in one minute)

- **No fixed cron jobs.** FRIDAY sets her own alarms: check-ins, reminders, and a nightly reflection.
- **Learns your routine by herself** from phone activity (screen on/unlock/app open/calls) and wristband sleep data:
  wake time, bedtime, weekday vs weekend, when you are usually free to talk. Nothing to configure.
- **Nightly reflection** (~1 h after your usual bedtime): re-reads the day, rewrites her summary of you,
  saves new facts, drops wrong ones, writes a diary line, and decides tomorrow's check-ins herself.
- **Never disturbs you while you sleep** (non-urgent messages are moved to after your usual wake time).
  Health emergencies are the only exception.
- **Five specialists, one personality:** companion, coach (goals/habits), teacher (spaced-repetition quizzes),
  researcher (web search + reading pages + saved notes), health (wristband data).
- **Health monitoring:** safety rules (low SpO2, high heart rate while resting, fever...) + comparison with
  *your own* baseline. Not a doctor; it never diagnoses.
- **Free LLMs only**, with automatic fallback: Groq → Gemini → OpenRouter.

---

## 1. Install prerequisites

- **Node.js 20 or newer** — https://nodejs.org (LTS). Check: `node -v`
- **Git** — check: `git --version`
- Cloudflare account — already created.

## 2. Get the code

```bash
cd <where Friday lives on this laptop>     # or: git clone git@github.com:shaniyadav99/Friday.git
git fetch
git checkout feat/brain
git pull
cd brain
```

## 3. Install dependencies

```bash
npm install
```

The `brain/.npmrc` points to the public npm registry. After install, `package-lock.json` must only contain
`https://registry.npmjs.org/` URLs — commit it.

## 4. Log in to Cloudflare

```bash
npx wrangler login      # browser opens → Allow
npx wrangler whoami     # shows your email + account id
```

## 5. Type-check (fix errors here)

```bash
npm run check
```

This generates `worker-configuration.d.ts` (Cloudflare runtime types) and runs `tsc`.
If `wrangler types` complains about `compatibility_date`, set it in `wrangler.jsonc` to the date it suggests.

## 6. Personalise `wrangler.jsonc`

```jsonc
"vars": {
  "USER_NAME": "Shani",           // what FRIDAY calls you
  "TIMEZONE": "Asia/Kolkata",     // IANA time zone, used for routine learning
  "MODEL_GROQ_FAST": "qwen/qwen3.8-27b",
  "MODEL_GROQ_SMART": "openai/gpt-oss-120b",
  "MODEL_GEMINI": "gemini-3.5-flash-lite",
  "MODEL_OPENROUTER": "openrouter/free"
}
```

Free model names change often. If a model 404s, check:
- Groq: https://console.groq.com/docs/models
- Gemini: https://ai.google.dev/gemini-api/docs/models
- OpenRouter free models: https://openrouter.ai/models?max_price=0

## 7. Get free API keys

| Key | Where | Needed? |
|---|---|---|
| `GROQ_API_KEY` | https://console.groq.com/keys | **Yes** (fast + smart tiers) |
| `GEMINI_API_KEY` | https://aistudio.google.com/apikey | **Yes** (research + nightly reflection, long context). Rotate the old key that was pasted in a chat. |
| `OPENROUTER_API_KEY` | https://openrouter.ai/keys | Optional backup |
| `TAVILY_API_KEY` | https://tavily.com (1,000 free searches/month) | Optional, better web search. Without it: Bing RSS + Wikipedia. |

Never paste keys into chats or commit them.

## 8. Deploy

```bash
npm run deploy
```

First time, Wrangler asks you to pick a `workers.dev` subdomain. You get a URL like
`https://friday-brain.<your-subdomain>.workers.dev` — save it.

## 9. Add secrets

```bash
openssl rand -hex 32                     # copy this — it is your FRIDAY_TOKEN (the app's password)
npx wrangler secret put FRIDAY_TOKEN     # paste it when asked
npx wrangler secret put GROQ_API_KEY
npx wrangler secret put GEMINI_API_KEY
npx wrangler secret put OPENROUTER_API_KEY   # optional
npx wrangler secret put TAVILY_API_KEY       # optional
```

Secrets apply immediately (no redeploy needed). Store the FRIDAY_TOKEN in your password manager.

## 10. Push notifications to your phone (ntfy, free)

Until the Friday app is wired to the brain, FRIDAY's proactive messages (check-ins, health alerts) reach you via **ntfy**:

1. Install **ntfy** from the Play Store.
2. Make an unguessable topic name: `openssl rand -hex 12` → e.g. `friday-3f9a...`
   (anyone who knows the topic name can read it — keep it random and private).
3. In the ntfy app: **+ → Subscribe to topic** → paste the name.
4. `npx wrangler secret put NTFY_TOPIC` → paste the same name.

## 11. Test it

```bash
URL=https://friday-brain.<your-subdomain>.workers.dev
TOKEN=<your FRIDAY_TOKEN>

curl $URL/                                                    # {"name":"friday-brain","ok":true}

curl -X POST $URL/chat -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"text":"Hi FRIDAY, I am Shani. I want to crack a frontend interview in 3 months."}'

curl $URL/state -H "Authorization: Bearer $TOKEN"             # what she knows: profile, routine, facts, goals, upcoming check-ins

curl -X POST $URL/chat -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"text":"remind me in 2 minutes to drink water"}'        # → ntfy notification ~2 min later

curl -X POST $URL/health -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d "{\"samples\":[{\"metric\":\"heart_rate\",\"value\":72,\"ts\":$(date +%s)000,\"source\":\"test\"}]}"

curl -X POST $URL/reflect -H "Authorization: Bearer $TOKEN"   # run the nightly reflection now (after some chatting)

npm run logs                                                   # live logs
```

## 12. Local development (optional)

```bash
cp .dev.vars.example .dev.vars     # fill in keys (git-ignored)
npm run dev                         # http://localhost:8787
```

---

## API reference

All routes except `GET /` need `Authorization: Bearer <FRIDAY_TOKEN>`.

| Route | Body | Returns |
|---|---|---|
| `GET /` | — | health check |
| `POST /chat` | `{ "text": "...", "voice": false }` | `{ reply, agent, toolsUsed }` — `voice: true` = short spoken-style answer |
| `POST /events` | `{ "events": [{ "type", "ts", "data" }] }` | `{ stored }` |
| `POST /health` | `{ "samples": [{ "metric", "ts", "value", "unit", "source" }] }` | `{ stored, alerts }` |
| `GET /outbox` | — | `{ items }` — proactive messages not yet delivered to the app (drained on read) |
| `GET /state` | — | profile, learned routine, facts, goals, upcoming check-ins, 7-day health |
| `POST /reflect` | — | run reflection now |
| `POST /facts` | `{ "facts": [{ "text", "kind", "importance" }] }` | bulk import |
| `GET /mind` | — | home screen: needs you, noticed, done for you, planned, goals, learned (rules, playbook, stats) |
| `POST /feedback` | `{ "target_type": "chat\|observation\|outbox\|rule\|note", "target_id", "rating": 1\|-1\|0, "correction" }` | `{ id, applied }` — what she changed |
| `GET /playbook`, `PUT /playbook` | `{ "playbook": "## ..." }` | read / replace "how to work with you" |
| `GET /rules`, `DELETE /rules/:id` | — | taught rules |
| `POST /questions/:id/answer` | `{ "answer" }` | answer one of her learning questions |
| `POST /observations/:id/dismiss` | — | hide a noticed item |
| `POST /loops/:id/close`, `POST /loops/:id/drop` | — | finish / drop an open loop |

**Event types the phone should send** (`ts` = epoch ms):
- user activity (teaches routine): `screen_on`, `unlock`, `app_open` (`data.app`), `user_present`, `typing`, `voice_command`
- `call` with `data.direction`: `incoming | outgoing | answered | missed`, `data.name`
- `notification` with `data.app`, `data.title`, `data.text` (context only, does not count as you being active)

**Health metrics** (`ts` = epoch ms):
`heart_rate` (bpm), `resting_heart_rate`, `hrv` (ms), `spo2` (%), `steps` (count per sample),
`sleep_session` (value = minutes asleep, `ts` = wake-up time), `body_temperature` (°C), `stress`,
`respiratory_rate`, `weight`, `calories`.

---

## Wristband → FRIDAY

Path: **band app → Android Health Connect → Friday app → `POST /health`**.

1. On the phone, install/open **Health Connect** (built into Android 14+; Play Store app on older versions).
2. In your band's app (Mi Fitness / Zepp / Fitbit / Samsung Health / Noise / boAt / etc.) turn on
   **sync to Health Connect** for heart rate, sleep, steps, SpO2, HRV.
3. **Next step (not built yet):** the Friday app reads Health Connect in the background every ~15 min and posts
   new samples to `/health`, and posts phone activity to `/events`. Until then, test with `curl` (step 11).

---

## Free-tier limits to know

- **Workers free:** 100k requests/day, 10 ms CPU per request (waiting on LLM APIs does not count).
  If you ever see "exceeded CPU" errors, the Workers Paid plan ($5/month) removes this.
- **Durable Objects (SQLite) free:** plenty for one person.
- **Groq free:** per-model daily request/token limits; FRIDAY falls back to Gemini/OpenRouter automatically.
- **Gemini free:** Google may use free-tier data to improve its models — keep that in mind for private messages.

## Troubleshooting

| Problem | Fix |
|---|---|
| `401 unauthorized` | Token mismatch. Re-run `npx wrangler secret put FRIDAY_TOKEN`. |
| `FRIDAY_TOKEN secret is not set` | Step 9. |
| `No LLM API key configured` | Add `GROQ_API_KEY` / `GEMINI_API_KEY` secrets. |
| `All AI providers failed ... 404` | A model name changed — update `vars` in `wrangler.jsonc`, redeploy. |
| No ntfy notification | Check `NTFY_TOPIC` secret matches the topic in the app; check `npm run logs`. |
| Wrong times / routine | Check `TIMEZONE`. Routine needs ~5 days of phone events to be useful. |

## Code map

```
brain/src/
  index.ts     HTTP routes + auth → forwards to the Durable Object
  brain.ts     FridayBrain Durable Object: chat, ingest, self-set alarms, outbox, ntfy push
  agents.ts    persona, 5 specialists, router, tool loop
  tools.ts     tools (memory, check-ins, goals, spaced repetition, web, notes, health)
  llm.ts       free-LLM router with fallback (OpenAI-compatible: Groq, Gemini, OpenRouter)
  memory.ts    facts, profile summary, episodes, chat history
  routine.ts   learns wake/sleep/active hours from events + wearable sleep
  health.ts    wearable ingest, safety rules, personal baselines, summaries
  reflect.ts   nightly self-reflection + self-scheduled check-ins
  search.ts    web search (Tavily or Bing RSS + Wikipedia) + page reader
  store.ts     SQLite schema/helpers
  time.ts      time-zone helpers
```
