// Ultra-fast Groq REST client: Whisper v3 Turbo STT + OpenAI-compatible LPU chat with tool calling.

import { File, Paths, UploadType } from 'expo-file-system';
import type { Content, FunctionDeclaration, ModelInfo, Part } from './gemini';

const GROQ_BASE = 'https://api.groq.com/openai/v1';

const GROQ_FALLBACK_MODELS = [
  'llama-3.1-8b-instant',
  'meta-llama/llama-4-scout-17b-16e-instruct',
  'openai/gpt-oss-20b',
  'llama-3.3-70b-versatile',
  'qwen/qwen3-32b',
  'openai/gpt-oss-120b',
];

const groqRateLimitedUntil = new Map<string, number>();

export class GroqError extends Error {
  status?: number;
  rawMessage?: string;
  constructor(message: string, status?: number, rawMessage?: string) {
    super(message);
    this.name = 'GroqError';
    this.status = status;
    this.rawMessage = rawMessage;
  }
}

function friendlyGroqError(status: number, message: string) {
  if (status === 401 || status === 403) return 'Your Groq API key looks invalid or expired. Check it in Settings.';
  if (status === 404) return 'That Groq model is unavailable right now. Pick another model in Settings.';
  if (status === 429) return 'Groq free-tier rate limit reached for a moment. Wait a few seconds and try again.';
  if (status >= 500) return 'Groq is having a temporary issue. Try again in a moment.';
  return message || `Groq request failed (${status}).`;
}

async function groqRequest<T>(path: string, apiKey: string, init: RequestInit, signal?: AbortSignal): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${GROQ_BASE}${path}`, {
      ...init,
      signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
        ...(init.headers ?? {}),
      },
    });
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e;
    throw new GroqError('No internet connection, or Groq could not be reached.');
  }
  const json = (await res.json().catch(() => ({}))) as T & { error?: { message?: string } };
  if (!res.ok) {
    const rawMsg = json.error?.message ?? '';
    console.warn(`[GroqHTTP] status=${res.status} path=${path} msg=${rawMsg}`);
    throw new GroqError(friendlyGroqError(res.status, rawMsg), res.status, rawMsg);
  }
  return json;
}

export async function listGroqModels(apiKey: string, signal?: AbortSignal): Promise<ModelInfo[]> {
  const data = await groqRequest<{ data?: { id: string; owned_by?: string; active?: boolean }[] }>(
    '/models',
    apiKey,
    { method: 'GET' },
    signal,
  );
  return (data.data ?? [])
    .filter((m) => m.active !== false)
    .filter((m) => !/whisper|guard|tts|orpheus/i.test(m.id))
    .map((m) => ({
      id: m.id,
      displayName: m.owned_by ? `${m.id} (${m.owned_by})` : m.id,
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

export async function transcribeAudioWithGroq(
  apiKey: string,
  base64Wav: string,
  signal?: AbortSignal,
  contactHints?: string[],
): Promise<{ text: string; isSpeech: boolean }> {
  const tempFile = new File(Paths.cache, `friday_voice_${Date.now()}.wav`);
  try {
    await tempFile.write(base64Wav, { encoding: 'base64' });
    const namesHint = contactHints?.length ? ` Contacts: ${contactHints.slice(0, 30).join(', ')}.` : '';
    const prompt = (
      'Hey Friday, Suno Friday, WhatsApp call, video call, call karo, message bhejo.' + namesHint
    ).slice(0, 480);
    const uploadRes = await tempFile.upload(`${GROQ_BASE}/audio/transcriptions`, {
      httpMethod: 'POST',
      uploadType: UploadType.MULTIPART,
      fieldName: 'file',
      mimeType: 'audio/wav',
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
      parameters: {
        model: 'whisper-large-v3-turbo',
        response_format: 'verbose_json',
        prompt,
      },
      signal,
    });
    if (uploadRes.status < 200 || uploadRes.status >= 300) {
      let rawMsg = uploadRes.body;
      try {
        const parsed = JSON.parse(uploadRes.body) as { error?: { message?: string } };
        rawMsg = parsed.error?.message ?? rawMsg;
      } catch {
      }
      console.warn(`[GroqSTT] status=${uploadRes.status} msg=${rawMsg}`);
      throw new GroqError(friendlyGroqError(uploadRes.status, rawMsg), uploadRes.status, rawMsg);
    }

    const parsed = JSON.parse(uploadRes.body) as {
      text?: string;
      segments?: { no_speech_prob?: number }[];
    };
    const text = (parsed.text ?? '').trim();
    const segs = parsed.segments ?? [];
    const avgNoSpeech =
      segs.length > 0 ? segs.reduce((acc, s) => acc + (s.no_speech_prob ?? 0), 0) / segs.length : 0;
    const isSpeech = text.length >= 2 && avgNoSpeech < 0.78;
    return { text, isSpeech };
  } finally {
    try {
      if (tempFile.exists) tempFile.delete();
    } catch {
    }
  }
}

type GroqMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string }
  | {
      role: 'assistant';
      content: string | null;
      tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[];
    }
  | { role: 'tool'; tool_call_id: string; content: string };

function toGroqMessages(system: string, contents: Content[]): GroqMessage[] {
  const out: GroqMessage[] = [{ role: 'system', content: system }];
  let syntheticCallCounter = 0;

  for (const turn of contents) {
    if (turn.role === 'user') {
      const toolResponses = turn.parts.filter((p) => p.functionResponse);
      if (toolResponses.length > 0) {
        for (const p of toolResponses) {
          const fr = p.functionResponse!;
          out.push({
            role: 'tool',
            tool_call_id: fr.id || `call_${syntheticCallCounter}`,
            content: JSON.stringify(fr.response ?? {}),
          });
        }
        continue;
      }
      const text = turn.parts
        .filter((p) => typeof p.text === 'string')
        .map((p) => p.text!.trim())
        .filter(Boolean)
        .join('\n');
      if (text) out.push({ role: 'user', content: text });
    } else {
      const calls = turn.parts.filter((p) => p.functionCall);
      const text = turn.parts
        .filter((p) => typeof p.text === 'string' && !p.thought)
        .map((p) => p.text!.trim())
        .filter(Boolean)
        .join('\n');

      if (calls.length > 0) {
        out.push({
          role: 'assistant',
          content: text || null,
          tool_calls: calls.map((p) => {
            const fc = p.functionCall!;
            const id = fc.id || `call_${++syntheticCallCounter}`;
            return {
              id,
              type: 'function',
              function: { name: fc.name, arguments: JSON.stringify(fc.args ?? {}) },
            };
          }),
        });
      } else if (text) {
        out.push({ role: 'assistant', content: text });
      }
    }
  }
  return out;
}

type GroqChatResponse = {
  choices?: {
    message?: {
      content?: string | null;
      tool_calls?: { id?: string; function?: { name?: string; arguments?: string } }[];
    };
  }[];
};

function groqModelCandidates(primary: string): string[] {
  const ordered = [primary, ...GROQ_FALLBACK_MODELS.filter((m) => m !== primary)];
  const now = Date.now();
  const ready = ordered.filter((m) => (groqRateLimitedUntil.get(m) ?? 0) <= now);
  return ready.length > 0 ? ready : ordered;
}

export async function generateGroqContent(opts: {
  apiKey: string;
  model: string;
  system: string;
  contents: Content[];
  tools?: FunctionDeclaration[];
  signal?: AbortSignal;
}): Promise<Content> {
  const messages = toGroqMessages(opts.system, opts.contents);
  const toolsPayload = opts.tools?.length
    ? opts.tools.map((fn) => ({
        type: 'function',
        function: {
          name: fn.name,
          description: fn.description.slice(0, 140),
          parameters: fn.parameters,
        },
      }))
    : undefined;

  const candidates = groqModelCandidates(opts.model);
  let lastErr: unknown;

  for (const modelId of candidates) {
    try {
      const isGptOss = /gpt-oss/i.test(modelId);
      const isQwen3 = /qwen3/i.test(modelId);
      const body: Record<string, unknown> = {
        model: modelId,
        messages,
        temperature: 0.35,
        max_tokens: isGptOss || isQwen3 ? 650 : 320,
        ...(isGptOss ? { reasoning_effort: 'low' } : {}),
        ...(isQwen3 ? { reasoning_format: 'hidden' } : {}),
        ...(toolsPayload ? { tools: toolsPayload, tool_choice: 'auto' } : {}),
      };
      const data = await groqRequest<GroqChatResponse>(
        '/chat/completions',
        opts.apiKey,
        { method: 'POST', body: JSON.stringify(body) },
        opts.signal,
      );
      const msg = data.choices?.[0]?.message;
      const parts: Part[] = [];
      const cleanContent = msg?.content?.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
      if (cleanContent) {
        parts.push({ text: cleanContent });
      }
      for (const tc of msg?.tool_calls ?? []) {
        const name = tc.function?.name?.trim();
        if (!name) continue;
        let parsedArgs: Record<string, unknown> = {};
        try {
          parsedArgs = tc.function?.arguments ? (JSON.parse(tc.function.arguments) as Record<string, unknown>) : {};
        } catch {
          parsedArgs = {};
        }
        parts.push({
          functionCall: {
            name,
            args: parsedArgs,
            ...(tc.id ? { id: tc.id } : {}),
          },
        });
      }
      if (!parts.length) {
        console.warn(`[GroqEmpty] model=${modelId} msg=${JSON.stringify(msg ?? null)}`);
        throw new GroqError('Groq returned an empty reply.', 502);
      }
      return { role: 'model', parts };
    } catch (e) {
      lastErr = e;
      if (e instanceof GroqError && (e.status === 429 || e.status === 404 || e.status === 503 || e.status === 400)) {
        if (e.status === 429) {
          const isDaily = /day|daily|tokens per day/i.test(e.rawMessage ?? '');
          groqRateLimitedUntil.set(modelId, Date.now() + (isDaily ? 600_000 : 65_000));
        }
        continue;
      }
      throw e;
    }
  }
  throw lastErr instanceof Error ? lastErr : new GroqError('Groq request failed.');
}
