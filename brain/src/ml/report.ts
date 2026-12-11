// Model care (G10 / G11): honest evaluation, reset, retrain from stored labels, and full data export.

import type { Store } from '../store';
import { hashFeatures, type Features } from './features';
import { LogReg } from './linear';
import { IMPORTANCE_DIMS } from './learn';

/** Precision / recall of the importance model on explicit labels (👍/👎/dismiss/rules), using the
 *  prediction made BEFORE each label was learned — i.e. an honest out-of-sample score. */
export function evaluateImportance(store: Store, sinceMs: number) {
  const rows = store.all<{ pred: number; label: number }>(
    "SELECT pred, label FROM ml_examples WHERE model = 'importance' AND pred IS NOT NULL AND label IS NOT NULL AND weight >= 0.7 AND created_at >= ?",
    sinceMs,
  );
  let tp = 0, fp = 0, tn = 0, fn = 0;
  for (const r of rows) {
    const p = Number(r.pred) >= 0.5;
    const y = Number(r.label) >= 0.5;
    if (p && y) tp++;
    else if (p && !y) fp++;
    else if (!p && !y) tn++;
    else fn++;
  }
  const n = rows.length;
  const pct = (x: number) => Math.round(x * 100);
  return {
    n,
    accuracy: n ? pct((tp + tn) / n) : null,
    precision: tp + fp ? pct(tp / (tp + fp)) : null, // when she says "important", how often she is right
    recall: tp + fn ? pct(tp / (tp + fn)) : null, // of the truly important things, how many she caught
  };
}

export function weeklyModelReport(store: Store, now: number) {
  const week = evaluateImportance(store, now - 7 * 86_400_000);
  const all = evaluateImportance(store, 0);
  const report = { at: now, week, allTime: all };
  store.setKV('model_report', report);
  return report;
}

export function describeReport(r: ReturnType<typeof weeklyModelReport>) {
  if (!r.week.n) return 'Importance model: no explicit feedback this week, so no honest score yet.';
  return `Importance model this week: ${r.week.accuracy}% right on ${r.week.n} things you judged (precision ${r.week.precision ?? '–'}%, recall ${r.week.recall ?? '–'}%).`;
}

export const MODEL_NAMES = ['importance', 'router', 'timing', 'mood', 'energy'] as const;

export function resetModel(store: Store, name: string) {
  if (!(MODEL_NAMES as readonly string[]).includes(name)) return { ok: false, error: `Unknown model. Known: ${MODEL_NAMES.join(', ')}` };
  store.run('DELETE FROM kv WHERE key = ?', `model:${name}`);
  return { ok: true };
}

/** Rebuild the importance model from every stored label (oldest first). */
export function retrainImportance(store: Store, limit = 3000) {
  store.run("DELETE FROM kv WHERE key = 'model:importance'");
  const model = LogReg.load(store, 'importance', IMPORTANCE_DIMS);
  const rows = store.all<{ features: string; label: number; weight: number }>(
    "SELECT features, label, weight FROM ml_examples WHERE model = 'importance' AND label IS NOT NULL ORDER BY created_at LIMIT ?",
    limit,
  );
  for (const r of rows) {
    try {
      model.update(hashFeatures(JSON.parse(r.features) as Features, IMPORTANCE_DIMS), Number(r.label), Number(r.weight));
    } catch {}
  }
  model.save(store);
  return { ok: true, examples: rows.length, accuracy: Math.round(model.metrics.acc * 100) };
}

const EXPORT_TABLES = [
  'kv', 'chat', 'facts', 'episodes', 'events', 'health', 'wakeups', 'outbox', 'goals', 'goal_logs', 'topics', 'notes',
  'open_loops', 'observations', 'rules', 'feedback', 'questions', 'activity_log', 'ml_examples', 'person_stats', 'reachouts',
  'tasks', 'plan_items', 'mood_log', 'llm_usage', 'skills',
];

/** Everything FRIDAY knows, as JSON (the user's own data; includes model weights in kv). */
export function exportAll(store: Store) {
  const out: Record<string, unknown[]> = {};
  for (const t of EXPORT_TABLES) {
    try {
      out[t] = store.all(`SELECT * FROM ${t}`);
    } catch {
      out[t] = [];
    }
  }
  return { exportedAt: new Date().toISOString(), schema: store.getKV<number>('schema_version', 0), tables: out };
}
