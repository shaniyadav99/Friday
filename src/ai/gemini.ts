// Minimal Gemini REST client (generateContent + function calling).
// Uses plain fetch so it works in React Native without Node polyfills.

const BASE = 'https://generativelanguage.googleapis.com/v1beta';

/** Fast Gemini models tried in order if a model hits its free-tier 429 RPM/RPD cap. */
const FALLBACK_MODELS = [
  'gemini-2.5-flash-lite',
  'gemini-2.5-flash',
  'gemini-3.5-flash-lite',
  'gemini-3.8-flash',
  'gemini-flash-lite-latest',
  'gemini-flash-latest',
];

/** Remembers temporarily rate-limited models for 65s so requests skip straight to a healthy model. */
const rateLimitedUntil = new Map<string, number>();

export type Part = {
  text?: string;
  inlineData?: { mimeType: string; data: string };
  thought?: boolean;
  thoughtSignature?: string;
  functionCall?: { name: string; args?: Record<string, unknown>; id?: string };
  functionResponse?: { name: string; response: Record<string, unknown>; id?: string };
};

export type Content = { role: 'user' | 'model'; parts: Part[] };

export type FunctionDeclaration = {
  name: string;
  description: string;
  parameters: {
    type: 'object';
    properties: Record<string, { type: string; description?: string; enum?: string[] }>;
    required?: string[];
  };
};

export class GeminiError extends Error {
  status?: number;
  rawMessage?: string;
  constructor(message: string, status?: number, rawMessage?: string) {
    super(message);
    this.name = 'GeminiError';
    this.status = status;
    this.rawMessage = rawMessage;
  }
}

type GenerateResponse = {
  candidates?: {
    content?: Content;
    finishReason?: string;
    groundingMetadata?: {
      groundingChunks?: { web?: { uri?: string; title?: string } }[];
    };
  }[];
  promptFeedback?: { blockReason?: string };
  error?: { code?: number; message?: string; status?: string };
};

function friendlyError(status: number, message: string) {
  if (status === 400 && /api key/i.test(message)) return 'Your Gemini API key looks invalid. Check it in Settings.';
  if (status === 401 || status === 403) return 'Gemini rejected the API key (no permission). Check it in Settings.';
  if (status === 404) return 'That Gemini model was not found. Pick another model in Settings.';
  if (status === 429) return 'Free-tier limit reached for now. Wait a minute (or until tomorrow) and try again, or pick a lighter model in Settings.';
  if (status >= 500) return 'Gemini is having trouble right now. Try again in a moment.';
  return message || `Gemini request failed (${status}).`;
}

async function request<T>(url: string, apiKey: string, init: RequestInit, signal?: AbortSignal): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      ...init,
      signal,
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey, ...(init.headers ?? {}) },
    });
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e;
    throw new GeminiError('No internet connection, or Gemini could not be reached.');
  }
  const json = (await res.json().catch(() => ({}))) as T & { error?: { message?: string } };
  if (!res.ok) {
    const rawMsg = json.error?.message ?? '';
    console.warn(`[GeminiHTTP] status=${res.status} url=${url.split('/models/')[1] ?? url} msg=${rawMsg}`);
    throw new GeminiError(friendlyError(res.status, rawMsg), res.status, rawMsg);
  }
  return json;
}

function modelCandidates(primary: string): string[] {
  const ordered = [primary, ...FALLBACK_MODELS.filter((m) => m !== primary)];
  const now = Date.now();
  const ready = ordered.filter((m) => (rateLimitedUntil.get(m) ?? 0) <= now);
  return ready.length > 0 ? ready : ordered;
}

async function generateWithFallback(opts: {
  apiKey: string;
  model: string;
  body: Record<string, unknown>;
  signal?: AbortSignal;
}): Promise<GenerateResponse> {
  const candidates = modelCandidates(opts.model);
  let lastError: unknown;

  for (let i = 0; i < candidates.length; i++) {
    const modelId = candidates[i];
    const url = `${BASE}/models/${encodeURIComponent(modelId)}:generateContent`;
    const supportsThinking = /^gemini-(?:2\.5|3)|latest/i.test(modelId);
    const body = supportsThinking
      ? { ...opts.body, generationConfig: { thinkingConfig: { thinkingBudget: 0 } } }
      : opts.body;

    try {
      return await request<GenerateResponse>(
        url,
        opts.apiKey,
        { method: 'POST', body: JSON.stringify(body) },
        opts.signal,
      );
    } catch (e) {
      lastError = e;
      const rawErr = e instanceof GeminiError ? (e.rawMessage ?? '') : '';
      const cooldownMs = /day|daily|limit:\s*0/i.test(rawErr) ? 600_000 : 65_000;
      if (e instanceof GeminiError && e.status === 400 && supportsThinking) {
        try {
          return await request<GenerateResponse>(
            url,
            opts.apiKey,
            { method: 'POST', body: JSON.stringify(opts.body) },
            opts.signal,
          );
        } catch (retryErr) {
          lastError = retryErr;
          if (retryErr instanceof GeminiError && retryErr.status === 429) {
            rateLimitedUntil.set(modelId, Date.now() + cooldownMs);
            continue;
          }
          throw retryErr;
        }
      }
      if (e instanceof GeminiError && (e.status === 429 || e.status === 404 || e.status === 503)) {
        if (e.status === 429) rateLimitedUntil.set(modelId, Date.now() + cooldownMs);
        continue;
      }
      throw e;
    }
  }
  throw lastError instanceof Error ? lastError : new GeminiError('Gemini request failed.');
}

export async function generateContent(opts: {
  apiKey: string;
  model: string;
  system: string;
  contents: Content[];
  tools?: FunctionDeclaration[];
  signal?: AbortSignal;
}): Promise<Content> {
  const baseBody = {
    systemInstruction: { parts: [{ text: opts.system }] },
    contents: opts.contents,
    ...(opts.tools?.length ? { tools: [{ functionDeclarations: opts.tools }] } : {}),
  };

  const data = await generateWithFallback({
    apiKey: opts.apiKey,
    model: opts.model,
    body: baseBody,
    signal: opts.signal,
  });
  if (data.promptFeedback?.blockReason) {
    throw new GeminiError(`Gemini blocked this request (${data.promptFeedback.blockReason}).`);
  }
  const candidate = data.candidates?.[0];
  if (!candidate?.content?.parts?.length) {
    throw new GeminiError(`Gemini returned no answer (${candidate?.finishReason ?? 'unknown reason'}).`);
  }
  // Keep the model's parts exactly as received (incl. thoughtSignature) so they
  // can be sent back unchanged on the next turn.
  return { role: 'model', parts: candidate.content.parts };
}

export type ModelInfo = { id: string; displayName: string };

/** Models this key can use for chat (generateContent). */
export async function listModels(apiKey: string, signal?: AbortSignal): Promise<ModelInfo[]> {
  const data = await request<{
    models?: { name: string; displayName?: string; supportedGenerationMethods?: string[] }[];
  }>(`${BASE}/models?pageSize=200`, apiKey, { method: 'GET' }, signal);
  return (data.models ?? [])
    .filter((m) => m.supportedGenerationMethods?.includes('generateContent'))
    .filter((m) => /gemini|gemma/i.test(m.name) && !/tts|image|banana|lyria|robotics|computer-use|transcribe/i.test(m.name))
    .map((m) => ({ id: m.name.replace(/^models\//, ''), displayName: m.displayName ?? m.name }));
}

/** Visible text of a model reply (skips hidden "thought" parts). */
export function textOf(content: Content) {
  return content.parts
    .filter((p) => typeof p.text === 'string' && !p.thought)
    .map((p) => p.text)
    .join('')
    .trim();
}

/** Transcribes a recorded WAV clip (English / Hindi / Hinglish) using Gemini multimodal audio. */
export async function transcribeAudio(
  apiKey: string,
  model: string,
  base64Wav: string,
  signal?: AbortSignal,
): Promise<string> {
  const reply = await generateContent({
    apiKey,
    model,
    system: 'Transcribe the user speech accurately (supports English, Hindi, and Hinglish). Output only the spoken words, nothing else.',
    contents: [
      {
        role: 'user',
        parts: [
          { inlineData: { mimeType: 'audio/wav', data: base64Wav } },
          { text: 'Transcribe what the user said.' },
        ],
      },
    ],
    signal,
  });
  return textOf(reply);
}

/** Live Google Search grounding via Gemini REST API (no extra search API key required). */
export async function googleSearchWeb(
  apiKey: string,
  model: string,
  query: string,
  signal?: AbortSignal,
): Promise<{ answer: string; sources: { title: string; url: string }[] }> {
  const data = await generateWithFallback({
    apiKey,
    model,
    body: {
      systemInstruction: {
        parts: [{ text: 'Search the web and return a concise, accurate factual answer in 2-3 sentences.' }],
      },
      contents: [{ role: 'user', parts: [{ text: query }] }],
      tools: [{ google_search: {} }],
    },
    signal,
  });
  const candidate = data.candidates?.[0];
  const answer = candidate?.content ? textOf(candidate.content) : '';
  const sources = (candidate?.groundingMetadata?.groundingChunks ?? [])
    .map((c) => ({ title: c.web?.title ?? '', url: c.web?.uri ?? '' }))
    .filter((s) => s.url)
    .slice(0, 4);
  return { answer: answer || 'No search results found.', sources };
}
