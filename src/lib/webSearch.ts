// Free, unlimited live web search via Bing RSS, Google News RSS (India), and Wikipedia.

export type WebResult = { title: string; snippet: string; url: string };

function decodeXml(s: string) {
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

function parseRssItems(xml: string, limit = 5): WebResult[] {
  const matches = xml.matchAll(
    /<item>[\s\S]*?<title>([\s\S]*?)<\/title>[\s\S]*?<link>([\s\S]*?)<\/link>[\s\S]*?<description>([\s\S]*?)<\/description>[\s\S]*?<\/item>/gi,
  );
  const out: WebResult[] = [];
  for (const m of matches) {
    const title = decodeXml(m[1] ?? '');
    const url = decodeXml(m[2] ?? '');
    const snippet = decodeXml(m[3] ?? '');
    if (title) out.push({ title, snippet, url });
    if (out.length >= limit) break;
  }
  return out;
}

async function searchBingRss(query: string): Promise<WebResult[]> {
  const res = await fetch(`https://www.bing.com/search?format=rss&q=${encodeURIComponent(query)}`);
  if (!res.ok) return [];
  return parseRssItems(await res.text(), 5);
}

async function searchGoogleNewsRss(query: string): Promise<WebResult[]> {
  const res = await fetch(
    `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-IN&gl=IN&ceid=IN:en`,
  );
  if (!res.ok) return [];
  return parseRssItems(await res.text(), 4);
}

async function searchWikipedia(query: string): Promise<WebResult[]> {
  const res = await fetch(
    `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&utf8=1&format=json&srlimit=2`,
  );
  if (!res.ok) return [];
  const data = (await res.json()) as {
    query?: { search?: { title: string; snippet: string; pageid: number }[] };
  };
  return (data.query?.search ?? []).map((item) => ({
    title: item.title,
    snippet: decodeXml(item.snippet),
    url: `https://en.wikipedia.org/?curid=${item.pageid}`,
  }));
}

export async function searchWeb(query: string): Promise<{ query: string; results: WebResult[] }> {
  const [bing, news, wiki] = await Promise.all([
    searchBingRss(query).catch(() => []),
    searchGoogleNewsRss(query).catch(() => []),
    searchWikipedia(query).catch(() => []),
  ]);

  const combined = [...bing];
  for (const item of [...news, ...wiki]) {
    if (combined.length >= 7) break;
    if (!combined.some((r) => r.title.toLowerCase() === item.title.toLowerCase())) {
      combined.push(item);
    }
  }
  return { query, results: combined };
}
