// People model — who matters to the user, learned from behaviour (not from what an LLM guesses).
// Counts per person with exponential decay; engagement = how often the user acts when this person reaches out.

import type { PhoneEvent } from '../types';
import type { Store } from '../store';
import { personOf, type PersonSignal } from './features';

const HALF_LIFE_DAYS = 30;

interface Row {
  person: string;
  inbound: number;
  engaged: number;
  missed: number;
  outbound: number;
  thumbs: number;
  last_ts: number;
}

function decayFactor(lastTs: number, now: number) {
  if (!lastTs) return 1;
  return Math.pow(0.5, (now - lastTs) / (HALF_LIFE_DAYS * 86_400_000));
}

function bump(store: Store, person: string, now: number, delta: Partial<Omit<Row, 'person' | 'last_ts'>>) {
  if (!person) return;
  const r = store.first<Row>('SELECT * FROM person_stats WHERE person = ?', person);
  const f = r ? decayFactor(r.last_ts, now) : 1;
  const next = {
    inbound: (r?.inbound ?? 0) * f + (delta.inbound ?? 0),
    engaged: (r?.engaged ?? 0) * f + (delta.engaged ?? 0),
    missed: (r?.missed ?? 0) * f + (delta.missed ?? 0),
    outbound: (r?.outbound ?? 0) * f + (delta.outbound ?? 0),
    thumbs: (r?.thumbs ?? 0) * f + (delta.thumbs ?? 0),
  };
  store.run(
    `INSERT INTO person_stats (person, inbound, engaged, missed, outbound, thumbs, last_ts) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(person) DO UPDATE SET inbound = excluded.inbound, engaged = excluded.engaged, missed = excluded.missed,
       outbound = excluded.outbound, thumbs = excluded.thumbs, last_ts = excluded.last_ts`,
    person,
    next.inbound,
    next.engaged,
    next.missed,
    next.outbound,
    next.thumbs,
    now,
  );
}

/** Update counts from a raw phone event. */
export function observePerson(store: Store, e: PhoneEvent, now: number) {
  const who = personOf(e);
  if (!who) return;
  const dir = String(e.data?.direction ?? '');
  if (e.type === 'notification') bump(store, who, now, { inbound: 1 });
  else if (e.type === 'call') {
    if (dir === 'outgoing') bump(store, who, now, { outbound: 1, engaged: 1 });
    else if (dir === 'missed') bump(store, who, now, { inbound: 1, missed: 1 });
    else if (dir === 'answered') bump(store, who, now, { inbound: 1, engaged: 1 });
    else bump(store, who, now, { inbound: 1 });
  }
}

export function personEngaged(store: Store, person: string, now: number, weight = 1) {
  bump(store, person, now, { engaged: weight });
}

export function personThumb(store: Store, person: string, now: number, up: boolean) {
  bump(store, person, now, { thumbs: up ? 1 : -1 });
}

export function personSignal(store: Store, person: string): PersonSignal {
  if (!person) return { tier: 'unknown', engagement: 0 };
  const r = store.first<Row>('SELECT * FROM person_stats WHERE person = ?', person);
  if (!r) return { tier: 'unknown', engagement: 0 };
  const contact = r.inbound + r.outbound;
  const engagement = Math.max(0, Math.min(1, (r.engaged + Math.max(0, r.thumbs)) / Math.max(1, r.inbound + 1)));
  const tier = contact < 2 ? 'rare' : engagement > 0.5 || r.outbound >= 3 ? 'close' : contact >= 6 ? 'regular' : 'rare';
  return { tier, engagement };
}

/** Top people by learned importance (for /mind and prompts). */
export function topPeople(store: Store, k = 8) {
  return store
    .all<Row>('SELECT * FROM person_stats ORDER BY (engaged + outbound + thumbs) DESC LIMIT ?', k)
    .map((r) => ({ person: r.person, ...personSignal(store, r.person), contacts: Math.round(r.inbound + r.outbound) }));
}
