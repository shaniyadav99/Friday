// HTTP front door. The phone app (and you, via curl) talk to FRIDAY's mind through here.
// Every route except GET / needs:  Authorization: Bearer <FRIDAY_TOKEN>

import type { Env, HealthSample, PhoneEvent } from './types';

export { FridayBrain } from './brain';

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });

export function authorized(req: Request, env: Env) {
  const expected = env.FRIDAY_TOKEN ?? '';
  const got = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
  if (!expected || got.length !== expected.length) return false;
  const a = new TextEncoder().encode(got);
  const b = new TextEncoder().encode(expected);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

async function body<T>(req: Request): Promise<T | null> {
  try {
    return (await req.json()) as T;
  } catch {
    return null;
  }
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const route = `${req.method} ${url.pathname.replace(/\/+$/, '') || '/'}`;

    if (route === 'GET /') return json({ name: 'friday-brain', ok: true });
    if (!env.FRIDAY_TOKEN) return json({ error: 'FRIDAY_TOKEN secret is not set' }, 500);
    if (!authorized(req, env)) return json({ error: 'unauthorized' }, 401);

    const brain = env.BRAIN.get(env.BRAIN.idFromName('friday'));

    try {
      switch (route) {
        case 'POST /chat': {
          const b = await body<{ text?: string; voice?: boolean }>(req);
          if (!b?.text) return json({ error: 'text required' }, 400);
          return json(await brain.chat(b.text, { voice: !!b.voice }));
        }
        case 'POST /events': {
          const b = await body<{ events?: PhoneEvent[] }>(req);
          if (!Array.isArray(b?.events)) return json({ error: 'events[] required' }, 400);
          return json(await brain.ingestEvents(b.events));
        }
        case 'POST /health': {
          const b = await body<{ samples?: HealthSample[] }>(req);
          if (!Array.isArray(b?.samples)) return json({ error: 'samples[] required' }, 400);
          return json(await brain.ingestHealth(b.samples));
        }
        case 'GET /outbox':
          return json({ items: await brain.drainOutbox() });
        case 'GET /state':
          return json(await brain.state());
        case 'POST /reflect':
          return json(await brain.reflectNow());
        case 'POST /facts': {
          const b = await body<{ facts?: { text: string; kind?: string; importance?: number }[] }>(req);
          if (!Array.isArray(b?.facts)) return json({ error: 'facts[] required' }, 400);
          return json(await brain.importFacts(b.facts));
        }
        default:
          return json({ error: 'not found' }, 404);
      }
    } catch (e) {
      console.error('[friday-brain]', (e as Error).message);
      return json({ error: (e as Error).message }, 500);
    }
  },
} satisfies ExportedHandler<Env>;
