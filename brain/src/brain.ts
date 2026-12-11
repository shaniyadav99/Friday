// FRIDAY's mind as one Durable Object: SQLite memory + an alarm she sets for herself.
// No cron jobs — every wake-up is a decision she made (a check-in, a reminder, the nightly reflection),
// timed around the routine she has learned.

import { DurableObject } from 'cloudflare:workers';
import type { AgentName, ChatResult, DeviceAction, Env, HealthSample, OutboxItem, PhoneEvent } from './types';
import { Store } from './store';
import { routeTurn, runAgent, SPECIALISTS } from './agents';
import { addChat, addFact, getProfile } from './memory';
import { checkHealth, healthSummary, ingestHealth } from './health';
import { computeRoutine, isLikelyAsleep, recordActivity, reflectionTime, wakeTime } from './routine';
import { reflect } from './reflect';
import { addObservation, processEvents, runRuleAction, type Effects } from './attention';
import { buildMind } from './mind';
import { interviewState, interviewStep, publicView } from './interview';
import { getAutonomy, setAutonomy } from './autonomy';
import { approveTask, cancelTask, createTask, listTasks, runTaskStep } from './tasks';
import { logMood, predictMood } from './ml/mood';
import { exportAll, resetModel, retrainImportance, weeklyModelReport } from './ml/report';
import { addPlanItem, buildDayPlan, getPlan, planDay, setPlanStatus } from './plan';
import { labelObservation, modelStats } from './ml/learn';
import { observePerson } from './ml/people';
import { betterTime, expireReachouts, recordEngagement, recordReachout } from './ml/timing';
import {
  answerQuestion,
  applyFeedback,
  closeLoop,
  disableRule,
  getPlaybook,
  healthMatches,
  learningStats,
  listRules,
  logActivity,
  nextRuleTime,
  setPlaybook,
} from './training';
import type { ToolContext } from './tools';
import { fmtLocal, logicalDay, nextLocalTime } from './time';

/** Events that mean the user themself is active (notifications alone do not). */
const USER_ACTIVE = new Set(['screen_on', 'unlock', 'app_open', 'user_present', 'typing', 'voice_command']);

const MAX_EVENTS_PER_CALL = 500;
const MAX_SAMPLES_PER_CALL = 5000;

export class FridayBrain extends DurableObject<Env> {
  private store: Store;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.store = new Store(ctx.storage.sql);
    ctx.blockConcurrencyWhile(async () => {
      this.store.migrate();
    });
  }

  private get tz() {
    return this.env.TIMEZONE || 'Asia/Kolkata';
  }

  private toolCtx(now = Date.now(), actions?: DeviceAction[]): ToolContext {
    return {
      store: this.store,
      env: this.env,
      now,
      tz: this.tz,
      schedule: (at, kind, agent, reason) => this.schedule(at, kind, agent, reason),
      actions,
    };
  }

  /* ------------------------------ scheduling ------------------------------ */

  private schedule(at: number, kind: 'checkin' | 'reflect' | 'rule' | 'task', agent: string, reason: string) {
    const id = this.store.insert(
      'INSERT INTO wakeups (at, kind, agent, reason, created_at) VALUES (?, ?, ?, ?, ?)',
      Math.round(at),
      kind,
      agent,
      reason,
      Date.now(),
    );
    this.armAlarm().catch((e) => console.error('[alarm] arm failed', (e as Error).message));
    return id;
  }

  private async armAlarm() {
    const next = this.store.first<{ at: number }>("SELECT at FROM wakeups WHERE status = 'pending' ORDER BY at LIMIT 1");
    if (!next) {
      await this.ctx.storage.deleteAlarm();
      return;
    }
    const target = Math.max(Number(next.at), Date.now() + 1_000);
    const current = await this.ctx.storage.getAlarm();
    if (current == null || Math.abs(current - target) > 1_000) await this.ctx.storage.setAlarm(target);
  }

  /** Make sure the nightly reflection is always on the calendar, timed to the learned bedtime. */
  private ensureReflection(now: number) {
    this.ensureEvening(now);
    const has = this.store.first("SELECT id FROM wakeups WHERE status = 'pending' AND kind = 'reflect'");
    if (has) return;
    const routine = computeRoutine(this.store, this.tz, now);
    this.schedule(nextLocalTime(reflectionTime(routine), this.tz, now), 'reflect', 'companion', 'nightly reflection');
  }

  /* ------------------------------ outbox ------------------------------ */

  private async enqueue(title: string, body: string, priority: OutboxItem['priority'], agent: string) {
    const now = Date.now();
    const outboxId = this.store.insert(
      'INSERT INTO outbox (ts, title, body, priority, agent) VALUES (?, ?, ?, ?, ?)',
      now,
      title,
      body,
      priority,
      agent,
    );
    // Timing model learns from whether non-urgent messages get a reaction.
    if (priority === 'normal' || priority === 'low') recordReachout(this.store, outboxId, now, this.tz);
    const topic = this.env.NTFY_TOPIC;
    if (!topic) return;
    const prio = { low: 2, normal: 3, high: 4, urgent: 5 }[priority];
    await fetch('https://ntfy.sh/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ topic, title, message: body, priority: prio, tags: ['robot'] }),
    }).catch((e) => console.warn('[ntfy] push failed', (e as Error).message));
  }

  /** Side effects the attention loop / rules may trigger. Respects quiet hours unless urgent. */
  private effects(now: number): Effects {
    return {
      notify: async (title, body, priority, agent, urgent) => {
        const routine = computeRoutine(this.store, this.tz, now);
        if (!urgent && isLikelyAsleep(routine, now, this.tz)) {
          addObservation(this.store, body, 3, agent, now); // shows up in the morning briefing / Mind feed instead
          return;
        }
        await this.enqueue(title, body, priority, agent);
      },
      startTask: (agent, reason, inMs = 5_000) => {
        this.schedule(now + inMs, 'checkin', agent, reason);
      },
      task: (kind, title, reason) => {
        createTask(this.store, { schedule: (a, k, ag, r) => this.schedule(a, k, ag, r) }, { kind, title, origin: 'routine', reason }, now);
      },
    };
  }

  private taskHooks(now: number) {
    return {
      schedule: (at: number, kind: 'checkin' | 'reflect' | 'rule' | 'task', agent: string, reason: string) => this.schedule(at, kind, agent, reason),
      notify: (title: string, body: string) => this.effects(now).notify(title, body, 'normal', 'task', false),
      observe: (summary: string, importance: number) => {
        addObservation(this.store, summary, importance, 'task', now);
      },
    };
  }

  /** Evening review (F7): once a day at a time they are usually free in the evening (learned), else 21:00. */
  private ensureEvening(now: number) {
    const pending = this.store.first("SELECT id FROM wakeups WHERE status = 'pending' AND kind = 'checkin' AND reason LIKE '[evening]%'");
    if (pending) return;
    const routine = computeRoutine(this.store, this.tz, now);
    const hour = routine.bestTalkHours.find((h) => h >= 18 && h <= 22) ?? 21;
    const at = nextLocalTime(`${String(hour).padStart(2, '0')}:30`, this.tz, now);
    const day = logicalDay(at, this.tz);
    if (this.store.getKV<string>('evening_day', '') === day || isLikelyAsleep(routine, at, this.tz)) return;
    this.store.setKV('evening_day', day);
    this.schedule(
      at,
      'checkin',
      'coach',
      '[evening] Evening review. Open warmly in 1–2 lines: ask how the day went and what got done (use get_plan and name the items), ' +
        'and how they feel (1–5). When they answer: mark plan items with update_plan_item, log mood with log_mood, add tomorrow items with add_plan_item (tomorrow=true). Keep it short.',
    );
  }

  /* ------------------------------ RPC: called from the Worker ------------------------------ */

  async chat(text: string, opts: { voice?: boolean } = {}): Promise<ChatResult> {
    const now = Date.now();
    const clean = text.trim().slice(0, 8_000);
    if (!clean) return { reply: '', agent: 'companion', toolsUsed: [] };

    recordActivity(this.store, now, this.tz, 'chat');
    recordEngagement(this.store, now);
    const agent = await routeTurn(this.env, clean, this.store);
    const actions: DeviceAction[] = [];
    const ctx = this.toolCtx(now, actions);
    const run = await runAgent({ agent, userText: clean, ctx, voice: opts.voice });
    const reply = run.reply || '…';

    addChat(this.store, 'user', clean, agent, now);
    const messageId = addChat(this.store, 'assistant', reply, agent, Date.now());
    this.ensureReflection(now);
    return { reply, agent, toolsUsed: run.toolsUsed, messageId, ...(actions.length ? { actions } : {}) };
  }

  async importFacts(facts: { text: string; kind?: string; importance?: number }[]) {
    const now = Date.now();
    let stored = 0;
    for (const f of (facts ?? []).slice(0, 500)) {
      if (!f || typeof f.text !== 'string' || !f.text.trim()) continue;
      const id = addFact(this.store, f.text, f.kind ?? 'fact', f.importance ?? 3, now);
      if (id > 0) stored++;
    }
    return { stored };
  }

  async ingestEvents(events: PhoneEvent[]) {
    const now = Date.now();
    let stored = 0;
    const accepted: PhoneEvent[] = [];
    for (const e of (events ?? []).slice(0, MAX_EVENTS_PER_CALL)) {
      if (!e || typeof e.type !== 'string' || !Number.isFinite(e.ts)) continue;
      const ts = Math.min(Math.round(e.ts), now);
      accepted.push({ type: e.type, ts, data: e.data ?? {} });
      observePerson(this.store, accepted[accepted.length - 1], now);
      if (e.type === 'app_open' && /friday/i.test(String(e.data?.app ?? ''))) recordEngagement(this.store, ts);
      this.store.run('INSERT INTO events (type, ts, data) VALUES (?, ?, ?)', e.type.slice(0, 40), ts, JSON.stringify(e.data ?? {}).slice(0, 4_000));
      const direction = typeof e.data?.direction === 'string' ? e.data.direction : '';
      if (USER_ACTIVE.has(e.type) || (e.type === 'call' && (direction === 'outgoing' || direction === 'answered'))) {
        recordActivity(this.store, ts, this.tz, 'phone');
      }
      stored++;
    }
    // Attention loop: rules, first-unlock briefing, triage. Never fails the upload.
    expireReachouts(this.store, now);
    let attention = { ruled: 0, triaged: 0, observed: 0, byModel: 0, learned: 0 };
    try {
      attention = await processEvents(this.store, this.env, accepted, this.effects(now), now, this.tz);
    } catch (e) {
      console.warn('[attention] failed', (e as Error).message);
    }
    this.ensureReflection(now);
    return { stored, attention };
  }

  async ingestHealth(samples: HealthSample[]) {
    const now = Date.now();
    const list = (samples ?? []).slice(0, MAX_SAMPLES_PER_CALL);
    const stored = ingestHealth(this.store, list);
    const alerts = checkHealth(this.store, list, now, this.env.USER_NAME || 'Boss');
    for (const a of alerts) {
      await this.enqueue(a.title, a.body, a.priority, 'health');
      this.store.run('INSERT INTO chat (role, content, agent, ts) VALUES (?, ?, ?, ?)', 'assistant', a.body, 'health', now);
      addObservation(this.store, a.body, a.priority === 'urgent' ? 5 : a.priority === 'high' ? 4 : 3, 'health', now);
    }
    // Taught health rules (e.g. "if I sleep under 6h, go easy on me tomorrow"); max once per 6h each.
    const healthRules = listRules(this.store).filter((r) => r.trigger.type === 'health');
    for (const r of healthRules) {
      if (now - r.last_fired_at < 6 * 3_600_000) continue;
      const hit = list.find((s) => now - s.ts < 24 * 3_600_000 && healthMatches(r.trigger, s.metric, s.value));
      if (hit) await runRuleAction(this.store, r, `${hit.metric} = ${Math.round(hit.value)}`, this.effects(now), now);
    }
    this.ensureReflection(now);
    return { stored, alerts: alerts.map((a) => ({ title: a.title, priority: a.priority })) };
  }

  async drainOutbox(): Promise<OutboxItem[]> {
    const items = this.store.all<OutboxItem>(
      'SELECT id, ts, title, body, priority, agent FROM outbox WHERE delivered = 0 ORDER BY ts LIMIT 50',
    );
    if (items.length) {
      this.store.run(
        `UPDATE outbox SET delivered = 1 WHERE id IN (${items.map(() => '?').join(',')})`,
        ...items.map((i) => i.id),
      );
    }
    return items;
  }

  /* ------------------------------ training & Mind ------------------------------ */

  async mind() {
    recordEngagement(this.store, Date.now()); // opening the Mind screen = paying attention to her
    return buildMind(this.store, this.tz, this.env.USER_NAME || 'Boss');
  }

  async feedback(input: { target_type: string; target_id: number; rating: number; correction?: string }) {
    const now = Date.now();
    recordEngagement(this.store, now);
    // Explicit judgement on something she noticed is the strongest training signal for her own model.
    if (input.target_type === 'observation' && (input.rating !== 0 || input.correction)) {
      labelObservation(this.store, input.target_id, input.rating > 0, 1, 'feedback', now);
    }
    return applyFeedback(this.store, this.env, input, now);
  }

  async interview(action: string, text = '') {
    recordEngagement(this.store, Date.now());
    return interviewStep(this.store, this.env, action, text);
  }

  /* ------------------------------ tasks, plan, autonomy ------------------------------ */

  async tasks() {
    return { tasks: listTasks(this.store, 30) };
  }

  async newTask(t: { kind: string; title: string; input?: Record<string, unknown> }) {
    recordEngagement(this.store, Date.now());
    return createTask(this.store, this.taskHooks(Date.now()), { ...t, origin: 'user' });
  }

  async approve(id: number) {
    return approveTask(this.store, this.taskHooks(Date.now()), id);
  }

  async cancel(id: number) {
    return cancelTask(this.store, id);
  }

  async plan() {
    const now = Date.now();
    const day = planDay(now, this.tz);
    return { day, focus: this.store.getKV<string>('plan_focus', ''), items: getPlan(this.store, day) };
  }

  async replan() {
    const now = Date.now();
    return buildDayPlan(this.store, this.env, now, this.tz, true);
  }

  async addToPlan(title: string, at = '') {
    const now = Date.now();
    return { id: addPlanItem(this.store, planDay(now, this.tz), title, 'user', 0, at, now) };
  }

  async setPlanItem(id: number, status: 'todo' | 'done' | 'skipped') {
    recordEngagement(this.store, Date.now());
    setPlanStatus(this.store, id, status);
    return { ok: true };
  }

  /* ------------------------------ mood, models, data ------------------------------ */

  async mood(mood: number, energy: number, note: string) {
    const now = Date.now();
    recordEngagement(this.store, now);
    return { id: logMood(this.store, mood, energy, note, now, this.tz), prediction: predictMood(this.store, now, this.tz) };
  }

  async models() {
    const now = Date.now();
    return { ...modelStats(this.store, this.tz, now), mood: predictMood(this.store, now, this.tz), report: weeklyModelReport(this.store, now) };
  }

  async modelReset(name: string) {
    return resetModel(this.store, name);
  }

  async modelRetrain() {
    return retrainImportance(this.store);
  }

  async exportData() {
    return exportAll(this.store);
  }

  /** Irreversible: wipes all of FRIDAY's memory in this Durable Object. */
  async forgetEverything() {
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    this.store.migrate();
    return { ok: true, forgotten: true };
  }

  async autonomy() {
    return { autonomy: getAutonomy(this.store) };
  }

  async updateAutonomy(cls: string, level: string) {
    const err = setAutonomy(this.store, cls, level);
    return err ? { ok: false, error: err } : { ok: true, autonomy: getAutonomy(this.store) };
  }

  async interviewStatus() {
    return publicView(interviewState(this.store));
  }

  async playbook() {
    return { playbook: getPlaybook(this.store) };
  }

  async savePlaybook(text: string) {
    setPlaybook(this.store, text);
    logActivity(this.store, 'trained', 'You edited my playbook.');
    return { playbook: getPlaybook(this.store) };
  }

  async rules() {
    return { rules: listRules(this.store, false) };
  }

  async removeRule(id: number) {
    disableRule(this.store, id);
    this.store.run("UPDATE wakeups SET status = 'cancelled' WHERE kind = 'rule' AND reason = ? AND status = 'pending'", String(id));
    return { ok: true };
  }

  async answer(id: number, text: string) {
    return answerQuestion(this.store, id, text);
  }

  async dismissObservation(id: number) {
    this.store.run("UPDATE observations SET status = 'dismissed' WHERE id = ?", id);
    labelObservation(this.store, id, false, 0.7, 'dismiss');
    return { ok: true };
  }

  async finishLoop(id: number, dropped = false) {
    closeLoop(this.store, id, dropped ? 'dropped' : 'done');
    return { ok: true };
  }

  async state() {
    const now = Date.now();
    return {
      learning: learningStats(this.store, now),
      models: modelStats(this.store, this.tz, now),
      now: fmtLocal(now, this.tz),
      profile: getProfile(this.store),
      routine: computeRoutine(this.store, this.tz, now),
      facts: this.store.all('SELECT id, text, kind, importance FROM facts WHERE active = 1 ORDER BY importance DESC, id DESC LIMIT 100'),
      goals: this.store.all("SELECT * FROM goals WHERE status = 'active'"),
      upcoming: this.store
        .all<{ id: number; at: number; kind: string; agent: string; reason: string }>(
          "SELECT id, at, kind, agent, reason FROM wakeups WHERE status = 'pending' ORDER BY at LIMIT 20",
        )
        .map((w) => ({ ...w, at: fmtLocal(w.at, this.tz) })),
      health: healthSummary(this.store, now, 7),
      lastReflection: this.store.getKV<number>('last_reflection', 0) || null,
    };
  }

  async reflectNow() {
    return reflect(this.toolCtx());
  }

  /* ------------------------------ alarm: FRIDAY wakes herself up ------------------------------ */

  async alarm() {
    const now = Date.now();
    const due = this.store.all<{ id: number; at: number; kind: string; agent: string; reason: string; created_at: number }>(
      "SELECT id, at, kind, agent, reason, created_at FROM wakeups WHERE status = 'pending' AND at <= ? ORDER BY at LIMIT 10",
      now + 5_000,
    );

    for (const w of due) {
      try {
        if (w.kind === 'reflect') {
          await reflect(this.toolCtx(now));
          this.store.run("UPDATE wakeups SET status = 'done' WHERE id = ?", w.id);
          continue;
        }

        if (w.kind === 'task') {
          this.store.run("UPDATE wakeups SET status = 'done' WHERE id = ?", w.id);
          const ctx = this.toolCtx(now);
          await runTaskStep(this.store, this.env, ctx, this.taskHooks(now), Number(w.reason), async (agent, text) => {
            const r = await runAgent({ agent: (agent in SPECIALISTS ? agent : 'companion') as AgentName, userText: text, ctx, historyTurns: 4 });
            return r.reply;
          });
          continue;
        }

        if (w.kind === 'rule') {
          // Time-triggered taught rule: run it, then put the next occurrence on the calendar.
          this.store.run("UPDATE wakeups SET status = 'done' WHERE id = ?", w.id);
          const rule = listRules(this.store).find((r) => String(r.id) === w.reason);
          if (rule && rule.trigger.type === 'time') {
            await runRuleAction(this.store, rule, '', this.effects(now), now);
            this.schedule(nextRuleTime(rule.trigger, this.tz, now + 60_000), 'rule', w.agent, w.reason);
          }
          continue;
        }

        // Don't wake the user for non-urgent things — push to after their usual wake-up.
        const routine = computeRoutine(this.store, this.tz, now);
        if (isLikelyAsleep(routine, now, this.tz)) {
          const later = nextLocalTime(wakeTime(routine, now, this.tz), this.tz, now) + 20 * 60_000;
          this.store.run('UPDATE wakeups SET at = ? WHERE id = ?', later, w.id);
          continue;
        }

        // Proactive (self-initiated) messages wait for a moment when the user usually responds.
        if (w.reason.startsWith('[proactive]')) {
          const later = betterTime(this.store, now, this.tz);
          if (later) {
            this.store.run('UPDATE wakeups SET at = ?, reason = ? WHERE id = ?', later, w.reason.replace('[proactive]', '[timed]'), w.id);
            continue;
          }
        }

        const agent = (w.agent in SPECIALISTS ? w.agent : 'companion') as AgentName;
        const run = await runAgent({
          agent,
          userText: `(Internal: scheduled check-in is due. Reason: ${w.reason})`,
          ctx: this.toolCtx(now),
          historyTurns: 10,
          extraSystem:
            'SELF-INITIATED CHECK-IN. The user did not just message you; you scheduled this earlier. ' +
            'Decide if reaching out now is genuinely useful given everything you know. ' +
            'If not (already handled, no longer relevant), reply exactly [SKIP]. ' +
            'Otherwise reply with ONLY the short, natural message to send them (as a friend would text), no preamble.',
        });
        const msg = run.reply.trim();
        if (msg && !msg.includes('[SKIP]')) {
          await this.enqueue('FRIDAY', msg, 'normal', agent);
          this.store.run('INSERT INTO chat (role, content, agent, ts) VALUES (?, ?, ?, ?)', 'assistant', msg, agent, Date.now());
          logActivity(this.store, 'checkin', `Reached out: ${w.reason.slice(0, 160)}`, now);
          this.store.run("UPDATE wakeups SET status = 'done' WHERE id = ?", w.id);
        } else {
          this.store.run("UPDATE wakeups SET status = 'skipped' WHERE id = ?", w.id);
        }
      } catch (e) {
        console.error('[alarm] wakeup failed', w.id, (e as Error).message);
        // Likely a rate limit / outage: retry in 15 min, give up after 6h.
        if (now - w.at < 6 * 3_600_000) this.store.run('UPDATE wakeups SET at = ? WHERE id = ?', now + 15 * 60_000, w.id);
        else this.store.run("UPDATE wakeups SET status = 'failed' WHERE id = ?", w.id);
      }
    }

    expireReachouts(this.store, Date.now());
    this.ensureReflection(Date.now());
    await this.armAlarm();
  }
}
