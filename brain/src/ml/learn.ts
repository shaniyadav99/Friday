// FRIDAY's own learning loop — no LLM involved.
//
// Importance model: every notification/call becomes a stored example. Labels arrive later from
//   explicit signals   👍/👎 on what she noticed (1.0), dismiss (0.7), rule notify/ignore (0.8)
//   behaviour          you called the person back / opened the app soon after (0.3–0.4),
//                      you ignored it for 6 h (0.15)
//   distillation       the LLM's triage decision while the model is still young (0.3)
// Intent router: learns from keyword routes and the LLM router until it can route alone.

import type { AgentName, PhoneEvent } from '../types';
import type { Store } from '../store';
import { appOf, eventFeatures, hashFeatures, personOf, textFeatures, type Features } from './features';
import { LogReg, Softmax } from './linear';
import { personEngaged, personSignal, personThumb, topPeople } from './people';
import { bestHours } from './timing';

export const IMPORTANCE_DIMS = 4096;
export const ROUTER_DIMS = 2048;
export const AGENTS: readonly AgentName[] = ['companion', 'coach', 'teacher', 'researcher', 'health'];

/* ------------------------------ importance ------------------------------ */

export interface Scored {
  exampleId: number;
  p: number;
  person: string;
}

export function loadImportance(store: Store) {
  return LogReg.load(store, 'importance', IMPORTANCE_DIMS);
}

/** Score events and store them as (unlabelled) training examples. */
export function scoreEvents(store: Store, model: LogReg, events: PhoneEvent[], tz: string, now: number): Scored[] {
  const perPerson = new Map<string, number>();
  for (const e of events) {
    const who = personOf(e);
    if (who) perPerson.set(who, (perPerson.get(who) ?? 0) + 1);
  }
  return events.map((e) => {
    const person = personOf(e);
    const f = eventFeatures(e, tz, personSignal(store, person), perPerson.get(person) ?? 1);
    const p = model.predict(hashFeatures(f, IMPORTANCE_DIMS));
    const exampleId = store.insert(
      'INSERT INTO ml_examples (model, ts, created_at, features, person, app) VALUES (?, ?, ?, ?, ?, ?)',
      'importance',
      e.ts,
      now,
      JSON.stringify(f),
      person,
      appOf(e),
    );
    return { exampleId, p, person };
  });
}

export function linkObservation(store: Store, exampleId: number, obsId: number) {
  store.run('UPDATE ml_examples SET obs_id = ? WHERE id = ?', obsId, exampleId);
}

/** Apply a label to one example (stronger labels override weaker ones). Returns true if the model learned. */
function applyLabel(store: Store, model: LogReg, id: number, y: number, weight: number, source: string) {
  const ex = store.first<{ features: string; weight: number; label: number | null }>(
    'SELECT features, weight, label FROM ml_examples WHERE id = ?',
    id,
  );
  if (!ex || (ex.label != null && Number(ex.weight) >= weight)) return false;
  let f: Features;
  try {
    f = JSON.parse(ex.features) as Features;
  } catch {
    return false;
  }
  // If a weaker label was already learned, nudge with the difference only.
  const w = ex.label != null ? weight - Number(ex.weight) : weight;
  const before = model.update(hashFeatures(f, IMPORTANCE_DIMS), y, w);
  if (ex.label == null) store.run('UPDATE ml_examples SET pred = ? WHERE id = ?', before, id);
  store.run('UPDATE ml_examples SET label = ?, weight = ?, label_source = ? WHERE id = ?', y, weight, source, id);
  return true;
}

export function labelExamples(store: Store, labels: { id: number; y: number; weight: number; source: string }[]) {
  if (!labels.length) return 0;
  const model = loadImportance(store);
  let n = 0;
  for (const l of labels) if (applyLabel(store, model, l.id, l.y, l.weight, l.source)) n++;
  if (n) model.save(store);
  return n;
}

/** 👍/👎/dismiss on an observation trains the importance model and the people model. */
export function labelObservation(store: Store, obsId: number, important: boolean, weight: number, source: string, now = Date.now()) {
  const rows = store.all<{ id: number; person: string }>('SELECT id, person FROM ml_examples WHERE obs_id = ?', obsId);
  for (const r of rows) if (r.person && weight >= 0.7) personThumb(store, r.person, now, important);
  return labelExamples(
    store,
    rows.map((r) => ({ id: r.id, y: important ? 1 : 0, weight, source })),
  );
}

/** Behavioural labels from new phone events + expiry of ignored examples. */
export function implicitLabels(store: Store, events: PhoneEvent[], now: number) {
  const labels: { id: number; y: number; weight: number; source: string }[] = [];
  for (const e of events) {
    const dir = String(e.data?.direction ?? '');
    const who = personOf(e);
    if (((e.type === 'call' && (dir === 'outgoing' || dir === 'answered')) || e.type === 'reply_sent') && who) {
      // You called / picked up → recent things from this person mattered.
      for (const r of store.all<{ id: number }>(
        "SELECT id FROM ml_examples WHERE model = 'importance' AND person = ? AND ts BETWEEN ? AND ? AND (label IS NULL OR weight < 0.4)",
        who,
        e.ts - 30 * 60_000,
        e.ts,
      ))
        labels.push({ id: r.id, y: 1, weight: 0.4, source: 'called_back' });
      personEngaged(store, who, now, 0.5);
    }
    const app = appOf(e);
    if (e.type === 'app_open' && app) {
      for (const r of store.all<{ id: number }>(
        "SELECT id FROM ml_examples WHERE model = 'importance' AND app != '' AND instr(?, app) > 0 AND ts BETWEEN ? AND ? AND label IS NULL",
        app,
        e.ts - 15 * 60_000,
        e.ts,
      ))
        labels.push({ id: r.id, y: 1, weight: 0.3, source: 'opened_app' });
    }
  }
  // Nobody touched it for 6 h → probably not important (weak).
  for (const r of store.all<{ id: number }>(
    "SELECT id FROM ml_examples WHERE model = 'importance' AND label IS NULL AND ts < ? LIMIT 200",
    now - 6 * 3_600_000,
  ))
    labels.push({ id: r.id, y: 0, weight: 0.15, source: 'ignored' });
  return labelExamples(store, labels);
}

/* ------------------------------ intent router ------------------------------ */

function routerX(text: string) {
  return hashFeatures(textFeatures('', text, { bias: 1 }), ROUTER_DIMS);
}

export function routerPredict(store: Store, text: string) {
  const m = Softmax.load(store, 'router', AGENTS, ROUTER_DIMS);
  const { label, p } = m.predict(routerX(text));
  return { label: label as AgentName, p, confident: m.confident() && p >= 0.75 };
}

export function routerLearn(store: Store, text: string, label: AgentName, weight: number) {
  const m = Softmax.load(store, 'router', AGENTS, ROUTER_DIMS);
  m.update(routerX(text), label, weight);
  m.save(store);
}

/* ------------------------------ stats ------------------------------ */

export function modelStats(store: Store, tz: string, now: number) {
  const imp = loadImportance(store);
  const router = Softmax.load(store, 'router', AGENTS, ROUTER_DIMS);
  const n = (q: string) => Number(store.first<{ n: number }>(q)?.n ?? 0);
  const pct = (x: number) => Math.round(x * 100);
  return {
    importance: {
      examples: n("SELECT COUNT(*) AS n FROM ml_examples WHERE model = 'importance'"),
      labelled: n("SELECT COUNT(*) AS n FROM ml_examples WHERE model = 'importance' AND label IS NOT NULL"),
      learnedFrom: imp.metrics.n,
      accuracy: pct(imp.metrics.acc),
      mode: imp.confident() ? 'active' : 'learning',
    },
    router: { learnedFrom: router.metrics.n, accuracy: pct(router.metrics.acc), mode: router.confident() ? 'active' : 'learning' },
    timing: bestHours(store, tz, now),
    report: store.getKV<unknown>('model_report', null),
    people: topPeople(store, 8),
  };
}
