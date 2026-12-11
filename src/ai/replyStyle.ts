// Reply-style model (G8) — learns how Shani actually writes, from replies they really sent. No LLM.
//   profile:   length, emoji habit, script (Devanagari vs Latin), casing, punctuation, usual openers/closers
//   retrieval: past (incoming → reply) pairs most similar to the new message, same person boosted
//   fallback:  if a past reply answered an almost identical message, reuse it when no AI is available

import type { SQLiteDatabase } from 'expo-sqlite';

type Pair = { conversation: string; incoming_text: string; reply_text: string; created_at: number };

export type StyleProfile = {
  samples: number;
  avgWords: number;
  emojiRate: number; // share of replies with an emoji
  devanagariRate: number; // share of replies written in Devanagari
  lowercaseStartRate: number;
  endsWithPeriodRate: number;
  openers: string[];
  closers: string[];
};

const EMOJI = /\p{Extended_Pictographic}/u;
const DEVANAGARI = /[ऀ-ॿ]/;

function words(s: string) {
  return s
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length > 1);
}

function top(counts: Map<string, number>, k: number, min = 2) {
  return [...counts.entries()]
    .filter(([, n]) => n >= min)
    .sort((a, b) => b[1] - a[1])
    .slice(0, k)
    .map(([w]) => w);
}

async function pairs(db: SQLiteDatabase, limit = 300): Promise<Pair[]> {
  return db.getAllAsync<Pair>(
    'SELECT conversation, incoming_text, reply_text, created_at FROM sent_replies ORDER BY created_at DESC LIMIT ?',
    limit,
  );
}

export async function styleProfile(db: SQLiteDatabase): Promise<StyleProfile> {
  const ps = await pairs(db, 300);
  const n = ps.length || 1;
  const openers = new Map<string, number>();
  const closers = new Map<string, number>();
  let wordsTotal = 0;
  let emoji = 0;
  let deva = 0;
  let lower = 0;
  let period = 0;
  for (const p of ps) {
    const r = p.reply_text.trim();
    const ws = words(r);
    wordsTotal += ws.length;
    if (EMOJI.test(r)) emoji++;
    if (DEVANAGARI.test(r)) deva++;
    if (/^[a-z]/.test(r)) lower++;
    if (/\.$/.test(r)) period++;
    if (ws[0]) openers.set(ws[0], (openers.get(ws[0]) ?? 0) + 1);
    if (ws.length > 1) closers.set(ws[ws.length - 1], (closers.get(ws[ws.length - 1]) ?? 0) + 1);
  }
  return {
    samples: ps.length,
    avgWords: Math.round((wordsTotal / n) * 10) / 10,
    emojiRate: Math.round((emoji / n) * 100) / 100,
    devanagariRate: Math.round((deva / n) * 100) / 100,
    lowercaseStartRate: Math.round((lower / n) * 100) / 100,
    endsWithPeriodRate: Math.round((period / n) * 100) / 100,
    openers: top(openers, 3),
    closers: top(closers, 3),
  };
}

export function describeStyle(p: StyleProfile) {
  if (p.samples < 5) return '';
  const parts = [
    `usually ~${Math.max(1, Math.round(p.avgWords))} words`,
    p.emojiRate >= 0.3 ? 'often uses emoji' : p.emojiRate <= 0.05 ? 'almost never uses emoji' : 'sometimes uses emoji',
    p.devanagariRate >= 0.5 ? 'writes in Devanagari Hindi' : p.devanagariRate > 0.1 ? 'mixes Devanagari sometimes' : 'writes in Latin script (English/Hinglish)',
    p.lowercaseStartRate >= 0.6 ? 'starts in lowercase' : '',
    p.endsWithPeriodRate <= 0.15 ? 'rarely ends with a full stop' : '',
    p.openers.length ? `common openers: ${p.openers.join(', ')}` : '',
    p.closers.length ? `common endings: ${p.closers.join(', ')}` : '',
  ].filter(Boolean);
  return `Learned from ${p.samples} real replies: ${parts.join('; ')}.`;
}

function similarity(a: string[], b: string[]) {
  if (!a.length || !b.length) return 0;
  const sa = new Set(a);
  const sb = new Set(b);
  let inter = 0;
  for (const w of sa) if (sb.has(w)) inter++;
  return inter / (sa.size + sb.size - inter);
}

/** Past replies most relevant to this incoming message (same person first). */
export async function similarReplies(db: SQLiteDatabase, conversation: string, incoming: string, k = 6) {
  const ps = await pairs(db, 400);
  const q = words(incoming);
  const now = Date.now();
  return ps
    .map((p) => {
      const sim = similarity(q, words(p.incoming_text));
      const same = p.conversation.toLowerCase() === conversation.toLowerCase() ? 0.25 : 0;
      const recency = Math.exp(-(now - p.created_at) / (60 * 86_400_000)) * 0.1;
      return { ...p, sim, score: sim + same + recency };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, k);
}

/** No-AI fallback: reuse what they said last time to a near-identical message. */
export function reuseReply(examples: { sim: number; reply_text: string }[], minSim = 0.45) {
  const best = examples[0];
  return best && best.sim >= minSim ? best.reply_text : null;
}
