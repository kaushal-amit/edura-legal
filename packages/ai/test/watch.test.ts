import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { assertWatchFeedUrl, fetchWatchFeed, parseWatchFeed } from '../src/watch/feeds.js';
import { keywordRelevance, leadText, watchTerms } from '../src/watch/relevance.js';
import { WATCH_SCORE_SCHEMA, scoreWatchItems } from '../src/modules/watch.js';
import { MockProvider } from '../src/llm/mock.js';
import type { ChatRequest, ChatResponse, LLMProvider } from '../src/llm/types.js';
import { setLLMForTesting, setUsageSinkForTesting } from '../src/llm/index.js';

const fixture = (name: string) => readFileSync(fileURLToPath(new URL(`./fixtures-watch/${name}`, import.meta.url)), 'utf8');

// Tests always use the deterministic mock, even when ANTHROPIC_API_KEY is set in .env.
beforeEach(() => {
  setLLMForTesting(new MockProvider());
  setUsageSinkForTesting(async () => undefined);
});
afterEach(() => {
  setLLMForTesting(null);
  setUsageSinkForTesting(null);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('feed parsing (real fixtures fetched during development)', () => {
  it('parses the SEC press release RSS feed', () => {
    const items = parseWatchFeed('rss', fixture('sec-press.rss'));
    expect(items).toHaveLength(25);
    expect(items[0]!.title).toBe('SEC Announces Enforcement Annual Results for Fiscal Year 2026');
    expect(items[0]!.url).toMatch(/^https:\/\/www\.sec\.gov\/newsroom\/press-releases\//);
    expect(items[0]!.guid).toBe('6342608c-3f9c-42b6-9641-743d75955586');
    expect(items[0]!.publishedAt).toBeInstanceOf(Date);
    expect(items[0]!.summary).not.toMatch(/<[a-z]/i);
  });

  it('parses the European Commission press corner RSS feed', () => {
    const items = parseWatchFeed('rss', fixture('ec-presscorner.rss'));
    expect(items.length).toBeGreaterThanOrEqual(5);
    for (const it of items) {
      expect(it.guid).toBeTruthy();
      expect(it.url).toMatch(/^https:\/\/ec\.europa\.eu\//);
      expect(it.title.length).toBeGreaterThan(5);
    }
  });

  it('parses the UK FCA news RSS feed and keeps the full text as content', () => {
    const items = parseWatchFeed('rss', fixture('fca-news.rss'));
    expect(items.length).toBeGreaterThanOrEqual(10);
    const first = items[0]!;
    expect(first.title).toContain('fake takeover bid');
    expect(first.url).toMatch(/^https:\/\/www\.fca\.org\.uk\/news\//);
    expect(first.content.length).toBeGreaterThan(first.summary.length);
    expect(first.content).not.toMatch(/<\/?p>/);
  });

  it('parses the Federal Register JSON API with agency names and the document number as guid', () => {
    const items = parseWatchFeed('federal_register', fixture('federal-register.json'));
    expect(items).toHaveLength(3);
    const first = items[0]!;
    expect(first.title).toBeTruthy();
    expect(first.url).toMatch(/^https:\/\/www\.federalregister\.gov\//);
    expect(first.summary).toMatch(/from .+/);
    expect(first.guid).toMatch(/^\d{4}-\d+$/);
    expect(first.publishedAt).toBeInstanceOf(Date);
  });

  it('parses an Atom feed, prefers the alternate link and dedupes on id', () => {
    const atom = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Synthetic Atom fixture</title>
  <entry>
    <id>urn:example:1</id>
    <title>Data protection update</title>
    <link rel="self" href="https://example.gov/self.xml"/>
    <link rel="alternate" href="https://example.gov/news/1"/>
    <summary>Summary &amp; detail</summary>
    <published>2026-11-10T09:00:00Z</published>
  </entry>
  <entry>
    <id>urn:example:1</id>
    <title>Duplicate of the first entry</title>
    <link href="https://example.gov/news/1-dup"/>
  </entry>
  <entry>
    <id>urn:example:2</id>
    <title>Enforcement action</title>
    <link href="https://example.gov/news/2"/>
    <updated>2026-11-09T09:00:00Z</updated>
  </entry>
</feed>`;
    const items = parseWatchFeed('atom', atom);
    expect(items.map((i) => i.guid)).toEqual(['urn:example:1', 'urn:example:2']);
    expect(items[0]!.url).toBe('https://example.gov/news/1');
    expect(items[0]!.summary).toBe('Summary & detail');
    expect(items[0]!.publishedAt?.toISOString()).toBe('2026-11-10T09:00:00.000Z');
    expect(items[1]!.publishedAt?.toISOString()).toBe('2026-11-09T09:00:00.000Z');
  });

  it('dedupes RSS items that share a guid within one fetch', () => {
    const rss = `<rss version="2.0"><channel>
      <item><title>One</title><link>https://example.gov/a</link><guid>same</guid></item>
      <item><title>One again</title><link>https://example.gov/a</link><guid>same</guid></item>
      <item><title>Two</title><link>https://example.gov/b</link><guid isPermaLink="false">other</guid></item>
    </channel></rss>`;
    const items = parseWatchFeed('rss', rss);
    expect(items.map((i) => i.title)).toEqual(['One', 'Two']);
  });

  it('parses a JSON Feed document', () => {
    const json = JSON.stringify({
      version: 'https://jsonfeed.org/version/1.1',
      items: [{ id: 'j1', url: 'https://example.gov/j1', title: 'JSON item', content_text: 'Body text', date_published: '2026-11-01T00:00:00Z' }],
    });
    const [item] = parseWatchFeed('json', json);
    expect(item).toMatchObject({ guid: 'j1', title: 'JSON item', url: 'https://example.gov/j1', content: 'Body text' });
  });

  it('refuses a bot-check or HTML page instead of a feed', () => {
    expect(() => parseWatchFeed('rss', '<!DOCTYPE html><html><body>Checking your browser</body></html>')).toThrow();
    expect(() => parseWatchFeed('rss', 'Access denied')).toThrow(/not a feed/);
    expect(() => parseWatchFeed('federal_register', '{"hello":"world"}')).toThrow(/not a recognised feed/);
  });
});

/** Phase 11 — S1: fetchWatchFeed resolves DNS; tests answer with a public address instead of the network. */
const PUBLIC_DNS = { resolve: async () => ['93.184.216.34'] };

describe('feed URLs and fetching', () => {
  it('accepts public https feeds and refuses local, private or non-https hosts', () => {
    expect(() => assertWatchFeedUrl('https://www.sec.gov/news/pressreleases.rss')).not.toThrow();
    for (const bad of [
      'http://www.sec.gov/feed.rss',
      'https://localhost/feed.xml',
      'https://intranet.internal/feed.xml',
      'https://127.0.0.1/feed.xml',
      'https://10.0.0.5/feed.xml',
      'https://192.168.1.10/feed.xml',
      'https://172.20.0.3/feed.xml',
      'https://169.254.169.254/latest/meta-data',
      'https://[::1]/feed.xml',
      'ftp://example.gov/feed.xml',
      'not a url',
    ]) {
      expect(() => assertWatchFeedUrl(bad), bad).toThrow();
    }
  });

  it('fetches with a descriptive User-Agent and fails on non-2xx responses', async () => {
    const seen: Record<string, string>[] = [];
    const ok = vi.fn(async (_url: string, init?: RequestInit) => {
      seen.push(init?.headers as Record<string, string>);
      return new Response('<rss version="2.0"><channel></channel></rss>', { status: 200 });
    });
    await expect(fetchWatchFeed('https://www.sec.gov/news/pressreleases.rss', ok as unknown as typeof fetch, PUBLIC_DNS)).resolves.toContain('<rss');
    expect(seen[0]!['User-Agent']).toMatch(/^EduraLegal-Watch\/1\.0/);

    const notFound = vi.fn(async () => new Response('missing', { status: 404 }));
    await expect(fetchWatchFeed('https://www.ftc.gov/feeds/press-release.xml', notFound as unknown as typeof fetch, PUBLIC_DNS)).rejects.toThrow('HTTP 404');
  });

  it('times out after 15 seconds without throwing anything else', async () => {
    vi.useFakeTimers();
    const hang = (_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    });
    const pending = fetchWatchFeed('https://example.gov/slow.xml', hang as unknown as typeof fetch, PUBLIC_DNS);
    const assertion = expect(pending).rejects.toThrow('Timed out after 15s');
    await vi.advanceTimersByTimeAsync(15_001);
    await assertion;
  });
});

describe('mock relevance scoring', () => {
  const profile = 'US privacy and data-protection rules affecting SaaS clients; FTC enforcement';

  it('scores by shared terms: 3+ high, 2 medium, 1 low, none otherwise', () => {
    expect(watchTerms('Privacy and data protection rules').length).toBeGreaterThan(0);
    expect(keywordRelevance(profile, 'FTC finalises privacy rule on data protection for SaaS vendors').relevance).toBe('high');
    expect(keywordRelevance(profile, 'Privacy notice guidance for FTC staff').relevance).toBe('medium');
    expect(keywordRelevance(profile, 'Privacy guidance published').relevance).toBe('low');
    const none = keywordRelevance(profile, 'Consumer credit for car dealers');
    expect(none.relevance).toBe('none');
    expect(none.rationale).toMatch(/^\(mock\)/);
  });

  it('names the shared terms in the rationale so the mock output traces to the inputs', () => {
    const k = keywordRelevance(profile, 'FTC privacy enforcement against a SaaS company');
    expect(k.overlap).toEqual(expect.arrayContaining(['ftc', 'privacy', 'saas']));
    expect(k.rationale).toContain('privacy');
  });

  it('leadText keeps whole sentences where it can', () => {
    expect(leadText('First sentence is here. Second sentence follows and is long enough to clip it short.', 40)).toBe('First sentence is here.');
  });

  it('scoreWatchItems uses task watch, the fast tier, a closed JSON schema and a mock reply built from the items', async () => {
    const calls: ChatRequest[] = [];
    const mock = new MockProvider();
    const spy: LLMProvider = { name: 'mock', chat: async (req) => { calls.push(req); return mock.chat(req); } };
    setLLMForTesting(spy);
    const results = await scoreWatchItems({
      workspaceId: '00000000-0000-0000-0000-000000000001',
      userId: null,
      profile: { name: 'Privacy', description: profile },
      items: [
        { id: 'item-a', title: 'FTC privacy enforcement against SaaS', summary: 'Data protection order', content: '', feedName: 'FTC' },
        { id: 'item-b', title: 'Consumer credit for car dealers', summary: '', content: '', feedName: 'CFPB' },
      ],
    });
    expect(results).toEqual([
      expect.objectContaining({ id: 'item-a', relevance: 'high' }),
      expect.objectContaining({ id: 'item-b', relevance: 'none' }),
    ]);
    expect(results[0]!.rationale).toMatch(/^\(mock\)/);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.task).toBe('watch');
    expect(calls[0]!.tier).toBe('fast');
    expect(calls[0]!.jsonSchema).toBeDefined();
    expect(String(calls[0]!.messages[0]!.content)).toContain('<item id="item-a" source="FTC">');
  });

  it('ignores ids the model invents, maps bad labels to none and fills omitted items with none', async () => {
    const reply = {
      results: [
        { id: 'item-a', relevance: 'critical', rationale: 'Very important' },
        { id: 'made-up-id', relevance: 'high', rationale: 'Not in the batch' },
      ],
    };
    const provider: LLMProvider = {
      name: 'mock',
      chat: async (): Promise<ChatResponse> => ({
        content: [], text: JSON.stringify(reply), toolUses: [], stopReason: 'end_turn',
        usage: { inputTokens: 1, outputTokens: 1 }, model: 'test',
      }),
    };
    setLLMForTesting(provider);
    const results = await scoreWatchItems({
      workspaceId: '00000000-0000-0000-0000-000000000001',
      userId: null,
      profile: { name: 'P', description: 'anything' },
      items: [
        { id: 'item-a', title: 'a', summary: '', content: '', feedName: 'x' },
        { id: 'item-b', title: 'b', summary: '', content: '', feedName: 'x' },
      ],
    });
    expect(results.map((r) => [r.id, r.relevance])).toEqual([['item-a', 'none'], ['item-b', 'none']]);
  });

  it('keeps every object in the watch score schema closed and fully required (structured outputs rule)', () => {
    assertClosed(WATCH_SCORE_SCHEMA);
  });
});

/** Structured outputs: every object is additionalProperties:false and lists all of its properties as required. */
export function assertClosed(node: unknown, path = 'root'): void {
  if (!node || typeof node !== 'object') return;
  const n = node as Record<string, unknown>;
  if (n.type === 'object' && n.properties) {
    expect(n.additionalProperties, `${path} must set additionalProperties:false`).toBe(false);
    expect([...(n.required as string[])].sort(), `${path} must require every property`).toEqual(Object.keys(n.properties as object).sort());
  }
  for (const [k, v] of Object.entries(n)) {
    if (v && typeof v === 'object') assertClosed(v, `${path}.${k}`);
  }
}

// Phase 11 — S1 (F4): DNS answers and redirect hops are checked, not just the hostname string.
describe('feed SSRF guard (safeFetch)', () => {
  const rss = () => new Response('<rss version="2.0"><channel></channel></rss>', { status: 200 });

  it('refuses a public-looking host whose DNS answer is private, before any request', async () => {
    const f = vi.fn(async () => rss());
    for (const addr of ['10.1.2.3', '169.254.169.254', '127.0.0.1', '::ffff:10.0.0.1', 'fd00::1', 'fe80::1']) {
      await expect(fetchWatchFeed('https://feeds.example.com/x.xml', f as unknown as typeof fetch, { resolve: async () => [addr] }), addr)
        .rejects.toThrow(/not allowed/);
    }
    expect(f).not.toHaveBeenCalled();
  });

  it('re-validates every redirect hop and refuses one to a private or metadata address', async () => {
    const hops: string[] = [];
    const f = vi.fn(async (url: string) => {
      hops.push(url);
      return new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data/' } });
    });
    await expect(fetchWatchFeed('https://feeds.example.com/x.xml', f as unknown as typeof fetch, PUBLIC_DNS)).rejects.toThrow(/not allowed/);
    expect(hops).toEqual(['https://feeds.example.com/x.xml']);

    const viaName = vi.fn(async (url: string) => (url.includes('internal-name')
      ? rss() : new Response(null, { status: 301, headers: { location: 'https://internal-name.example.com/feed' } })));
    const resolve = async (h: string) => (h.startsWith('internal-name') ? ['192.168.0.7'] : ['93.184.216.34']);
    await expect(fetchWatchFeed('https://feeds.example.com/x.xml', viaName as unknown as typeof fetch, { resolve })).rejects.toThrow(/not allowed/);
    expect(viaName).toHaveBeenCalledTimes(1);
  });

  it('follows safe redirects by hand and caps the number of hops', async () => {
    const ok = vi.fn(async (url: string) => (url.endsWith('/final')
      ? rss() : new Response(null, { status: 302, headers: { location: '/final' } })));
    await expect(fetchWatchFeed('https://feeds.example.com/x.xml', ok as unknown as typeof fetch, PUBLIC_DNS)).resolves.toContain('<rss');
    expect(ok).toHaveBeenCalledTimes(2);
    expect((ok.mock.calls[0]![1] as RequestInit).redirect).toBe('manual');

    let n = 0;
    const loop = vi.fn(async () => new Response(null, { status: 302, headers: { location: `/hop${++n}` } }));
    await expect(fetchWatchFeed('https://feeds.example.com/x.xml', loop as unknown as typeof fetch, PUBLIC_DNS)).rejects.toThrow(/Too many redirects/);
    expect(loop).toHaveBeenCalledTimes(6);
  });

  it('refuses IP literals in any notation and IPv6 private ranges at save time', () => {
    for (const bad of ['https://2130706433/f', 'https://0x7f.1/f', 'https://[::ffff:127.0.0.1]/f', 'https://[fd12::1]/f', 'https://[fe80::1]/f', 'https://100.64.0.1/f']) {
      expect(() => assertWatchFeedUrl(bad), bad).toThrow();
    }
  });
});
