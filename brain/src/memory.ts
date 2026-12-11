// Long-term memory: facts about the user, a self-rewritten profile summary, and daily episodes.
// Retrieval is keyword + importance + recency (cheap, no embeddings needed to start).
// Upgrade path: Workers AI embeddings + Vectorize when the fact list grows past a few hundred.

import type { Store } from './store';
import { DAY } from './time';

export interface Fact {
  id: number;
  text: string;
  kind: string;
  importance: number;
  created_at: number;
  last_used_at: number;
}

const STOP = new Set(
  'a an the is are was were be to of in on at for and or but i me my you your it this that with what how why when who do does did can could should would will hai ka ki ke ko se me mai main kya kaise kab'.split(' '),
);

function tokens(s: string) {
  return s
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((t) => t.length > 1 && !STOP.has(t));
}

export function addFact(store: Store, text: string, kind = 'fact', importance = 3, now = Date.now()) {
  const clean = text.trim();
  if (!clean) return 0;
  const dup = store.first<{ id: number }>('SELECT id FROM facts WHERE active = 1 AND lower(text) = lower(?)', clean);
  if (dup) return dup.id;
  return store.insert(
    'INSERT INTO facts (text, kind, importance, created_at) VALUES (?, ?, ?, ?)',
    clean,
    kind,
    Math.min(5, Math.max(1, Math.round(importance))),
    now,
  );
}

export function forgetFact(store: Store, id: number) {
  store.run('UPDATE facts SET active = 0 WHERE id = ?', id);
}

export function recall(store: Store, query: string, limit = 12, now = Date.now()): Fact[] {
  const facts = store.all<Fact>(
    'SELECT id, text, kind, importance, created_at, last_used_at FROM facts WHERE active = 1',
  );
  const q = new Set(tokens(query));
  const scored = facts.map((f) => {
    const ft = tokens(f.text);
    const overlap = ft.filter((t) => q.has(t)).length;
    const ageDays = (now - Math.max(f.created_at, f.last_used_at)) / DAY;
    const recency = Math.exp(-ageDays / 45);
    const score = overlap * 3 + f.importance * 0.8 + recency;
    return { f, score };
  });
  const top = scored.sort((a, b) => b.score - a.score).slice(0, limit).map((s) => s.f);
  for (const f of top) store.run('UPDATE facts SET last_used_at = ? WHERE id = ?', now, f.id);
  return top;
}

export function getProfile(store: Store) {
  return store.getKV<string>('profile_summary', '');
}

export function setProfile(store: Store, text: string) {
  store.setKV('profile_summary', text.trim());
}

export function recentEpisodes(store: Store, n = 3) {
  return store.all<{ day: string; summary: string }>('SELECT day, summary FROM episodes ORDER BY day DESC LIMIT ?', n);
}

export function history(store: Store, n: number) {
  return store
    .all<{ role: 'user' | 'assistant'; content: string; ts: number }>(
      'SELECT role, content, ts FROM chat ORDER BY id DESC LIMIT ?',
      n,
    )
    .reverse();
}

export function addChat(store: Store, role: 'user' | 'assistant', content: string, agent = '', now = Date.now()): number {
  return store.insert('INSERT INTO chat (role, content, agent, ts) VALUES (?, ?, ?, ?)', role, content, agent, now);
}
