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
        case 'GET /interview':
          return json(await brain.interviewStatus());
        case 'POST /interview': {
          const b = await body<{ action?: string; text?: string }>(req);
          const action = String(b?.action ?? '');
          if (!['start', 'answer', 'skip', 'pause', 'restart'].includes(action)) {
            return json({ error: 'action must be start | answer | skip | pause | restart' }, 400);
          }
          return json(await brain.interview(action, typeof b?.text === 'string' ? b.text : ''));
        }
        case 'GET /tasks':
          return json(await brain.tasks());
        case 'POST /tasks': {
          const b = await body<{ kind?: string; title?: string; input?: Record<string, unknown> }>(req);
          if (!b?.kind || !b.title) return json({ error: 'kind and title required' }, 400);
          return json(await brain.newTask({ kind: b.kind, title: b.title, input: b.input }));
        }
        case 'GET /plan':
          return json(await brain.plan());
        case 'POST /plan': {
          const b = await body<{ title?: string; at?: string; replan?: boolean }>(req);
          if (b?.replan) return json(await brain.replan());
          if (!b?.title) return json({ error: 'title required (or replan: true)' }, 400);
          return json(await brain.addToPlan(b.title, b.at ?? ''));
        }
        case 'GET /autonomy':
          return json(await brain.autonomy());
        case 'PUT /autonomy': {
          const b = await body<{ class?: string; level?: string }>(req);
          if (!b?.class || !b.level) return json({ error: 'class and level required' }, 400);
          return json(await brain.updateAutonomy(b.class, b.level));
        }
        case 'POST /mood': {
          const b = await body<{ mood?: number; energy?: number; note?: string }>(req);
          if (!Number.isFinite(Number(b?.mood))) return json({ error: 'mood (1-5) required' }, 400);
          return json(await brain.mood(Number(b!.mood), Number(b!.energy ?? 0) || 0, String(b!.note ?? '')));
        }
        case 'GET /models':
          return json(await brain.models());
        case 'POST /models/importance/retrain':
          return json(await brain.modelRetrain());
        case 'GET /export':
          return new Response(JSON.stringify(await brain.exportData()), {
            headers: { 'Content-Type': 'application/json', 'Content-Disposition': 'attachment; filename="friday-export.json"' },
          });
        case 'POST /forget-everything': {
          const b = await body<{ confirm?: string }>(req);
          if (b?.confirm !== 'FORGET EVERYTHING') return json({ error: 'Send {"confirm":"FORGET EVERYTHING"} — this cannot be undone.' }, 400);
          return json(await brain.forgetEverything());
        }
        case 'GET /mind':
          return json(await brain.mind());
        case 'POST /feedback': {
          const b = await body<{ target_type?: string; target_id?: number; rating?: number; correction?: string }>(req);
          if (!b?.target_type) return json({ error: 'target_type required' }, 400);
          return json(
            await brain.feedback({
              target_type: String(b.target_type),
              target_id: Number(b.target_id ?? 0),
              rating: Number(b.rating ?? 0),
              correction: typeof b.correction === 'string' ? b.correction : '',
            }),
          );
        }
        case 'GET /playbook':
          return json(await brain.playbook());
        case 'PUT /playbook': {
          const b = await body<{ playbook?: string }>(req);
          if (typeof b?.playbook !== 'string') return json({ error: 'playbook (string) required' }, 400);
          return json(await brain.savePlaybook(b.playbook));
        }
        case 'GET /rules':
          return json(await brain.rules());
        default: {
          // Routes with an id: DELETE /rules/:id, POST /questions/:id/answer, POST /observations/:id/dismiss, POST /loops/:id/close
          const reset = url.pathname.match(/^\/models\/([a-z]+)\/reset\/?$/);
          if (reset && req.method === 'POST') return json(await brain.modelReset(reset[1]));
          const m = url.pathname.match(/^\/(rules|questions|observations|loops|tasks|plan)\/(\d+)(?:\/(answer|dismiss|close|drop|approve|cancel|done|skip|todo))?\/?$/);
          if (m) {
            const id = Number(m[2]);
            const [, kind, , verb] = m;
            if (req.method === 'DELETE' && kind === 'rules' && !verb) return json(await brain.removeRule(id));
            if (req.method === 'POST' && kind === 'questions' && verb === 'answer') {
              const b = await body<{ answer?: string }>(req);
              if (!b?.answer) return json({ error: 'answer required' }, 400);
              return json(await brain.answer(id, b.answer));
            }
            if (req.method === 'POST' && kind === 'observations' && verb === 'dismiss') return json(await brain.dismissObservation(id));
            if (req.method === 'POST' && kind === 'loops' && (verb === 'close' || verb === 'drop')) return json(await brain.finishLoop(id, verb === 'drop'));
            if (req.method === 'POST' && kind === 'tasks' && verb === 'approve') return json(await brain.approve(id));
            if (req.method === 'POST' && kind === 'tasks' && verb === 'cancel') return json(await brain.cancel(id));
            if (req.method === 'POST' && kind === 'plan' && (verb === 'done' || verb === 'skip' || verb === 'todo')) {
              return json(await brain.setPlanItem(id, verb === 'skip' ? 'skipped' : verb));
            }
          }
          return json({ error: 'not found' }, 404);
        }
      }
    } catch (e) {
      console.error('[friday-brain]', (e as Error).message);
      return json({ error: (e as Error).message }, 500);
    }
  },
} satisfies ExportedHandler<Env>;
