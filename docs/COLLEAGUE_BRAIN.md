# FRIDAY as a trainable colleague — spec (Phase F)

## The problem

Phases A + B work technically, but FRIDAY still **feels like a chat app**:
- she only thinks when Shani types;
- phone events + health data are stored, but nothing visible comes out of them;
- there is no way to **train** her (teach procedures, correct behaviour, see what she learned);
- the home screen is a chat box.

## The goal

FRIDAY behaves like a **new colleague who keeps getting better**:

1. **Week 1:** asks a lot of questions, learns who Shani is, what matters, how they want things done.
2. **Trainable:** Shani can teach rules ("whenever X, do Y"), procedures ("my morning routine is…"),
   preferences and corrections — in plain language, by voice or text — and she applies them from then on.
3. **Shows her work:** what she noticed, what she's doing, what she finished, what needs Shani's decision.
4. **Takes initiative** on internal work (research, plans, quizzes, reminders, drafts) without being asked.
   Asks before anything that reaches other people (messages, calls, posts).
5. **Gets measurably better:** fewer corrections per week; a weekly "here's what I learned about you — correct me".

Autonomy default: **act on internal things, ask before outward things**. Shani can promote/demote per action
type through training ("you can always reply 'on my way' to Mom without asking").

---

## F0. Fix "installed app is not working" (do first)

The user reported the installed app does not work; no details yet. Before building anything:

- [ ] Reproduce on device. Collect `adb logcat | grep -iE "friday|ReactNativeJS|AndroidRuntime"` and brain `npm run logs`.
- [ ] Check: app opens? onboarding completes? Settings → Brain → Test connection OK? `/chat` returns? outbox notifications arrive? background sync worker runs (`adb shell dumpsys jobscheduler | grep -i friday`)?
- [ ] Fix every failure found; write each one down in `docs/DEVICE_TEST.md` with steps to verify.
- [ ] Add a **Diagnostics** screen in Settings: brain reachable, last sync time, last outbox poll, permissions granted (notifications, Health Connect, usage access, mic), pending queue size. This makes future "not working" reports self-explaining.

---

## F1. Attention loop — she is always thinking

Today `ingestEvents` / `ingestHealth` only store data. Add a triage step.

- [ ] After each ingest batch (phone syncs ~every 15 min), run **attention**:
  1. Deterministic pre-filter (cheap, no LLM): drop noise (OTP, promo, ongoing, excluded apps); apply **user rules** (F3) first.
  2. If anything remains: one `fast`-tier LLM call over the batch with goals, people, open loops and rules →
     for each item: `{importance 0-5, why, action: ignore | remember | observe | notify | start_task | ask_user}`.
  3. Execute actions. `observe` writes to `observations` (shown in the Mind feed). `notify` respects quiet hours
     unless importance 5.
- [ ] Bound cost: at most 1 attention call per batch, ~100/day. Skip LLM if the batch is empty after the pre-filter.
- [ ] Connect dots across time: attention sees the last 24 h of observations, so "Mom called twice + texted" becomes one observation.

Tables:
```sql
observations(id, ts, source, summary, importance, related_ids TEXT, status)  -- status: new | seen | acted | dismissed
open_loops(id, ts, kind, summary, person, due_at, status)                    -- promises, waiting-for-reply, follow-ups
```

## F2. Working memory ("what's on her mind")

- [ ] `open_loops`: things Shani said they'd do, people waiting on a reply, unanswered questions, unfinished tasks.
  Created by chat (LLM tool `track_loop`), attention and reflection; closed when resolved.
- [ ] Prompt includes top open loops + newest important observations, so every conversation knows what's going on.

## F3. Training — the core of "a colleague I can train"

### F3a. Rules ("whenever X, do Y")
- [ ] Tool `learn_rule`: FRIDAY converts plain language into a structured rule and **reads it back for confirmation** before saving.
  ```ts
  rules(id, text, trigger JSON, condition JSON, action JSON, autonomy, enabled, created_at, fired_count, last_fired_at)
  // trigger:  {type: "event", match: {type: "call", direction: "missed", person: "Mom"}}
  //           {type: "time", local_time: "21:00", days: [1,2,3,4,5]}
  //           {type: "health", metric: "sleep_session", op: "<", value: 360}
  //           {type: "routine", moment: "first_unlock" | "after_work" | "before_sleep"}
  // action:   {type: "notify" | "ask" | "start_task" | "remind" | "draft_reply", template?: string, agent?: string}
  // autonomy: "do" | "ask_first"
  ```
- [ ] Rules are evaluated deterministically in F1 step 1 and in the alarm loop (time / routine triggers).
- [ ] Tools `list_rules`, `update_rule`, `disable_rule`. Mind screen shows rules; long-press to edit/delete.

### F3b. Feedback on everything she does
- [ ] Every assistant message, observation, notification and finished task carries an id. Phone shows 👍 / 👎 / "Correct this".
- [ ] `POST /feedback {target_type, target_id, rating, correction?}` → `feedback` table.
- [ ] A correction is immediately turned (LLM, `smart` tier) into one of: new fact, fact update, new rule, playbook edit — and FRIDAY says what she changed ("Got it — I won't announce promo SMS anymore").

### F3c. Playbook — "how to work with Shani"
- [ ] A living document (KV `playbook`), ≤ 3,000 chars, sections: priorities, communication style, do / don't, people, work habits, learning style.
- [ ] Included in every system prompt (above facts). Updated by corrections (F3b) and nightly reflection.
- [ ] Shani can read and edit it in the app (Mind → "How I work with you"). `GET/PUT /playbook`.

### F3d. Skills (taught procedures)
- [ ] "Let me teach you my morning routine: …" → tool `learn_skill` saves `skills(id, name, steps JSON, trigger?, created_at)`.
- [ ] Runnable by name ("do my morning routine") or by a rule trigger. Steps can call any tool or device action.

### F3e. She asks to learn
- [ ] `questions(id, ts, question, why, topic, status, answer)`: when unsure about something important (who is this person, is this urgent, how do you want X), she queues a question instead of guessing.
- [ ] Asked at receptive moments (learned `bestTalkHours`), max 3/day, shown in Mind → "Needs you". Answers become facts / rules / playbook.
- [ ] **Onboarding interview** (first run, ~15 min, voice or text, can pause): goals (3 months, 1 year), work, daily routine, important people, what to learn, health context, how strict to be, what she must never do. Seeds facts, goals, playbook, rules.

### F3f. Weekly "what I learned"
- [ ] Self-scheduled weekly (learned free evening): "This week I learned: … I changed: … Am I wrong about anything?" with per-item 👍/👎.

## F4. Autonomy policy

- [ ] `autonomy` table / KV: per action class → `do | ask_first | never`.
  Defaults: internal (research, notes, plans, quizzes, reminders, schedule check-ins) = `do`;
  outward (send message, call, reply, post) = `ask_first`; payments/banking = `never`.
- [ ] Rules can override for a narrow case (rule autonomy). Changes only via explicit user instruction, confirmed by read-back.
- [ ] Every autonomous action is logged in `activity_log` and visible in the Mind feed ("I did X because Y").

## F5. Task engine — she does work on her own

- [ ] `tasks(id, created_at, title, goal, agent, status, steps JSON, result, origin)`; origin = user | rule | attention | reflection.
  status: queued → running → done | failed | needs_user.
- [ ] Runner: chained Durable Object alarms (one step per alarm, stays inside free CPU limits) or Cloudflare Workflows.
- [ ] Typical tasks: research a topic and write a note; prepare today's quiz from due topics; plan tomorrow; draft replies for open loops; weekly progress report.
- [ ] Results land in the Mind feed + outbox notification (respecting quiet hours).

## F6. Mind screen — new home of the app

Replace chat-as-home. Chat becomes a tab + a floating mic button.

```
┌──────────────────────────────────────┐
│  Good evening, Shani      ● thinking │
│  NOW      Researching "React 19 RSC"  │  ← running tasks
│  NEEDS YOU                            │  ← approvals, questions (F3e), drafts
│   • Reply to Rahul? [Send] [Edit]     │
│   • Is "Ankit" from work or college?  │
│  NOTICED                              │  ← observations (F1)
│   • 5h sleep 3 nights in a row        │
│   • Mom called twice today            │
│  DONE FOR YOU                         │  ← finished tasks, notes, briefing
│   • Today's DSA quiz ready (5 Qs)     │
│  PLANNED                              │  ← upcoming check-ins / tasks
│   • 21:30 evening review              │
└──────────────────────────────────────┘
```

- [ ] `GET /mind` returns all sections in one call. Pull-to-refresh + refresh on app foreground + after each sync.
- [ ] Every card: tap → detail; 👍/👎/Correct (F3b); swipe to dismiss.

## F7. Daily rhythm she owns (event-driven, not cron)

- [ ] **Morning briefing** on the first `unlock` after the learned wake time (routine trigger), spoken if voice is on:
  sleep, today's plan, what needs Shani, one focus suggestion.
- [ ] **Evening review** at a learned free time: 2-minute conversation — what got done, how they feel, plan for tomorrow → updates plan, goals, mood.
- [ ] **Weekly review** (F3f + goal progress).

## F8. Plans

- [ ] `plan_items(id, day, title, source, goal_id, status, at?)` — today's plan built from goals, due reviews, open loops, tasks.
- [ ] She adjusts the plan when things slip (missed item → reschedule or ask) and reports honestly in the evening review.

## F9. Voice of a colleague

- [ ] Persona update: reports like a colleague — "Done: … Found: … Need your call on: …". Short, specific, no fluff.
- [ ] She references what she learned ("you told me you prefer evenings for DSA, so I moved the quiz to 9 PM").

## F10. Measuring "she's getting better"

- [ ] Evals for training: teach a rule → simulate trigger → assert action. Correction → assert playbook/fact changed.
- [ ] Metrics in `/state`: corrections per week, 👍 ratio, questions asked/answered, rules fired, tasks done. Trend should improve week over week.

---

## API additions (brain)

| Route | Purpose |
|---|---|
| `GET /mind` | home screen sections |
| `POST /feedback` | 👍/👎/correction on any item |
| `GET/PUT /playbook` | read / edit the playbook |
| `GET /rules`, `PATCH /rules/:id`, `DELETE /rules/:id` | manage taught rules |
| `GET /questions`, `POST /questions/:id/answer` | her learning questions |
| `POST /approve/:id` | approve a pending outward action / draft |
| `GET /tasks`, `POST /tasks` | her work queue |
| `POST /interview` | onboarding interview turns |

## Build order

1. **F0** (make the installed app work + diagnostics).
2. **F3a–F3c** (rules, feedback, playbook) + **F2** — the training core.
3. **F6** Mind screen (with `/mind`) — makes everything visible.
4. **F1** attention loop.
5. **F3e** questions + onboarding interview.
6. **F4** autonomy + **F5** task engine.
7. **F7** daily rhythm + **F8** plans.
8. **F3d** skills, **F3f** weekly review, **F9**, **F10**.

Keep free-tier limits in mind: deterministic code first, `fast` tier for triage, `smart`/`long` only when needed.
Write tests for every new table/route, and evals for every training behaviour.
