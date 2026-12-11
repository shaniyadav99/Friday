// Free-LLM router. Every provider speaks the OpenAI chat-completions format,
// so one client covers Groq, Gemini (OpenAI-compatible endpoint) and OpenRouter.
// Each tier is an ordered fallback chain; rate limits / outages fall through to the next.

import type { ChatMessage, Env, ToolSchema } from './types';

export type Tier =
  | 'fast'   // routing, tiny classifications, quick replies  -> Groq 8B
  | 'smart'  // normal conversation, coaching, tool use       -> Groq gpt-oss-120b
  | 'long';  // research, reflection over lots of text        -> Gemini 2.5 Flash (1M ctx)

interface Provider {
  name: string;
  url: string;
  key: string;
  model: string;
}

function chain(env: Env, tier: Tier): Provider[] {
  const groq = (model: string) => ({
    name: 'groq',
    url: 'https://api.groq.com/openai/v1/chat/completions',
    key: env.GROQ_API_KEY ?? '',
    model,
  });
  const gemini = (model: string) => ({
    name: 'gemini',
    url: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    key: env.GEMINI_API_KEY ?? '',
    model,
  });
  const openrouter = (model: string) => ({
    name: 'openrouter',
    url: 'https://openrouter.ai/api/v1/chat/completions',
    key: env.OPENROUTER_API_KEY ?? '',
    model,
  });

  const byTier: Record<Tier, Provider[]> = {
    fast: [groq(env.MODEL_GROQ_FAST), gemini(env.MODEL_GEMINI), openrouter(env.MODEL_OPENROUTER)],
    smart: [groq(env.MODEL_GROQ_SMART), gemini(env.MODEL_GEMINI), openrouter(env.MODEL_OPENROUTER), groq(env.MODEL_GROQ_FAST)],
    long: [gemini(env.MODEL_GEMINI), groq(env.MODEL_GROQ_SMART), openrouter(env.MODEL_OPENROUTER)],
  };
  return byTier[tier].filter((p) => p.key && p.model);
}

export class LlmError extends Error {}

export interface CompleteOpts {
  tier: Tier;
  messages: ChatMessage[];
  tools?: ToolSchema[];
  json?: boolean;
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
}

export interface Completion {
  message: ChatMessage;
  provider: string;
  model: string;
}

// Providers that recently returned 429 are skipped for a short while.
const cooldownUntil = new Map<string, number>();

export async function complete(env: Env, opts: CompleteOpts): Promise<Completion> {
  const providers = chain(env, opts.tier);
  if (!providers.length) {
    throw new LlmError('No LLM API key configured. Set GROQ_API_KEY and/or GEMINI_API_KEY.');
  }

  const errors: string[] = [];
  for (const p of providers) {
    const cdKey = `${p.name}:${p.model}`;
    if ((cooldownUntil.get(cdKey) ?? 0) > Date.now()) {
      errors.push(`${cdKey} cooling down`);
      continue;
    }

    const messages =
      p.name === 'gemini'
        ? opts.messages.map((m) =>
            m.tool_calls?.length
              ? {
                  ...m,
                  tool_calls: m.tool_calls.map((tc) =>
                    tc.extra_content?.google?.thought_signature
                      ? tc
                      : { ...tc, extra_content: { google: { thought_signature: 'skip_thought_signature_validator' } } },
                  ),
                }
              : m,
          )
        : opts.messages;

    const body: Record<string, unknown> = {
      model: p.model,
      messages,
      temperature: opts.temperature ?? 0.6,
      max_tokens: opts.maxTokens ?? 1024,
    };
    if (opts.tools?.length) {
      body.tools = opts.tools;
      body.tool_choice = 'auto';
    }
    if (opts.json) body.response_format = { type: 'json_object' };

    let res: Response;
    try {
      res = await fetch(p.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${p.key}` },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(opts.timeoutMs ?? 45_000),
      });
    } catch (e) {
      errors.push(`${cdKey} network: ${(e as Error).message}`);
      continue;
    }

    if (!res.ok) {
      const text = (await res.text().catch(() => '')).slice(0, 300);
      errors.push(`${cdKey} ${res.status}: ${text}`);
      if (res.status === 429) cooldownUntil.set(cdKey, Date.now() + 60_000);
      continue; // 4xx/5xx -> try the next provider
    }

    const json = (await res.json()) as {
      choices?: { message?: { content?: string | null; tool_calls?: ChatMessage['tool_calls'] } }[];
    };
    const msg = json.choices?.[0]?.message;
    if (!msg || (!msg.content && !msg.tool_calls?.length)) {
      errors.push(`${cdKey}: empty response`);
      continue;
    }
    return {
      provider: p.name,
      model: p.model,
      message: {
        role: 'assistant',
        content: msg.content ?? null,
        ...(msg.tool_calls?.length ? { tool_calls: msg.tool_calls } : {}),
      },
    };
  }

  console.error('[llm] all providers failed', errors);
  throw new LlmError(`All AI providers failed: ${errors.join(' | ')}`);
}

/** Pull the first JSON object out of a model reply (models sometimes wrap it in prose or ```json). */
export function parseJsonLoose<T>(text: string | null | undefined): T | null {
  if (!text) return null;
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1)) as T;
  } catch {
    return null;
  }
}
