import { XMLParser } from 'fast-xml-parser';
import type { WatchFeedKind } from '@edura/shared';

// Phase 2 — Watch: feed fetching and parsing (RSS 2.0, Atom, RDF, Federal Register JSON, JSON Feed).

export interface WatchParsedItem {
  /** Stable identity within the feed (guid / id / document number / link). */
  guid: string;
  title: string;
  url: string;
  summary: string;
  content: string;
  publishedAt: Date | null;
}

export const WATCH_FETCH_TIMEOUT_MS = 15_000;
export const WATCH_MAX_BYTES = 5 * 1024 * 1024;
export const WATCH_MAX_ITEMS = 200;
const CONTENT_MAX = 20_000;

/** Descriptive User-Agent. SEC_USER_AGENT (operator contact) is appended when set. */
export function watchUserAgent(): string {
  const contact = process.env.SEC_USER_AGENT?.trim();
  return `EduraLegal-Watch/1.0 (legal horizon scanning; feed reader)${contact ? ` ${contact}` : ''}`;
}

const PRIVATE_V4 = [/^10\./, /^127\./, /^0\./, /^169\.254\./, /^192\.168\./, /^172\.(1[6-9]|2\d|3[01])\./];

/** Feeds are fetched by the worker, so only public https hosts are allowed (basic SSRF guard). */
export function assertWatchFeedUrl(raw: string): URL {
  let u: URL;
  try { u = new URL(raw); } catch { throw new Error('Invalid feed URL'); }
  if (u.protocol !== 'https:') throw new Error('Feed URLs must use https');
  const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!h || h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) {
    throw new Error('Feed host is not allowed');
  }
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h) && PRIVATE_V4.some((re) => re.test(h))) throw new Error('Feed host is not allowed');
  if (h.includes(':') && (h === '::1' || h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80'))) {
    throw new Error('Feed host is not allowed');
  }
  return u;
}

/** Fetch a feed body with a 15s timeout. Throws a readable Error on failure (callers store it in lastError). */
export async function fetchWatchFeed(url: string, fetchImpl: typeof fetch = fetch): Promise<string> {
  assertWatchFeedUrl(url);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), WATCH_FETCH_TIMEOUT_MS);
  try {
    const res = await fetchImpl(url, {
      headers: {
        'User-Agent': watchUserAgent(),
        Accept: 'application/rss+xml, application/atom+xml, application/xml;q=0.9, application/json;q=0.8, */*;q=0.5',
      },
      redirect: 'follow',
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const declared = Number(res.headers.get('content-length') ?? 0);
    if (declared > WATCH_MAX_BYTES) throw new Error('Feed is too large');
    const text = await res.text();
    if (text.length > WATCH_MAX_BYTES) throw new Error('Feed is too large');
    return text;
  } catch (err) {
    if (ctrl.signal.aborted) throw new Error(`Timed out after ${WATCH_FETCH_TIMEOUT_MS / 1000}s`);
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/** Plain text from feed HTML or entity-encoded text. */
export function feedHtmlToText(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_m, n: string) => safeCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, n: string) => safeCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"').replace(/&#39;|&#x27;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .replace(/[ \t\r\f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function safeCodePoint(n: number): string {
  try { return String.fromCodePoint(n); } catch { return ''; }
}

const text = (v: unknown): string => {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v.trim();
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) return text(v[0]);
  if (typeof v === 'object' && '#text' in (v as Record<string, unknown>)) return text((v as Record<string, unknown>)['#text']);
  return '';
};

const arr = <T>(v: T | T[] | undefined | null): T[] => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]);

function parseDate(v: string): Date | null {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

function clip(s: string, max = CONTENT_MAX): string {
  return s.length > max ? s.slice(0, max) : s;
}

function dedupe(items: WatchParsedItem[]): WatchParsedItem[] {
  const seen = new Set<string>();
  const out: WatchParsedItem[] = [];
  for (const it of items) {
    if (!it.guid || seen.has(it.guid)) continue;
    seen.add(it.guid);
    out.push(it);
    if (out.length >= WATCH_MAX_ITEMS) break;
  }
  return out;
}

function atomLink(links: unknown): string {
  const list = arr(links as Record<string, string> | Record<string, string>[]);
  const alt = list.find((l) => (l['@_rel'] ?? 'alternate') === 'alternate') ?? list[0];
  return alt ? String(alt['@_href'] ?? '').trim() : '';
}

function parseXml(body: string): WatchParsedItem[] {
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    removeNSPrefix: true,
    parseTagValue: false,
    parseAttributeValue: false,
    trimValues: true,
    processEntities: true,
  });
  const doc = parser.parse(body) as Record<string, any>;
  if (doc.rss) {
    const items = arr(doc.rss.channel?.item ?? doc.rss.item);
    return dedupe(items.map((it: any): WatchParsedItem => {
      const url = text(it.link) || text(it.guid);
      const guid = text(it.guid) || url || text(it.title);
      const summary = feedHtmlToText(text(it.description));
      const content = feedHtmlToText(text(it.encoded) || summary);
      return {
        guid, title: feedHtmlToText(text(it.title)), url,
        summary: clip(summary, 2000), content: clip(content),
        publishedAt: parseDate(text(it.pubDate) || text(it.date)),
      };
    }));
  }
  if (doc.feed) {
    const entries = arr(doc.feed.entry);
    return dedupe(entries.map((e: any): WatchParsedItem => {
      const url = atomLink(e.link);
      const guid = text(e.id) || url || text(e.title);
      const summary = feedHtmlToText(text(e.summary));
      const content = feedHtmlToText(text(e.content) || summary);
      return {
        guid, title: feedHtmlToText(text(e.title)), url,
        summary: clip(summary, 2000), content: clip(content),
        publishedAt: parseDate(text(e.published) || text(e.updated)),
      };
    }));
  }
  if (doc.RDF) {
    const items = arr(doc.RDF.item);
    return dedupe(items.map((it: any): WatchParsedItem => {
      const url = text(it.link);
      const summary = feedHtmlToText(text(it.description));
      return {
        guid: text(it['@_about']) || url || text(it.title), title: feedHtmlToText(text(it.title)), url,
        summary: clip(summary, 2000), content: clip(summary),
        publishedAt: parseDate(text(it.date)),
      };
    }));
  }
  throw new Error('Not an RSS, Atom or RDF feed');
}

/** Federal Register API: { results: [{ document_number, title, abstract, html_url, publication_date, agencies }] } */
function parseFederalRegister(json: Record<string, any>): WatchParsedItem[] {
  return dedupe(arr<any>(json.results).map((d): WatchParsedItem => {
    const agencies = arr<any>(d.agencies).map((a) => a?.name).filter(Boolean).join(', ');
    const kind = d.type ? `${String(d.type).charAt(0)}${String(d.type).slice(1).toLowerCase()}` : 'Document';
    const abstract = feedHtmlToText(String(d.abstract ?? ''));
    const url = String(d.html_url ?? '');
    const summary = `${kind}${agencies ? ` from ${agencies}` : ''}. ${abstract}`.trim();
    return {
      guid: String(d.document_number ?? url ?? d.title),
      title: String(d.title ?? '').trim(),
      url,
      summary: clip(summary, 2000),
      content: clip(abstract || summary),
      publishedAt: parseDate(String(d.publication_date ?? '')),
    };
  }));
}

/** JSON Feed 1.1: { items: [{ id, url, title, summary, content_text, content_html, date_published }] } */
function parseJsonFeed(json: Record<string, any>): WatchParsedItem[] {
  return dedupe(arr<any>(json.items).map((it): WatchParsedItem => {
    const url = String(it.url ?? it.external_url ?? '');
    const summary = feedHtmlToText(String(it.summary ?? ''));
    const content = feedHtmlToText(String(it.content_text ?? it.content_html ?? summary));
    return {
      guid: String(it.id ?? url ?? it.title ?? ''),
      title: String(it.title ?? '').trim(),
      url,
      summary: clip(summary, 2000),
      content: clip(content),
      publishedAt: parseDate(String(it.date_published ?? '')),
    };
  }));
}

/**
 * Parse a fetched body according to the feed kind. RSS and Atom are detected from the XML root,
 * so a mislabelled feed still parses. Throws when the body is not a recognised feed.
 */
export function parseWatchFeed(kind: WatchFeedKind, body: string): WatchParsedItem[] {
  const trimmed = body.trimStart();
  if (kind === 'federal_register' || kind === 'json' || trimmed.startsWith('{')) {
    let json: Record<string, any>;
    try { json = JSON.parse(trimmed) as Record<string, any>; } catch {
      throw new Error('Feed is not valid JSON');
    }
    if (Array.isArray(json.results)) return parseFederalRegister(json);
    if (Array.isArray(json.items)) return parseJsonFeed(json);
    throw new Error('JSON document is not a recognised feed');
  }
  if (!trimmed.startsWith('<')) {
    throw new Error('Response is not a feed (possibly an HTML page or a bot-check page)');
  }
  return parseXml(trimmed);
}
