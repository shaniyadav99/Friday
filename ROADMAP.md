# FRIDAY — Roadmap & handoff

Read this file top to bottom before starting work. It lists everything not built yet, known risks in
existing code, and improvements — in priority order. Work phase by phase; tick items (`[x]`) as you finish
and commit this file with the work.

**Vision:** FRIDAY is not a notification announcer. She is an always-on personal intelligence — coach,
teacher, researcher, health monitor and companion — that learns Shani's routine by herself, adapts to it,
and acts proactively. Built only on free LLMs / free tiers.

**Architecture:**
```
Phone (Expo app, Android)  = sensors + hands + voice
   │  POST /events  /health  /chat     GET /outbox
   ▼
brain/ (Cloudflare Worker + Durable Object "FridayBrain")  = the mind
   memory · routine learning · 5 specialists · self-set alarms · nightly reflection · health checks
```

---

## Rules (always)

- Personal project. Commits as `yshani477@gmail.com`. Nothing work-related.
- Never commit API keys / tokens. Phone keeps secrets in SecureStore; brain uses `wrangler secret put`.
- Every `package-lock.json` must reference only `https://registry.npmjs.org/`.
- Phone app: install with `npx expo install <pkg>`; never hand-edit `android/` (generated). Read `AGENTS.md`.
- Never auto-send messages on the user's behalf without an explicit confirm tap (WhatsApp ToS + wrong-person risk).
- Teacher mode for DSA/coding practice: approach + hints only, never full solution unless asked.
- Health: never diagnose; urgent readings → advise medical help.
- Before declaring done: phone `npx tsc --noEmit` + `npx expo lint`; brain `npm run check`.

---

## Phase A — Get the brain running  (do first)

Setup steps: `brain/SETUP.md`. The brain code was written **without ever compiling or running it**.

- [x] A1. `cd brain && npm install && npm run check` — fix all TypeScript errors.
- [x] A2. Deploy + secrets (SETUP.md steps 8–10). Smoke-test every route with the curl commands in SETUP.md step 11.
- [ ] A3. Verify these risky spots against real behaviour, fix if wrong:
  - [x] Gemini OpenAI-compatible endpoint accepts our tool-call messages (`role: "tool"`, `tool_call_id`, assistant `content: null` with `tool_calls`). If not, adapt `llm.ts` per provider.
  - [x] `response_format: {type: "json_object"}` works on Gemini compat + Groq `gpt-oss-120b` (used by reflection).
  - [ ] Durable Object alarm fires for a 2-minute reminder and arrives on ntfy. *(DO alarm fired at 00:04 IST and `isLikelyAsleep` postponed it to 07:50 IST; ntfy delivery verified in Vitest DO integration test, pending daytime live ntfy receipt.)*
  - [x] Free-plan CPU limit (10 ms) is not hit on `/chat`, `/state`, `/reflect`. Check `npm run logs`.
  - [x] `tzOffsetMs` / `nextLocalTime` give correct UTC for `Asia/Kolkata`.
  - [x] `isLikelyAsleep` + check-in postponement behave (schedule a check-in at 03:00 → should move to after wake time).
  - [x] Router keywords don't misroute common messages (e.g. "remind me before I sleep" → health is acceptable but check).
  - [x] Model names in `wrangler.jsonc` still exist on Groq / Gemini / OpenRouter.
- [x] A4. Tests with `vitest` + `@cloudflare/vitest-pool-workers`:
  - pure units: `time.ts`, `routine.ts` (synthetic events → expected wake/sleep), `health.ts` rules + baseline, SM-2 in `review_topic`, `parseJsonLoose`, `authorized()`.
  - integration: Durable Object chat → fact saved; schedule_checkin → alarm set; `/health` low SpO2 → outbox item.
  - mock `fetch` for LLM calls.
- [x] A5. Evals: `brain/evals/*.json` — ~10 golden prompts per specialist with expected tool calls / properties; a script that runs them against the deployed brain and prints pass rate. Re-run after every prompt or model change. *(Initial run `40/50 (80%)`, routing fixes applied & spot-checked.)*

---

## Phase B — Connect the phone app to the brain

- [x] B1. **Settings → Brain section:** brain URL + FRIDAY_TOKEN (SecureStore), "Test connection" (GET `/state`).
- [x] B2. `src/lib/brain.ts` client: `chat`, `postEvents`, `postHealth`, `drainOutbox`, `getState`; timeouts, retry, offline queue (SQLite table `brain_queue`).
- [x] B3. **Chat tab → brain `/chat`** when configured. Keep the local tool loop only for **device actions** (call, open app, WhatsApp, screen control) — see B8. Offline fallback: existing local Groq/Gemini path.
- [x] B4. **Phone events uploader** (batched every ~15 min via WorkManager / foreground service, plus on app open):
  - `notification` from `FridayNotificationListener` (app, title, short text)
  - `call` from `CallStateReceiver` (`direction`, name)
  - `screen_on` / `unlock` (`ACTION_SCREEN_ON`, `ACTION_USER_PRESENT` receiver registered in the foreground service)
  - `app_open` via `UsageStatsManager` (needs `PACKAGE_USAGE_STATS` special permission + settings deep link)
  - Exclude payment/banking apps (reuse existing exclusion list).
- [x] B5. **Wristband via Health Connect:**
  - Implemented directly in Kotlin inside `modules/friday-notifications` (`androidx.health.connect:connect-client:1.1.0`, compatible with Expo SDK 58 / RN 0.88.1).
  - Permissions: HeartRate, RestingHeartRate, HeartRateVariabilityRmssd, OxygenSaturation, Steps, SleepSession, BodyTemperature, RespiratoryRate, Weight; plus `READ_HEALTH_DATA_IN_BACKGROUND` (Android 14+) for background sync.
  - Incremental sync with Health Connect changes tokens; map records → brain metrics (see SETUP.md "Health metrics"); `sleep_session` value = minutes asleep, ts = end time.
  - Onboarding step explaining: band app → enable Health Connect sync.
- [x] B6. **Outbox → phone:** poll `/outbox` on foreground + in the background worker; show a local notification; speak it if voice is on and not in quiet hours. *(Later: replace ntfy/polling with FCM push so the app wakes instantly.)*
- [x] B7. **Voice:** keep STT on the phone (Groq Whisper), send transcript to `/chat` with `voice: true`, speak the reply.
- [x] B8. **Brain-requested device actions:** brain returns `actions[]` (e.g. `{type: "call", contact}`), phone shows a confirm card, executes locally, reports the result back to `/events`.
- [x] B9. **One-time migration:** upload phone SQLite memories + people notebook to brain facts; then the brain is the single source of memory.

---

## Phase F — Trainable colleague brain  (TOP PRIORITY — do before C and D)

Full spec: **`docs/COLLEAGUE_BRAIN.md`**. Shani's feedback after installing: the app doesn't work, and even
working it feels like a chat app. They want a colleague they can train, who then understands everything about them.

### Written on the work Mac WITHOUT compiling or running (branch `feat/colleague-brain`) — verify first

- [ ] **FV. Verify the Phase F code:** `cd brain && npm run check && npx vitest run` (new: `test/training.test.ts`),
      phone `npx tsc --noEmit && npx expo lint`, deploy brain, rebuild app. Fix whatever breaks. Check especially:
  - schema v2 migration runs on the existing deployed Durable Object (tables `open_loops`, `observations`, `rules`, `feedback`, `questions`, `activity_log`);
  - `md="psychology"` / `sf="brain.head.profile"` tab icons exist (swap if not);
  - `src/app/index.tsx` is now the **Mind** screen and the old chat/HUD moved to `src/app/chat.tsx` (check deep links / `router.replace('/')`);
  - Groq 8B returns valid JSON for attention triage (`response_format: json_object`); if flaky, move triage to the `smart` tier.
- [x] F2. Open loops: `track_loop` / `close_loop` / `list_loops` tools, attention creates `waiting_reply` loops, shown in Mind → Needs you. *(written)*
- [x] F3a. Taught rules: `learn_rule` (draft → read back → confirmed), event / time / health / first-unlock triggers, notify / remind / start_task / ignore actions, `GET /rules`, `DELETE /rules/:id`. *(written)*
- [x] F3b. Feedback: `POST /feedback` → correction turned into facts / playbook bullets / rules, 👎 without words queues a question. *(written)*
- [x] F3c. Playbook: in every prompt, `GET/PUT /playbook`, `update_playbook` tool, nightly reflection may rewrite it. *(written)*
- [x] F3e (part). Questions queue: `ask_later` tool, attention + reflection add questions, `POST /questions/:id/answer` → fact. *(written)*
- [x] F3f. Weekly "what I learned — correct me", self-scheduled by the reflection. *(written)*
- [x] F1. Attention loop on every `/events` batch: rules → first-unlock morning briefing → noise filter → one fast-LLM triage → observe / notify / loop / ask. Quiet hours respected. *(written)*
- [x] F6. Mind screen (`GET /mind`, `src/app/index.tsx`, `src/components/MindCards.tsx`): needs you, noticed, done for you, goals, planned, learned (rules + playbook editor), 👍/👎/Correct on items, "Talk to FRIDAY" button. *(written)*
- [x] F7 (part). Morning briefing on first unlock after 05:00 local. *(written)*

### Still to build

- [x] F0a. **Diagnostics** (Settings → 🩺 Diagnostics, `src/components/Diagnostics.tsx`): native build, onboarding, brain reachable + latency, token errors, last sync result (`brain_last_sync`), offline queue, background service, battery optimisation, every permission, Health Connect — each with a Fix button and "Share report". *(written)*
- [ ] F0. Make the installed app work on device. Open Diagnostics first and use its report; plus `adb logcat`.
- [x] F6b. *(written: `chat.tsx` FeedbackRow on brain replies via `messageId`)* 👍/👎/Correct on assistant replies in the Chat/HUD screen (`chatWithBrain` now returns `messageId`; use `sendFeedback({target_type: 'chat', target_id})`).
- [x] F3e. Onboarding **interview** (`brain/src/interview.ts`, `GET/POST /interview`, `src/components/Interview.tsx`, Mind card): 8 topics, ≤2 follow-ups each, pause/skip/resume, saves facts / goals / people (never-miss → rule) / playbook / explicit rules, writes the first profile summary. Text or keyboard-mic; questions spoken if voice replies are on. Tests: `brain/test/interview.test.ts`. *(written)*
- [x] F4. *(written)* Autonomy policy (`brain/src/autonomy.ts`, `GET/PUT /autonomy`, `get_autonomy` / `set_autonomy` tools with read-back): internal classes do/ask_first/never, outward max ask_first, payments never; enforced in `request_phone_action` and the task engine; every autonomous action logged.
- [x] F5. *(written)* Task engine (`brain/src/tasks.ts`, `GET/POST /tasks`, `/tasks/:id/approve|cancel`, `start_task` tool): one step per alarm; research (plan → search+read per query → synthesize → note, = D3), quiz_prep, plan_day, draft_replies, weekly_report, custom. Mind: Working on / Needs you approvals / Done for you with reader (quiz with hints + reveal, drafts with confirm-then-send).
- [x] F7. *(written)* Evening review self-scheduled daily at a learned evening hour (else 21:30): marks plan items, logs mood, adds tomorrow's items.
- [x] F8. *(written)* Daily plan (`brain/src/plan.ts`, `GET/POST /plan`, `/plan/:id/done|skip|todo`, plan tools): built on first unlock from goals, reviews, loops, reminders, sleep, mood; rule-based fallback without AI; unfinished items carry over; Mind "Today" checklist with focus, add, re-plan, 7-day completion.
- [x] F3d. *(written: `skills` table, `learn_skill` (draft → confirm) / `list_skills` / `run_skill` → background task)* Skills (taught multi-step procedures).
- [ ] F9. Colleague voice tuning from real conversations.
- [x] F10. *(written: `brain/evals/training.json` — rules, playbook, loops, skills, research task, plan, mood, autonomy, no-false-“sent”; trend metrics already in `/mind` learned stats + weekly model report)* Training evals in `brain/evals/` (teach rule → trigger → assert; correction → assert playbook/fact) + trend metrics.

C1 (confirm before sending) and C2 (on-device wake word) still matter — do them alongside F4.

---

## Phase G — FRIDAY's own ML (no LLM needed to learn you)

Shani does not want her learning to depend on LLM providers. Principle: **what she knows and how she judges
lives in her own models + database**; LLMs are only a replaceable language engine.
Code: `brain/src/ml/` (plain TypeScript, no libraries, weights stored in the Durable Object's SQLite).

### Written WITHOUT compiling (branch `feat/colleague-brain`) — verify with FV
- [x] G1. **Importance model** (`ml/learn.ts`, `ml/linear.ts`, `ml/features.ts`): online logistic regression over hashed features
      (person, app, time, text words, urgency/money/work cues, repeats, learned person tier). Every notification/call is stored in
      `ml_examples`; labels arrive from 👍/👎 (1.0), dismiss (0.7), rules (0.8), calling back / opening the app (0.3–0.4),
      ignored 6 h (0.15) and LLM triage (0.3, distillation). Progressive validation (test-then-train). When ≥60 trusted labels
      and ≥78 % accuracy → **active**: she skips the LLM for anything she is sure about (p<0.15 ignore, p>0.85 notify).
- [x] G2. **Timing model** (`ml/timing.ts`): Beta bandit per weekday/weekend × hour. Success = you engage within 45 min of a
      non-urgent message (open Mind, chat, feedback); failure = nothing in 2 h. Proactive check-ins (`[proactive]` from reflection)
      wait for a clearly better hour. Reminders you asked for are never delayed.
- [x] G3. **People model** (`ml/people.ts`): decayed counts of inbound, missed, outbound, engaged, 👍/👎 per person → tier
      (unknown / rare / regular / close) used as a feature by G1.
- [x] G4. **Own intent router**: softmax over words; learns from keyword routes (0.5) and the LLM router (0.7); routes alone once
      ≥80 labels and ≥80 % accurate with p ≥ 0.75.
- [x] G5. Mind screen "Her own models" card + `models` in `/mind` and `/state`. Tests: `brain/test/ml.test.ts`.

### Still to build
- [ ] G6. **On-device wake word** (replaces C2): small keyword-spotting model on the phone (openWakeWord ONNX or a custom
      MFCC + small CNN trained on Shani's own "Friday" recordings, recorded during onboarding). Only then stream to STT.
- [x] G7. *(written: `brain/src/ml/mood.ts`, `POST /mood`, `log_mood` / `estimate_mood` tools, Mind one-tap check-in, used in prompts + day plan)* **Mood / energy model**: features from sleep, HRV, resting HR, steps, chat length/tone, phone usage at night;
      label = one-tap daily mood check-in (😞 😐 🙂 😄). Used to adapt tone, workload and check-in timing.
- [x] G8. *(written: `src/ai/replyStyle.ts` on the phone — style profile + relevant past replies + no-AI reuse fallback in `replies.ts`; sent replies sync to the brain as `reply_sent` events, used by `draft_replies` tasks and as an importance label)* **Reply-style model** for drafts: n-gram / retrieval model over Shani's own sent replies per person, so drafts sound
      like them without an LLM; LLM only polishes if available.
- [ ] G9. **Self-hosted language model**: open-weight model (Qwen / Llama / Gemma) with a LoRA fine-tuned on Shani's
      conversations + corrections (free Kaggle/Colab GPU), served via Cloudflare Workers AI LoRA or on-device (llama.cpp/MLC).
      Cloud LLMs become optional fallback only.
- [x] G10. *(written: `GET /export`, `POST /models/:name/reset`, `POST /models/importance/retrain`, `POST /forget-everything` with exact confirm = D11)* Model backup/export (`GET /export` includes weights) and a "reset model" button per model.
- [x] G11. *(written: `ml/report.ts` — honest precision/recall from pre-label predictions, weekly in the reflection + weekly review + Mind)* Offline evaluation script: replay labelled `ml_examples` to report precision/recall of the importance model weekly.

---

## Phase C — Fix mistakes found in the review of the phone app

- [x] C1. *(written)* Local tools `send_whatsapp_message` / `send_reply` now only queue confirm cards unless `ctx.confirmed` (set only by `deviceActions.ts` after the user taps Confirm); prompt + spoken confirmations updated; cards created by headless wake are parked (`src/lib/pendingCards.ts`) and restored when the app opens; Mind shows "N messages ready — nothing is sent until you confirm". Old note: **Auto-send:** `send_whatsapp_message` auto-taps Send through Accessibility and the prompt forces it ("ALWAYS call… do NOT say it is restricted"). Make it confirm-first (preview + Send button / spoken "send it?"). Same for `send_reply`.
- [ ] C2. **Fake wake word:** `FridayForegroundService` uploads every speech burst > ~0.65 s to Groq Whisper, then regex-checks for "friday". Privacy leak + burns the 2,000/day quota + battery. Replace with an **on-device wake-word engine** (openWakeWord ONNX, Vosk keyword spotting, or Porcupine free tier); only stream to cloud after the wake word.
- [ ] C3. **Voiceprint gate is meaningless:** `matchPct < 8` rejects almost nothing. Measure real scores and set a proper threshold, or remove the feature.
- [x] C4. *(written: `src/lib/i18n.ts`, Settings → Language & privacy: हिंदी / Hinglish / English)* **Hard-coded Hindi strings** in `src/ai/assistant.ts` (`instantConfirmationForTool`, `tryInstantLocalCommand`). Move to a language setting (English / Hindi / Hinglish) with string tables.
- [ ] C5. **24 tools on an 8B model** in one prompt (`src/ai/tools.ts`, default `llama-3.1-8b-instant`). After B3, the phone only keeps device-action tools; reasoning lives in the brain.
- [x] C6. *(written: `getRecentMemories` — newest 60 in chat, 40 in drafts)* **Unbounded memory in prompt:** `getMemories` loads every memory into every request. Resolved by B9 (brain retrieval); until then add a limit.
- [x] C7. *(written: Settings switch "Send message text to AI & brain"; off strips text from sync events, reply_sent and the local prompt)* **Privacy:** other people's messages, call logs and screen text go to free LLM tiers that may train on data. Add a setting: "send message contents to AI" on/off; summarise locally where possible; keep the Settings privacy note accurate.
- [ ] C8. **Permissions surface:** `QUERY_ALL_PACKAGES`, `SYSTEM_ALERT_WINDOW`, Accessibility, call log — fine for sideloading, but document why each is needed and make each feature optional/off by default.
- [ ] C9. *(deliberately not done blind — refactor only once FV passes, with the app running)* **Code health:** split `PhoneHelper.kt` (813 lines) by concern (contacts, calls, WhatsApp, audio); `src/app/settings.tsx` (616) and `src/app/index.tsx` (568) into components.
- [ ] C10. **Phase 2 was never device-tested.** Run the device test checklist in CLAUDE.md "Next steps" and fix what breaks.
- [x] C11. *(written: CLAUDE.md + README rewritten for the current architecture)* **Docs out of date:** CLAUDE.md says Gemini-only / schema v2 (actual: Groq + Gemini, schema v4); README phase table. Update both.
- [ ] C12. Smaller commits from now on (one feature per commit).

---

## Phase D — Make the brain smarter

- [ ] D1. **Semantic memory:** Workers AI embeddings (multilingual model, e.g. `@cf/baai/bge-m3`) + Vectorize index for facts, episodes and research notes. Keep keyword scoring as fallback. Check free-tier limits.
- [ ] D2. **Sentinel agent (monitor everything):** user-defined "watches" (RSS/news topics, GitHub repos/issues, job posts, prices, websites). FRIDAY schedules her own polling per watch, scores importance against the user's goals, interrupts only for high-importance items, batches the rest into a digest at a learned free time.
- [ ] D3. **Long research jobs:** Cloudflare Workflows (or chained alarms) for multi-step research that takes minutes: plan → search → read 5–10 sources → cross-check → report saved as a note → ntfy/outbox link.
- [ ] D4. **Teacher curriculum import:** read markdown from Shani's `frontend-interview-prep` and `frontend-system-design` repos (GitHub API) → topics with levels; daily quiz at a learned free slot; weak-topic focus from `review_topic` history.
- [ ] D5. **Coach depth:** goal → milestones → weekly tasks table; habit streaks; weekly review she schedules herself (Sunday evening if routine shows free time); honest progress reports.
- [ ] D6. **Mood & energy model:** infer from chat tone + sleep + HRV + activity; ask a one-line check-in when uncertain; adapt tone and workload suggestions.
- [ ] D7. **Calendar (optional):** Google Calendar read access → routine + check-in timing know about meetings/exams.
- [ ] D8. **Free-tier guard:** per-provider daily counters in KV; pick model by remaining quota; degrade gracefully (shorter prompts, skip optional check-ins) instead of failing.
- [ ] D9. **Private tier:** optional local model (Ollama on a home machine or Oracle free VM reached via Tailscale/Cloudflare Tunnel) for message contents and health data.
- [ ] D10. **Dashboard:** small Cloudflare Pages site (same token) to view/edit profile, facts, goals, topics, upcoming check-ins, notes, health charts; delete anything.
- [ ] D11. **Data control:** `GET /export` (all data as JSON), `POST /forget-everything`; token rotation; simple rate limiting.
- [ ] D12. **Observability:** log provider, model, latency, tokens per call; `/state` shows today's usage.
- [ ] D13. **Reflection quality:** weekly "deep reflection" over the last 7 episodes to update long-term profile and spot trends (sleep debt, slipping goals).

---

## Phase E — Later

- [ ] Release APK signing, app icon/name branding.
- [ ] Battery audit of the foreground service + background sync.
- [ ] Per-contact rules (ignore / notify / suggest reply / opt-in auto-reply with confirm).
- [ ] Multiple voices / better Hindi TTS.
