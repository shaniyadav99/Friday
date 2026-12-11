// Free web search + page reader for the researcher/teacher.
// Uses Tavily if TAVILY_API_KEY is set (better results, free 1k/month), else Bing RSS + Wikipedia (no key).

import type { Env } from './types';

export interface WebResult {
  title: string;
  url: string;
  snippet: string;
}

function decode(s: string) {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

async function tavily(key: string, query: string): Promise<WebResult[]> {
  const res = await fetch('https://api.tavily.com/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({ query, max_results: 6, search_depth: 'basic' }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) return [];
  const j = (await res.json()) as { results?: { title: string; url: string; content: string }[] };
  return (j.results ?? []).map((r) => ({ title: r.title, url: r.url, snippet: r.content.slice(0, 400) }));
}

async function bing(query: string): Promise<WebResult[]> {
  const res = await fetch(`https://www.bing.com/search?format=rss&q=${encodeURIComponent(query)}`, {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; FridayBrain/0.1)' },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) return [];
  const xml = await res.text();
  const out: WebResult[] = [];
  for (const m of xml.matchAll(
    /<item>[\s\S]*?<title>([\s\S]*?)<\/title>[\s\S]*?<link>([\s\S]*?)<\/link>[\s\S]*?<description>([\s\S]*?)<\/description>[\s\S]*?<\/item>/gi,
  )) {
    out.push({ title: decode(m[1]), url: decode(m[2]), snippet: decode(m[3]) });
    if (out.length >= 6) break;
  }
  return out;
}

async function wikipedia(query: string): Promise<WebResult[]> {
  const res = await fetch(
    `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&format=json&srlimit=2`,
    { headers: { 'User-Agent': 'FridayBrain/0.1' }, signal: AbortSignal.timeout(10_000) },
  );
  if (!res.ok) return [];
  const j = (await res.json()) as { query?: { search?: { title: string; snippet: string }[] } };
  return (j.query?.search ?? []).map((r) => ({
    title: r.title,
    url: `https://en.wikipedia.org/wiki/${encodeURIComponent(r.title.replace(/ /g, '_'))}`,
    snippet: decode(r.snippet),
  }));
}

export async function webSearch(env: Env, query: string): Promise<WebResult[]> {
  if (env.TAVILY_API_KEY) {
    const r = await tavily(env.TAVILY_API_KEY, query).catch(() => []);
    if (r.length) return r;
  }
  const [b, w] = await Promise.all([bing(query).catch(() => []), wikipedia(query).catch(() => [])]);
  return [...b, ...w];
}

/** Fetch a page and return readable text (truncated). */
export async function readPage(url: string, maxChars = 12_000) {
  if (!/^https?:\/\//i.test(url)) return { ok: false, error: 'Only http(s) URLs.' };
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; FridayBrain/0.1)' },
    signal: AbortSignal.timeout(15_000),
    redirect: 'follow',
  });
  if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
  const type = res.headers.get('content-type') ?? '';
  const raw = await res.text();
  const text = type.includes('html')
    ? decode(
        raw
          .replace(/<script[\s\S]*?<\/script>/gi, ' ')
          .replace(/<style[\s\S]*?<\/style>/gi, ' ')
          .replace(/<(nav|footer|header|aside)[\s\S]*?<\/\1>/gi, ' '),
      )
    : raw;
  return { ok: true, url, text: text.slice(0, maxChars), truncated: text.length > maxChars };
}
