// Tools the agents can call. Each agent only sees the subset it needs (see agents.ts),
// which keeps small free models accurate.

import type { DeviceAction, Env, ToolSchema } from './types';
import type { Store } from './store';
import { addFact, forgetFact, recall } from './memory';
import {
  addLoop,
  addToPlaybook,
  askLater,
  closeLoop,
  disableRule,
  listRules,
  nextRuleTime,
  openLoops,
  removeFromPlaybook,
  saveRule,
  validateRule,
  type RuleAction,
  type RuleTrigger,
} from './training';
import { classForDeviceAction, getAutonomy, levelFor, setAutonomy } from './autonomy';
import { createTask, listTasks, TASK_KINDS } from './tasks';
import { addPlanItem, buildDayPlan, getPlan, planDay, setPlanStatus } from './plan';
import { logMood, predictMood } from './ml/mood';
import { computeRoutine, describeRoutine } from './routine';
import { healthSeries, healthSummary, KNOWN_METRICS } from './health';
import { readPage, webSearch } from './search';
import { DAY, HOUR, fmtLocal, nextLocalTime } from './time';

export interface ToolContext {
  store: Store;
  env: Env;
  now: number;
  tz: string;
  /** Inserts a wakeup and re-arms the Durable Object alarm. Returns wakeup id. */
  schedule: (at: number, kind: 'checkin' | 'reflect' | 'rule' | 'task', agent: string, reason: string) => number;
  /** Optional list of device actions requested during this turn for phone-side confirmation. */
  actions?: DeviceAction[];
}

interface Tool {
  schema: ToolSchema;
  run: (args: Record<string, unknown>, ctx: ToolContext) => Promise<unknown> | unknown;
}

const fn = (name: string, description: string, properties: Record<string, unknown>, required: string[] = []): ToolSchema => ({
  type: 'function',
  function: { name, description, parameters: { type: 'object', properties, required } },
});

const str = (description: string) => ({ type: 'string', description });
const num = (description: string) => ({ type: 'number', description });

export const TOOLS: Record<string, Tool> = {
  /* ------------------------------ memory ------------------------------ */
  remember: {
    schema: fn(
      'remember',
      'Save a durable fact about the user (preference, person, goal, health info, routine, opinion). Call it whenever you learn something worth knowing next week.',
      {
        text: str('The fact, written in third person, e.g. "Shani prefers learning in the evening".'),
        kind: { type: 'string', enum: ['fact', 'preference', 'person', 'goal', 'health', 'routine'] },
        importance: num('1 (trivia) .. 5 (core to who they are)'),
      },
      ['text'],
    ),
    run: (a, { store, now }) => ({ id: addFact(store, String(a.text ?? ''), String(a.kind ?? 'fact'), Number(a.importance ?? 3), now) }),
  },
  forget: {
    schema: fn('forget', 'Forget a saved fact by id (when the user says it is wrong or outdated).', { id: num('Fact id') }, ['id']),
    run: (a, { store }) => {
      forgetFact(store, Number(a.id));
      return { ok: true };
    },
  },
  recall: {
    schema: fn('recall', 'Search long-term memory about the user.', { query: str('What to look for') }, ['query']),
    run: (a, { store, now }) => recall(store, String(a.query ?? ''), 10, now).map((f) => ({ id: f.id, text: f.text, kind: f.kind })),
  },

  /* ------------------------------ routine / time ------------------------------ */
  get_routine: {
    schema: fn('get_routine', "Get the user's learned daily routine (wake/sleep, active hours) and current local time.", {}),
    run: (_a, { store, tz, now }) => ({ now: fmtLocal(now, tz), routine: describeRoutine(computeRoutine(store, tz, now)) }),
  },
  schedule_checkin: {
    schema: fn(
      'schedule_checkin',
      'Schedule yourself to proactively check on / remind / follow up with the user later. Use when the user asks for a reminder, or when a follow-up would genuinely help (e.g. ask how the interview went).',
      {
        reason: str('What to do or ask at that time, with enough context to act on it later.'),
        in_minutes: num('Minutes from now (use this OR local_time).'),
        local_time: str('Local time HH:MM (24h). Next occurrence is used.'),
        agent: { type: 'string', enum: ['companion', 'coach', 'teacher', 'researcher', 'health'] },
      },
      ['reason'],
    ),
    run: (a, { now, tz, schedule }) => {
      let at: number | null = null;
      if (Number.isFinite(Number(a.in_minutes)) && Number(a.in_minutes) > 0) at = now + Number(a.in_minutes) * 60_000;
      else if (typeof a.local_time === 'string' && /^\d{1,2}:\d{2}$/.test(a.local_time)) {
        const [h, m] = a.local_time.split(':').map(Number);
        if (h >= 0 && h < 24 && m >= 0 && m < 60) at = nextLocalTime(a.local_time, tz, now);
      }
      if (!at) return { ok: false, error: 'Give in_minutes or local_time (HH:MM).' };
      const id = schedule(at, 'checkin', String(a.agent ?? 'companion'), String(a.reason ?? ''));
      return { ok: true, id, at: fmtLocal(at, tz) };
    },
  },
  list_checkins: {
    schema: fn('list_checkins', 'List upcoming scheduled check-ins / reminders.', {}),
    run: (_a, { store, tz }) =>
      store
        .all<{ id: number; at: number; agent: string; reason: string }>(
          "SELECT id, at, agent, reason FROM wakeups WHERE status = 'pending' AND kind = 'checkin' ORDER BY at LIMIT 20",
        )
        .map((w) => ({ id: w.id, at: fmtLocal(w.at, tz), agent: w.agent, reason: w.reason })),
  },
  cancel_checkin: {
    schema: fn('cancel_checkin', 'Cancel a scheduled check-in by id.', { id: num('Check-in id') }, ['id']),
    run: (a, { store }) => {
      store.run("UPDATE wakeups SET status = 'cancelled' WHERE id = ? AND status = 'pending'", Number(a.id));
      return { ok: true };
    },
  },
  recent_activity: {
    schema: fn('recent_activity', 'What happened on the phone recently (notifications, calls, app usage counts).', {
      hours: num('Look-back window in hours (default 6).'),
    }),
    run: (a, { store, now }) => {
      const hours = Math.min(72, Number(a.hours ?? 6) || 6);
      const counts = store.all<{ type: string; n: number }>(
        'SELECT type, COUNT(*) AS n FROM events WHERE ts >= ? GROUP BY type ORDER BY n DESC',
        now - hours * HOUR,
      );
      const latest = store
        .all<{ type: string; ts: number; data: string }>(
          "SELECT type, ts, data FROM events WHERE ts >= ? AND type IN ('notification','call') ORDER BY ts DESC LIMIT 15",
          now - hours * HOUR,
        )
        .map((e) => {
          let data: unknown = {};
          try {
            data = JSON.parse(e.data);
          } catch {}
          return { type: e.type, at: new Date(e.ts).toISOString(), data };
        });
      return { hours, counts, latest };
    },
  },

  /* ------------------------------ coach ------------------------------ */
  set_goal: {
    schema: fn(
      'set_goal',
      'Create a goal the user wants to achieve.',
      { title: str('Goal'), why: str('Why it matters to them'), target_date: str('YYYY-MM-DD, optional') },
      ['title'],
    ),
    run: (a, { store, now }) => ({
      id: store.insert(
        'INSERT INTO goals (title, why, target_date, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
        String(a.title ?? ''),
        String(a.why ?? ''),
        String(a.target_date ?? ''),
        now,
        now,
      ),
    }),
  },
  update_goal: {
    schema: fn(
      'update_goal',
      'Log progress on a goal, change its % or status.',
      {
        id: num('Goal id'),
        progress: num('0..100'),
        status: { type: 'string', enum: ['active', 'done', 'dropped'] },
        note: str('What happened (logged with timestamp)'),
      },
      ['id'],
    ),
    run: (a, { store, now }) => {
      const id = Number(a.id);
      if (a.progress != null) store.run('UPDATE goals SET progress = ?, updated_at = ? WHERE id = ?', Math.max(0, Math.min(100, Number(a.progress))), now, id);
      if (a.status) store.run('UPDATE goals SET status = ?, updated_at = ? WHERE id = ?', String(a.status), now, id);
      if (a.note) store.run('INSERT INTO goal_logs (goal_id, ts, note) VALUES (?, ?, ?)', id, now, String(a.note));
      return { ok: true };
    },
  },
  list_goals: {
    schema: fn('list_goals', "List the user's goals with progress and the latest log notes.", {
      include_done: { type: 'boolean' },
    }),
    run: (a, { store }) => {
      const goals = store.all<{ id: number; title: string; why: string; target_date: string; status: string; progress: number }>(
        a.include_done ? 'SELECT * FROM goals ORDER BY id' : "SELECT * FROM goals WHERE status = 'active' ORDER BY id",
      );
      return goals.map((g) => ({
        ...g,
        recent: store
          .all<{ ts: number; note: string }>('SELECT ts, note FROM goal_logs WHERE goal_id = ? ORDER BY ts DESC LIMIT 3', g.id)
          .map((l) => l.note),
      }));
    },
  },

  /* ------------------------------ teacher ------------------------------ */
  add_topic: {
    schema: fn(
      'add_topic',
      'Add a topic the user is learning, for spaced-repetition review.',
      { name: str('Topic, e.g. "Binary search on answer"'), subject: str('e.g. DSA, system design'), level: num('1..5 current level'), notes: str('Key points / where they struggle') },
      ['name'],
    ),
    run: (a, { store, now }) => ({
      id: store.insert(
        'INSERT INTO topics (name, subject, level, notes, next_review, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        String(a.name ?? ''),
        String(a.subject ?? ''),
        Number(a.level ?? 1),
        String(a.notes ?? ''),
        now + DAY,
        now,
      ),
    }),
  },
  review_topic: {
    schema: fn(
      'review_topic',
      'Record how well the user recalled a topic in a quiz (0 = blank, 3 = with effort, 5 = perfect). Schedules the next review (SM-2).',
      { id: num('Topic id'), quality: num('0..5'), notes: str('What they got wrong, optional') },
      ['id', 'quality'],
    ),
    run: (a, { store, now, tz }) => {
      const t = store.first<{ interval_days: number; ease: number; reviews: number; notes: string }>(
        'SELECT interval_days, ease, reviews, notes FROM topics WHERE id = ?',
        Number(a.id),
      );
      if (!t) return { ok: false, error: 'No such topic' };
      const rawQ = Number(a.quality);
      if (!Number.isFinite(rawQ)) return { ok: false, error: 'quality must be a number 0..5' };
      const q = Math.max(0, Math.min(5, rawQ));
      let ease = Math.max(1.3, t.ease + (0.1 - (5 - q) * (0.08 + (5 - q) * 0.02)));
      let interval = q < 3 ? 1 : t.reviews === 0 ? 1 : t.reviews === 1 ? 3 : Math.round(t.interval_days * ease);
      if (q < 3) ease = Math.max(1.3, ease - 0.2);
      const next = now + interval * DAY;
      const notes = a.notes ? `${t.notes}\n[${new Date(now).toISOString().slice(0, 10)}] ${a.notes}`.trim() : t.notes;
      store.run(
        'UPDATE topics SET ease = ?, interval_days = ?, next_review = ?, reviews = reviews + 1, notes = ? WHERE id = ?',
        ease,
        interval,
        next,
        notes,
        Number(a.id),
      );
      return { ok: true, next_review: fmtLocal(next, tz), interval_days: interval };
    },
  },
  due_reviews: {
    schema: fn('due_reviews', 'Topics due for review now, plus all topics being learned.', {}),
    run: (_a, { store, now }) => ({
      due: store.all('SELECT id, name, subject, level, notes FROM topics WHERE next_review <= ? ORDER BY next_review LIMIT 10', now),
      all: store.all('SELECT id, name, subject, level FROM topics ORDER BY subject, name LIMIT 50'),
    }),
  },

  /* ------------------------------ researcher ------------------------------ */
  web_search: {
    schema: fn('web_search', 'Search the live web. Use clear English queries.', { query: str('Search query') }, ['query']),
    run: (a, { env }) => webSearch(env, String(a.query ?? '')),
  },
  read_page: {
    schema: fn('read_page', 'Read the text of a web page (to go deeper than search snippets).', { url: str('http(s) URL') }, ['url']),
    run: (a) => readPage(String(a.url ?? '')),
  },
  save_note: {
    schema: fn(
      'save_note',
      'Save a research note / report for the user to read later.',
      { title: str('Title'), body: str('Findings, in clear bullet points'), sources: str('Source URLs, comma separated') },
      ['title', 'body'],
    ),
    run: (a, { store, now }) => ({
      id: store.insert(
        'INSERT INTO notes (ts, title, body, sources) VALUES (?, ?, ?, ?)',
        now,
        String(a.title ?? ''),
        String(a.body ?? ''),
        String(a.sources ?? ''),
      ),
    }),
  },
  search_notes: {
    schema: fn('search_notes', 'Search previously saved research notes.', { query: str('Keywords') }, ['query']),
    run: (a, { store }) =>
      store.all(
        'SELECT id, ts, title, substr(body, 1, 600) AS body, sources FROM notes WHERE title LIKE ? OR body LIKE ? ORDER BY ts DESC LIMIT 5',
        `%${String(a.query ?? '')}%`,
        `%${String(a.query ?? '')}%`,
      ),
  },

  /* ------------------------------ health ------------------------------ */
  health_summary: {
    schema: fn('health_summary', 'Summary of wearable health data (heart rate, sleep, steps, SpO2, HRV...).', {
      days: num('Look-back window in days (default 7).'),
    }),
    run: (a, { store, now }) => healthSummary(store, now, Math.min(60, Number(a.days ?? 7) || 7)),
  },
  health_series: {
    schema: fn(
      'health_series',
      'Raw time series of one health metric (downsampled).',
      { metric: { type: 'string', enum: [...KNOWN_METRICS] }, hours: num('Look-back hours (default 24)') },
      ['metric'],
    ),
    run: (a, { store, now }) => healthSeries(store, String(a.metric), now, Math.min(24 * 30, Number(a.hours ?? 24) || 24)),
  },

  /* ------------------------------ training ------------------------------ */
  learn_rule: {
    schema: fn(
      'learn_rule',
      'Learn a standing rule the user teaches ("whenever/every time/always X, do Y", "never tell me about X"). ' +
        'First call with confirmed=false to get a draft, read it back to the user in one sentence, and only after they agree call again with confirmed=true.',
      {
        text: str('The rule in plain language, e.g. "When Mom calls and I miss it, tell me immediately".'),
        trigger: {
          type: 'object',
          description:
            'When it fires. {"type":"event","event_type":"notification|call|app_open","app":"substring","person":"substring","direction":"incoming|outgoing|missed|answered","text_contains":"substring"} ' +
            '| {"type":"time","local_time":"HH:MM","days":[0..6 Sun..Sat, empty=every day]} | {"type":"health","metric":"sleep_session|resting_heart_rate|spo2|steps|...","op":"<|>","value":number} | {"type":"routine","moment":"first_unlock"}',
        },
        action: {
          type: 'object',
          description:
            'What to do. {"type":"notify|remind|start_task|ignore","message":"what to tell the user","agent":"companion|coach|teacher|researcher|health (start_task)","urgent":false}',
        },
        confirmed: { type: 'boolean', description: 'true only after the user agreed to the read-back.' },
      },
      ['text', 'trigger', 'action'],
    ),
    run: (a, { store, now, tz, schedule }) => {
      const trigger = (a.trigger ?? {}) as RuleTrigger;
      const action = (a.action ?? {}) as RuleAction;
      const err = validateRule(trigger, action);
      if (err) return { ok: false, error: err };
      if (!a.confirmed) return { ok: true, draft: true, readBack: String(a.text), note: 'Read this back to the user and ask to confirm before saving.' };
      const id = saveRule(store, String(a.text), trigger, action, now);
      if (trigger.type === 'time') schedule(nextRuleTime(trigger, tz, now), 'rule', action.agent ?? 'companion', String(id));
      return { ok: true, saved: true, id };
    },
  },
  list_rules: {
    schema: fn('list_rules', 'List the rules the user has taught you.', {}),
    run: (_a, { store }) => listRules(store).map((r) => ({ id: r.id, text: r.text, fired: r.fired_count })),
  },
  disable_rule: {
    schema: fn('disable_rule', 'Stop following a taught rule (user says to drop / change it).', { id: num('Rule id') }, ['id']),
    run: (a, { store }) => {
      disableRule(store, Number(a.id));
      return { ok: true };
    },
  },
  update_playbook: {
    schema: fn(
      'update_playbook',
      'Update your playbook ("how to work with the user") when they tell you how they want you to behave, what matters, what to avoid.',
      {
        section: { type: 'string', enum: ['Priorities', 'How to talk to me', 'Do', "Don't", 'People', 'Work & learning style'] },
        add: str('Short instruction to yourself to add.'),
        remove: str('Text of an existing bullet to remove (substring).'),
      },
      ['section'],
    ),
    run: (a, { store }) => {
      if (a.remove) removeFromPlaybook(store, String(a.remove));
      if (a.add) addToPlaybook(store, String(a.section ?? 'Do'), String(a.add));
      return { ok: true };
    },
  },
  track_loop: {
    schema: fn(
      'track_loop',
      'Track something in flight: the user promised to do something, someone is waiting for their reply, or a follow-up is needed.',
      {
        summary: str('What is pending, e.g. "Send Rahul the resume"'),
        kind: { type: 'string', enum: ['todo', 'waiting_reply', 'follow_up', 'promise'] },
        person: str('Person involved, if any'),
        due_in_hours: num('Optional deadline in hours from now'),
      },
      ['summary'],
    ),
    run: (a, { store, now }) => ({
      id: addLoop(
        store,
        String(a.summary ?? ''),
        String(a.kind ?? 'todo'),
        String(a.person ?? ''),
        Number(a.due_in_hours) > 0 ? now + Number(a.due_in_hours) * HOUR : 0,
        'chat',
        now,
      ),
    }),
  },
  close_loop: {
    schema: fn('close_loop', 'Mark an open loop done (or dropped).', { id: num('Loop id'), dropped: { type: 'boolean' } }, ['id']),
    run: (a, { store }) => {
      closeLoop(store, Number(a.id), a.dropped ? 'dropped' : 'done');
      return { ok: true };
    },
  },
  list_loops: {
    schema: fn('list_loops', 'List open loops (pending promises, replies, follow-ups).', {}),
    run: (_a, { store }) => openLoops(store, 20),
  },
  ask_later: {
    schema: fn(
      'ask_later',
      'When you are unsure about something important about the user (who someone is, what they prefer, what is urgent), queue a question to ask them at a good moment instead of guessing.',
      { question: str('The question'), why: str('Why you need to know'), topic: { type: 'string', enum: ['person', 'preference', 'routine', 'goal', 'context'] } },
      ['question'],
    ),
    run: (a, { store, now }) => ({ id: askLater(store, String(a.question ?? ''), String(a.why ?? ''), String(a.topic ?? ''), now) }),
  },

  /* ------------------------------ tasks, plan, autonomy ------------------------------ */
  start_task: {
    schema: fn(
      'start_task',
      'Start work you do on your own in the background and report back when done: research (deep multi-source web research → report), ' +
        'quiz_prep (quiz from due topics), plan_day (re-plan today), draft_replies (drafts for people waiting on the user), weekly_report, custom.',
      {
        kind: { type: 'string', enum: [...TASK_KINDS] },
        title: str('Short title, e.g. "Best way to learn system design in 8 weeks"'),
        question: str('For research: the exact question.'),
        topic: str('For quiz_prep: optional single topic.'),
        instruction: str('For custom: what to do.'),
        why: str('Why this helps the user (shown to them).'),
      },
      ['kind', 'title'],
    ),
    run: (a, { store, now, schedule }) =>
      createTask(
        store,
        { schedule },
        {
          kind: String(a.kind),
          title: String(a.title ?? ''),
          input: { question: a.question, topic: a.topic, instruction: a.instruction },
          origin: 'user',
          reason: String(a.why ?? ''),
        },
        now,
      ),
  },
  list_tasks: {
    schema: fn('list_tasks', 'Your recent and running background tasks with results.', {}),
    run: (_a, { store }) => listTasks(store, 10).map((t) => ({ ...t, result: t.result.slice(0, 600) })),
  },
  get_plan: {
    schema: fn('get_plan', "Today's plan (items with ids and status) and the focus of the day.", {}),
    run: (_a, { store, now, tz }) => ({ day: planDay(now, tz), focus: store.getKV<string>('plan_focus', ''), items: getPlan(store, planDay(now, tz)) }),
  },
  update_plan_item: {
    schema: fn(
      'update_plan_item',
      'Mark a plan item done / skipped / todo (e.g. during the evening review).',
      { id: num('Plan item id'), status: { type: 'string', enum: ['done', 'skipped', 'todo'] } },
      ['id', 'status'],
    ),
    run: (a, { store }) => {
      setPlanStatus(store, Number(a.id), String(a.status) as 'done' | 'skipped' | 'todo');
      return { ok: true };
    },
  },
  add_plan_item: {
    schema: fn(
      'add_plan_item',
      "Add something to today's (or tomorrow's) plan.",
      { title: str('What to do'), at: str('Optional HH:MM'), tomorrow: { type: 'boolean' } },
      ['title'],
    ),
    run: (a, { store, now, tz }) => ({
      id: addPlanItem(store, planDay(a.tomorrow ? now + 24 * HOUR : now, tz), String(a.title ?? ''), 'user', 0, String(a.at ?? ''), now),
    }),
  },
  replan_day: {
    schema: fn('replan_day', "Rebuild today's plan now (keeps existing items, adds what is missing).", {}),
    run: async (_a, { store, env, now, tz }) => {
      const p = await buildDayPlan(store, env, now, tz, true);
      return { focus: p.focus, items: p.items };
    },
  },
  get_autonomy: {
    schema: fn('get_autonomy', 'What you are allowed to do on your own (do / ask_first / never) per action class.', {}),
    run: (_a, { store }) => getAutonomy(store),
  },
  set_autonomy: {
    schema: fn(
      'set_autonomy',
      'Change what you may do on your own, ONLY when the user explicitly asks. Read the change back first (confirmed=false), apply after they agree (confirmed=true). ' +
        'Messages/calls to other people can never be "do"; payments are always "never".',
      {
        action_class: { type: 'string', enum: ['research', 'notes', 'plans', 'quizzes', 'reminders', 'checkins', 'drafts', 'reports', 'message', 'reply', 'call', 'open_app', 'post'] },
        level: { type: 'string', enum: ['do', 'ask_first', 'never'] },
        confirmed: { type: 'boolean' },
      },
      ['action_class', 'level'],
    ),
    run: (a, { store, now }) => {
      if (!a.confirmed) return { draft: true, readBack: `${a.action_class} → ${a.level}`, note: 'Confirm with the user before applying.' };
      const err = setAutonomy(store, String(a.action_class), String(a.level), now);
      return err ? { ok: false, error: err } : { ok: true };
    },
  },

  log_mood: {
    schema: fn(
      'log_mood',
      'Record how the user feels when they tell you (e.g. in the evening review): mood 1–5, energy 1–5. This trains your mood model.',
      { mood: num('1 awful … 5 great'), energy: num('1 drained … 5 full of energy (optional)'), note: str('Optional short reason in their words') },
      ['mood'],
    ),
    run: (a, { store, now, tz }) => {
      if (!Number.isFinite(Number(a.mood))) return { ok: false, error: 'mood 1-5 required' };
      return { ok: true, id: logMood(store, Number(a.mood), Number(a.energy ?? 0) || 0, String(a.note ?? ''), now, tz) };
    },
  },
  estimate_mood: {
    schema: fn('estimate_mood', "Your own model's estimate of the user's mood/energy today (from sleep, body signals, yesterday).", {}),
    run: (_a, { store, now, tz }) => predictMood(store, now, tz),
  },

  /* ------------------------------ skills (taught procedures) ------------------------------ */
  learn_skill: {
    schema: fn(
      'learn_skill',
      'Learn a multi-step procedure the user teaches ("my morning routine is …", "when I say focus mode, do X then Y"). ' +
        'Draft first (confirmed=false), read the steps back, save with confirmed=true after they agree. Can then be run by name or by a rule.',
      {
        name: str('Short name, e.g. "morning routine"'),
        steps: { type: 'array', items: { type: 'string' }, description: 'Ordered steps, each a concrete instruction to yourself.' },
        confirmed: { type: 'boolean' },
      },
      ['name', 'steps'],
    ),
    run: (a, { store, now }) => {
      const steps = (Array.isArray(a.steps) ? a.steps : []).map(String).filter(Boolean).slice(0, 12);
      const name = String(a.name ?? '').trim();
      if (!name || !steps.length) return { ok: false, error: 'name and steps required' };
      if (!a.confirmed) return { draft: true, readBack: `${name}: ${steps.map((x, i) => `${i + 1}) ${x}`).join(' ')}` };
      store.run(
        'INSERT INTO skills (name, steps, created_at) VALUES (?, ?, ?) ON CONFLICT(name) DO UPDATE SET steps = excluded.steps',
        name,
        JSON.stringify(steps),
        now,
      );
      return { ok: true, saved: name };
    },
  },
  list_skills: {
    schema: fn('list_skills', 'Procedures the user has taught you.', {}),
    run: (_a, { store }) =>
      store.all<{ name: string; steps: string; runs: number }>('SELECT name, steps, runs FROM skills ORDER BY name').map((s) => ({ ...s, steps: JSON.parse(s.steps) })),
  },
  run_skill: {
    schema: fn('run_skill', 'Run a taught procedure by name (in the background, results reported back).', { name: str('Skill name') }, ['name']),
    run: (a, { store, now, schedule }) => {
      const sk = store.first<{ name: string; steps: string }>('SELECT name, steps FROM skills WHERE name = ? COLLATE NOCASE', String(a.name ?? ''));
      if (!sk) return { ok: false, error: `No skill called "${a.name}". Use list_skills.` };
      const steps = JSON.parse(sk.steps) as string[];
      store.run('UPDATE skills SET runs = runs + 1, last_run_at = ? WHERE name = ?', now, sk.name);
      return createTask(
        store,
        { schedule },
        {
          kind: 'custom',
          title: `Routine: ${sk.name}`,
          input: { instruction: `Do the user's routine "${sk.name}" step by step:\n${steps.map((x, i) => `${i + 1}. ${x}`).join('\n')}\nThen report what you did and found in a few lines.` },
          origin: 'user',
          reason: 'you asked me to run it',
        },
        now,
      );
    },
  },

  /* ------------------------------ phone device actions ------------------------------ */
  request_phone_action: {
    schema: fn(
      'request_phone_action',
      'Ask the user phone to perform a local device action after showing a confirmation card (call, open app, draft WhatsApp message, or mute voice).',
      {
        type: { type: 'string', enum: ['call', 'open_app', 'send_whatsapp', 'go_quiet'] },
        contact: str('Contact name or phone number (for call / send_whatsapp)'),
        app: str('App name to open (for open_app)'),
        message: str('Message draft text (for send_whatsapp)'),
        mode: { type: 'string', enum: ['phone', 'whatsapp_voice', 'whatsapp_video'] },
        minutes: num('Minutes to stay quiet (for go_quiet)'),
      },
      ['type'],
    ),
    run: (a, ctx) => {
      if (levelFor(ctx.store, classForDeviceAction(String(a.type))) === 'never') {
        return { queued: false, error: `The user told you never to do "${classForDeviceAction(String(a.type))}" — do not suggest it.` };
      }
      const action: DeviceAction = {
        type: String(a.type) as DeviceAction['type'],
        ...(a.contact ? { contact: String(a.contact) } : {}),
        ...(a.app ? { app: String(a.app) } : {}),
        ...(a.message ? { message: String(a.message) } : {}),
        ...(a.mode ? { mode: String(a.mode) as DeviceAction['mode'] } : {}),
        ...(Number.isFinite(Number(a.minutes)) ? { minutes: Number(a.minutes) } : {}),
      };
      ctx.actions?.push(action);
      return { queued: true, requiresUserConfirm: true, action };
    },
  },
};

export function toolSchemas(names: string[]): ToolSchema[] {
  return names.filter((n) => TOOLS[n]).map((n) => TOOLS[n].schema);
}

export async function runTool(name: string, rawArgs: string, ctx: ToolContext): Promise<string> {
  const tool = TOOLS[name];
  if (!tool) return JSON.stringify({ error: `Unknown tool ${name}` });
  let args: Record<string, unknown> = {};
  try {
    args = rawArgs ? (JSON.parse(rawArgs) as Record<string, unknown>) : {};
  } catch {
    return JSON.stringify({ error: 'Arguments were not valid JSON.' });
  }
  try {
    const out = await tool.run(args, ctx);
    const s = JSON.stringify(out ?? { ok: true });
    return s.length > 14_000 ? `${s.slice(0, 14_000)}…(truncated)` : s;
  } catch (e) {
    return JSON.stringify({ error: (e as Error).message });
  }
}
