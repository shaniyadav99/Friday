// SQLite inside the Durable Object. Single user, single mind.

export type Row = Record<string, SqlStorageValue>;

export class Store {
  constructor(private sql: SqlStorage) {}

  all<T = Row>(query: string, ...binds: unknown[]): T[] {
    return this.sql.exec(query, ...(binds as SqlStorageValue[])).toArray() as unknown as T[];
  }

  first<T = Row>(query: string, ...binds: unknown[]): T | null {
    return this.all<T>(query, ...binds)[0] ?? null;
  }

  run(query: string, ...binds: unknown[]) {
    this.sql.exec(query, ...(binds as SqlStorageValue[]));
  }

  insert(query: string, ...binds: unknown[]): number {
    const row = this.first<{ id: number }>(`${query} RETURNING id`, ...binds);
    return Number(row?.id ?? 0);
  }

  getKV<T>(key: string, fallback: T): T {
    const row = this.first<{ value: string }>('SELECT value FROM kv WHERE key = ?', key);
    if (!row) return fallback;
    try {
      return JSON.parse(row.value) as T;
    } catch {
      return fallback;
    }
  }

  setKV(key: string, value: unknown) {
    this.run(
      'INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      key,
      JSON.stringify(value),
    );
  }

  migrate() {
    const version = this.tableExists('kv') ? this.getKV<number>('schema_version', 0) : 0;
    if (version < 1) this.migrateV1();
    if (version < 2) this.migrateV2();
    if (version < 3) this.migrateV3();
    if (version < 4) this.migrateV4();
  }

  private migrateV1() {
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);

      -- conversation (final user/assistant text only)
      CREATE TABLE IF NOT EXISTS chat (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        agent TEXT NOT NULL DEFAULT '',
        ts INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_chat_ts ON chat (ts);

      -- long-term facts about the user
      CREATE TABLE IF NOT EXISTS facts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        text TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'fact',      -- fact | preference | person | goal | health | routine
        importance INTEGER NOT NULL DEFAULT 3,  -- 1..5
        created_at INTEGER NOT NULL,
        last_used_at INTEGER NOT NULL DEFAULT 0,
        active INTEGER NOT NULL DEFAULT 1
      );

      -- daily summaries written by the nightly reflection
      CREATE TABLE IF NOT EXISTS episodes (
        day TEXT PRIMARY KEY,
        summary TEXT NOT NULL,
        ts INTEGER NOT NULL
      );

      -- raw phone events (pruned after 90 days)
      CREATE TABLE IF NOT EXISTS events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        type TEXT NOT NULL,
        ts INTEGER NOT NULL,
        data TEXT NOT NULL DEFAULT '{}'
      );
      CREATE INDEX IF NOT EXISTS idx_events_ts ON events (ts);

      -- routine learning, updated incrementally on every event (cheap to read)
      CREATE TABLE IF NOT EXISTS activity_days (
        day TEXT PRIMARY KEY,           -- logical day (starts 04:00 local)
        first_ts INTEGER NOT NULL,
        last_ts INTEGER NOT NULL,
        n INTEGER NOT NULL DEFAULT 0,
        dow INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS activity_hours (
        kind TEXT NOT NULL,             -- phone | chat
        dow INTEGER NOT NULL,
        hour INTEGER NOT NULL,
        n INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (kind, dow, hour)
      );

      -- wearable samples
      CREATE TABLE IF NOT EXISTS health (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        metric TEXT NOT NULL,
        ts INTEGER NOT NULL,
        value REAL NOT NULL,
        unit TEXT NOT NULL DEFAULT '',
        source TEXT NOT NULL DEFAULT ''
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_health_unique ON health (metric, ts, source);

      -- things FRIDAY decided to do later (self-scheduled; drives the DO alarm)
      CREATE TABLE IF NOT EXISTS wakeups (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at INTEGER NOT NULL,
        kind TEXT NOT NULL DEFAULT 'checkin',  -- checkin | reflect
        agent TEXT NOT NULL DEFAULT 'companion',
        reason TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'pending', -- pending | done | skipped | cancelled
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_wakeups_due ON wakeups (status, at);

      -- messages FRIDAY wants to tell the user (phone drains this / ntfy push)
      CREATE TABLE IF NOT EXISTS outbox (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts INTEGER NOT NULL,
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        priority TEXT NOT NULL DEFAULT 'normal',
        agent TEXT NOT NULL DEFAULT '',
        delivered INTEGER NOT NULL DEFAULT 0
      );

      -- coach
      CREATE TABLE IF NOT EXISTS goals (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        why TEXT NOT NULL DEFAULT '',
        target_date TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'active',  -- active | done | dropped
        progress INTEGER NOT NULL DEFAULT 0,    -- 0..100
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS goal_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        goal_id INTEGER NOT NULL,
        ts INTEGER NOT NULL,
        note TEXT NOT NULL
      );

      -- teacher (spaced repetition)
      CREATE TABLE IF NOT EXISTS topics (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        subject TEXT NOT NULL DEFAULT '',
        level INTEGER NOT NULL DEFAULT 1,       -- 1 beginner .. 5 expert
        notes TEXT NOT NULL DEFAULT '',
        interval_days REAL NOT NULL DEFAULT 1,
        ease REAL NOT NULL DEFAULT 2.5,
        next_review INTEGER NOT NULL,
        reviews INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );

      -- researcher
      CREATE TABLE IF NOT EXISTS notes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts INTEGER NOT NULL,
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        sources TEXT NOT NULL DEFAULT ''
      );
    `);
    this.setKV('schema_version', 1);
  }

  /** Phase F — trainable colleague: open loops, observations, rules, feedback, questions, activity log. */
  private migrateV2() {
    this.sql.exec(`
      -- things in flight: promises, people waiting for a reply, follow-ups
      CREATE TABLE IF NOT EXISTS open_loops (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts INTEGER NOT NULL,
        kind TEXT NOT NULL DEFAULT 'todo',      -- todo | waiting_reply | follow_up | promise
        summary TEXT NOT NULL,
        person TEXT NOT NULL DEFAULT '',
        due_at INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'open',    -- open | done | dropped
        source TEXT NOT NULL DEFAULT 'chat'     -- chat | attention | reflection
      );
      CREATE INDEX IF NOT EXISTS idx_loops_status ON open_loops (status, ts);

      -- what FRIDAY noticed (Mind feed)
      CREATE TABLE IF NOT EXISTS observations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts INTEGER NOT NULL,
        source TEXT NOT NULL DEFAULT '',        -- attention | health | rule | reflection
        summary TEXT NOT NULL,
        importance INTEGER NOT NULL DEFAULT 2,  -- 0..5
        status TEXT NOT NULL DEFAULT 'new'      -- new | seen | dismissed
      );
      CREATE INDEX IF NOT EXISTS idx_obs_ts ON observations (ts);

      -- taught rules: "whenever X, do Y"
      CREATE TABLE IF NOT EXISTS rules (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        text TEXT NOT NULL,
        trigger_json TEXT NOT NULL,             -- JSON RuleTrigger
        action_json TEXT NOT NULL,              -- JSON RuleAction
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        fired_count INTEGER NOT NULL DEFAULT 0,
        last_fired_at INTEGER NOT NULL DEFAULT 0
      );

      -- thumbs up/down + corrections on anything FRIDAY produced
      CREATE TABLE IF NOT EXISTS feedback (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts INTEGER NOT NULL,
        target_type TEXT NOT NULL,              -- chat | observation | outbox | rule | note
        target_id INTEGER NOT NULL DEFAULT 0,
        rating INTEGER NOT NULL DEFAULT 0,      -- 1 up, -1 down, 0 none
        correction TEXT NOT NULL DEFAULT '',
        applied TEXT NOT NULL DEFAULT ''        -- what FRIDAY changed because of it
      );

      -- questions FRIDAY wants to ask to learn (instead of guessing)
      CREATE TABLE IF NOT EXISTS questions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts INTEGER NOT NULL,
        question TEXT NOT NULL,
        why TEXT NOT NULL DEFAULT '',
        topic TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'open',    -- open | answered | dropped
        answer TEXT NOT NULL DEFAULT '',
        answered_at INTEGER NOT NULL DEFAULT 0
      );

      -- everything FRIDAY did on her own (shown as "I did X because Y")
      CREATE TABLE IF NOT EXISTS activity_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts INTEGER NOT NULL,
        kind TEXT NOT NULL,
        summary TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_activity_ts ON activity_log (ts);
    `);
    this.setKV('schema_version', 2);
  }

  /** Phase G — FRIDAY's own ML models: training examples, people stats, reach-out outcomes. */
  private migrateV3() {
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS ml_examples (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        model TEXT NOT NULL,                   -- importance
        ts INTEGER NOT NULL,                   -- when the event happened
        created_at INTEGER NOT NULL,
        features TEXT NOT NULL,                -- JSON named features
        person TEXT NOT NULL DEFAULT '',
        app TEXT NOT NULL DEFAULT '',
        obs_id INTEGER NOT NULL DEFAULT 0,     -- observation created from it, if any
        label REAL,                            -- NULL until a signal arrives
        weight REAL NOT NULL DEFAULT 0,        -- trust in the label
        label_source TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS idx_ml_pending ON ml_examples (model, label, ts);
      CREATE INDEX IF NOT EXISTS idx_ml_person ON ml_examples (person, ts);
      CREATE INDEX IF NOT EXISTS idx_ml_obs ON ml_examples (obs_id);

      CREATE TABLE IF NOT EXISTS person_stats (
        person TEXT PRIMARY KEY,
        inbound REAL NOT NULL DEFAULT 0,
        engaged REAL NOT NULL DEFAULT 0,
        missed REAL NOT NULL DEFAULT 0,
        outbound REAL NOT NULL DEFAULT 0,
        thumbs REAL NOT NULL DEFAULT 0,
        last_ts INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS reachouts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        outbox_id INTEGER NOT NULL,
        ts INTEGER NOT NULL,
        slot INTEGER NOT NULL,
        outcome INTEGER                         -- 1 engaged, 0 ignored, NULL pending
      );
      CREATE INDEX IF NOT EXISTS idx_reachouts_pending ON reachouts (outcome, ts);
    `);
    this.setKV('schema_version', 3);
  }

  /** Step 3/4 — autonomous work: tasks, daily plan, mood log, LLM usage. */
  private migrateV4() {
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS tasks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        kind TEXT NOT NULL,                     -- research | quiz_prep | plan_day | draft_replies | weekly_report | custom
        title TEXT NOT NULL,
        agent TEXT NOT NULL DEFAULT 'companion',
        status TEXT NOT NULL DEFAULT 'queued',  -- queued | running | needs_user | done | failed | cancelled
        origin TEXT NOT NULL DEFAULT 'user',    -- user | rule | attention | reflection | routine
        reason TEXT NOT NULL DEFAULT '',
        input TEXT NOT NULL DEFAULT '{}',
        state TEXT NOT NULL DEFAULT '{}',       -- step bookkeeping
        step INTEGER NOT NULL DEFAULT 0,
        result TEXT NOT NULL DEFAULT '',
        note_id INTEGER NOT NULL DEFAULT 0,
        error TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks (status, updated_at);

      CREATE TABLE IF NOT EXISTS plan_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        day TEXT NOT NULL,                      -- logical day YYYY-MM-DD
        title TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT '',        -- goal | review | loop | reminder | carryover | user | friday
        ref_id INTEGER NOT NULL DEFAULT 0,
        at TEXT NOT NULL DEFAULT '',            -- optional HH:MM
        status TEXT NOT NULL DEFAULT 'todo',    -- todo | done | skipped | moved
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_plan_day ON plan_items (day, status);

      CREATE TABLE IF NOT EXISTS mood_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts INTEGER NOT NULL,
        day TEXT NOT NULL,
        mood INTEGER NOT NULL,                  -- 1..5
        energy INTEGER NOT NULL DEFAULT 0,      -- 0 unknown, 1..5
        note TEXT NOT NULL DEFAULT '',
        source TEXT NOT NULL DEFAULT 'user'     -- user | inferred
      );
      CREATE INDEX IF NOT EXISTS idx_mood_day ON mood_log (day);

      ALTER TABLE ml_examples ADD COLUMN pred REAL;

      -- taught procedures ("my morning routine is …")
      CREATE TABLE IF NOT EXISTS skills (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL UNIQUE COLLATE NOCASE,
        steps TEXT NOT NULL,                    -- JSON string[]
        created_at INTEGER NOT NULL,
        runs INTEGER NOT NULL DEFAULT 0,
        last_run_at INTEGER NOT NULL DEFAULT 0
      );   -- prediction before the first label (honest eval)

      CREATE TABLE IF NOT EXISTS llm_usage (
        day TEXT NOT NULL,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        calls INTEGER NOT NULL DEFAULT 0,
        failures INTEGER NOT NULL DEFAULT 0,
        tokens INTEGER NOT NULL DEFAULT 0,
        ms INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (day, provider, model)
      );
    `);
    this.setKV('schema_version', 4);
  }

  private tableExists(name: string) {
    return !!this.first("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?", name);
  }
}
