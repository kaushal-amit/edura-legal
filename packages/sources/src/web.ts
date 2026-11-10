import { clampLimit, getJson, httpFetch, stripTags, warn } from './http.js';
import type { KnowledgeSource, SourceResult } from './types.js';

type Provider = 'brave' | 'tavily';
function provider(): Provider | null {
  const key = process.env.WEB_SEARCH_API_KEY?.trim();
  if (!key) return null;
  const p = (process.env.WEB_SEARCH_PROVIDER ?? '').trim().toLowerCase();
  if (p === 'brave' || p === 'tavily') return p;
  // Key set but provider unspecified: Tavily keys start with "tvly-".
  return key.startsWith('tvly-') ? 'tavily' : 'brave';
}

interface BraveResponse { web?: { results?: { title?: string; url?: string; description?: string; age?: string; page_age?: string; extra_snippets?: string[] }[] } }
interface TavilyResponse { results?: { title?: string; url?: string; content?: string; published_date?: string; score?: number }[] }

export const web: KnowledgeSource = {
  id: 'web',
  name: 'Web search',
  description: 'General web search (Brave or Tavily). Use for recent news and secondary commentary; prefer primary sources.',
  jurisdiction: 'Global',
  configured: () => provider() !== null,
  async search(query, opts) {
    const limit = clampLimit(opts?.limit, 5, 10);
    const p = provider();
    if (!p) return [];
    const key = process.env.WEB_SEARCH_API_KEY!.trim();
    try {
      if (p === 'brave') {
        const data = await getJson<BraveResponse>(
          `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${limit}`,
          { headers: { 'X-Subscription-Token': key } },
        );
        return (data.web?.results ?? []).filter((r) => r.url).slice(0, limit).map((r): SourceResult => ({
          title: stripTags(r.title ?? r.url!),
          url: r.url!,
          text: stripTags([r.description, ...(r.extra_snippets ?? [])].filter(Boolean).join(' … ')),
          date: r.page_age ?? r.age,
          metadata: { provider: 'brave' },
        }));
      }
      const res = await httpFetch('https://api.tavily.com/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify({ api_key: key, query, max_results: limit, search_depth: 'basic' }),
      });
      const data = (await res.json()) as TavilyResponse;
      return (data.results ?? []).filter((r) => r.url).slice(0, limit).map((r): SourceResult => ({
        title: r.title ?? r.url!,
        url: r.url!,
        text: (r.content ?? '').trim(),
        date: r.published_date,
        metadata: { provider: 'tavily', score: r.score },
      }));
    } catch (err) {
      warn('web', err);
      return [];
    }
  },
};
