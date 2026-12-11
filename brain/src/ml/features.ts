// Feature extraction for FRIDAY's own models. Sparse named features → hashed into a fixed vector
// ("hashing trick"), so models never need a vocabulary and stay a few KB.

import type { PhoneEvent } from '../types';
import { localParts } from '../time';

export type Features = Record<string, number>;
export interface Sparse {
  idx: number[];
  val: number[];
}

export function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Hash named features into `dims` buckets with a sign bit to reduce collision bias. */
export function hashFeatures(f: Features, dims: number): Sparse {
  const acc = new Map<number, number>();
  for (const [name, v] of Object.entries(f)) {
    if (!v) continue;
    const h = fnv1a(name);
    const i = h % dims;
    const sign = h & 0x80000000 ? -1 : 1;
    acc.set(i, (acc.get(i) ?? 0) + sign * v);
  }
  return { idx: [...acc.keys()], val: [...acc.values()] };
}

const STOP = new Set('the a an to of in on at for and or is are was be it this that you me my i we hai ka ki ke ko se me hi ok'.split(' '));

export function tokens(text: string, max = 40): string[] {
  const out = text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((t) => t.length > 1 && !STOP.has(t) && !/^\d{5,}$/.test(t));
  return out.slice(0, max);
}

/** Bag of words + bigrams, scaled so long texts don't dominate. */
export function textFeatures(prefix: string, text: string, f: Features = {}) {
  const ts = tokens(text);
  if (!ts.length) return f;
  const scale = 1 / Math.sqrt(ts.length);
  for (const t of ts) f[`${prefix}w=${t}`] = (f[`${prefix}w=${t}`] ?? 0) + scale;
  for (let i = 0; i + 1 < ts.length && i < 20; i++) f[`${prefix}b=${ts[i]}_${ts[i + 1]}`] = scale;
  return f;
}

export function personOf(e: PhoneEvent): string {
  const d = e.data ?? {};
  const raw = d.name ?? d.sender ?? d.conversation ?? d.title ?? d.number ?? '';
  return String(raw).trim().toLowerCase().slice(0, 60);
}

export function appOf(e: PhoneEvent): string {
  const d = e.data ?? {};
  return String(d.app ?? d.appLabel ?? '').trim().toLowerCase().slice(0, 80);
}

const URGENT = /\b(urgent|asap|emergency|hospital|call me|call back|important|immediately|accident|help)\b|जल्दी|ज़रूरी|जरूरी/i;
const MONEY = /\b(rs\.?|inr|₹|payment|paid|salary|invoice|due|bill)\b/i;
const WORK = /\b(meeting|interview|deadline|offer letter|hr|manager|standup|review|deploy|prod)\b/i;

export interface PersonSignal {
  tier: 'unknown' | 'rare' | 'regular' | 'close';
  engagement: number; // 0..1 how often the user acts on this person
}

/** Features for "does this event matter to the user right now?" */
export function eventFeatures(e: PhoneEvent, tz: string, person: PersonSignal, repeats: number): Features {
  const d = e.data ?? {};
  const p = localParts(e.ts, tz);
  const app = appOf(e);
  const who = personOf(e);
  const text = `${d.title ?? ''} ${d.text ?? ''}`;
  const f: Features = {
    bias: 1,
    [`type=${e.type}`]: 1,
    [`app=${app}`]: 1,
    [`hour=${p.hour}`]: 1,
    [`part=${p.hour < 6 ? 'night' : p.hour < 12 ? 'morning' : p.hour < 18 ? 'afternoon' : 'evening'}`]: 1,
    [`weekend=${p.dow === 0 || p.dow === 6}`]: 1,
    [`ptier=${person.tier}`]: 1,
    pengage: person.engagement,
    repeats: Math.min(repeats, 5) / 5,
  };
  if (who) f[`person=${who}`] = 1;
  if (d.direction) f[`dir=${String(d.direction)}`] = 1;
  if (d.is_group || d.isGroup) f.group = 1;
  if (/\?/.test(text)) f.question = 1;
  if (URGENT.test(text)) f.urgent = 1;
  if (MONEY.test(text)) f.money = 1;
  if (WORK.test(text)) f.work = 1;
  if (e.type === 'call' && d.direction === 'missed') f[`missed_x${Math.min(repeats, 3)}`] = 1;
  textFeatures('', text, f);
  return f;
}
