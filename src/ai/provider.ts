// Unified AI provider router: prefers Groq LPU when a Groq key is configured,
// falls back automatically to Google Gemini (and vice versa) cleanly.

import { generateContent, type Content, type FunctionDeclaration } from './gemini';
import { generateGroqContent } from './groq';
import type { AppSettings } from '../lib/settings';

export type AiCredentials = {
  geminiKey?: string | null;
  groqKey?: string | null;
  apiKey?: string | null; // Legacy alias treated as Gemini key when passed directly
};

export async function generateAiContent(opts: {
  creds: AiCredentials;
  settings: AppSettings;
  system: string;
  contents: Content[];
  tools?: FunctionDeclaration[];
  signal?: AbortSignal;
}): Promise<Content> {
  const groqKey = opts.creds.groqKey?.trim() || null;
  const geminiKey = (opts.creds.geminiKey ?? opts.creds.apiKey)?.trim() || null;

  if (!groqKey && !geminiKey) {
    throw new Error('Add a Groq or Gemini API key in Settings first.');
  }

  if (groqKey) {
    try {
      return await generateGroqContent({
        apiKey: groqKey,
        model: opts.settings.groqModel,
        system: opts.system,
        contents: opts.contents,
        tools: opts.tools,
        signal: opts.signal,
      });
    } catch (groqErr) {
      if ((groqErr as Error).name === 'AbortError' || !geminiKey) {
        throw groqErr;
      }
      console.warn('[FRIDAY AI] Groq failed, falling back to Gemini:', (groqErr as Error).message);
      return generateContent({
        apiKey: geminiKey,
        model: opts.settings.model,
        system: opts.system,
        contents: opts.contents,
        tools: opts.tools,
        signal: opts.signal,
      });
    }
  }

  return generateContent({
    apiKey: geminiKey!,
    model: opts.settings.model,
    system: opts.system,
    contents: opts.contents,
    tools: opts.tools,
    signal: opts.signal,
  });
}
