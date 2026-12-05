// Minimal Gemini REST client (generateContent + function calling).
// Uses plain fetch so it works in React Native without Node polyfills.

const BASE = 'https://generativelanguage.googleapis.com/v1beta';

export type Part = {
  text?: string;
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
  constructor(message: string, status?: number) {
    super(message);
    this.name = 'GeminiError';
    this.status = status;
  }
}

type GenerateResponse = {
  candidates?: { content?: Content; finishReason?: string }[];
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
  if (!res.ok) throw new GeminiError(friendlyError(res.status, json.error?.message ?? ''), res.status);
  return json;
}

export async function generateContent(opts: {
  apiKey: string;
  model: string;
  system: string;
  contents: Content[];
  tools?: FunctionDeclaration[];
  signal?: AbortSignal;
}): Promise<Content> {
  const body = {
    systemInstruction: { parts: [{ text: opts.system }] },
    contents: opts.contents,
    ...(opts.tools?.length ? { tools: [{ functionDeclarations: opts.tools }] } : {}),
  };
  const data = await request<GenerateResponse>(
    `${BASE}/models/${encodeURIComponent(opts.model)}:generateContent`,
    opts.apiKey,
    { method: 'POST', body: JSON.stringify(body) },
    opts.signal,
  );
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
