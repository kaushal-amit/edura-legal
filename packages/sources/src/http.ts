import { convert } from 'html-to-text';

export const DEFAULT_TIMEOUT_MS = 10_000;

/** Per-host politeness: minimum spacing between request starts. */
const lastRequestAt = new Map<string, number>();
const MIN_INTERVAL_MS: Record<string, number> = {
  'efts.sec.gov': 150, // SEC asks for <= 10 req/s
  'www.sec.gov': 150,
  'www.courtlistener.com': 250,
  'www.ecfr.gov': 200,
  'www.legislation.gov.uk': 250,
  'publications.europa.eu': 250,
};

async function politeWait(url: string): Promise<void> {
  let host: string;
  try { host = new URL(url).host; } catch { return; }
  const gap = MIN_INTERVAL_MS[host] ?? 100;
  const now = Date.now();
  const last = lastRequestAt.get(host) ?? 0;
  const next = Math.max(now, last + gap);
  lastRequestAt.set(host, next);
  const wait = next - now;
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
}

export interface HttpOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
}

/** fetch with a hard timeout and polite per-host spacing. Throws on non-2xx. */
export async function httpFetch(url: string, opts: HttpOptions = {}): Promise<Response> {
  await politeWait(url);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: opts.method ?? 'GET',
      headers: opts.headers,
      body: opts.body,
      signal: ctrl.signal,
    });
    // 202 with empty body = CDN bot challenge (e.g. AWS WAF). Treat as failure.
    if (!res.ok || res.status === 202) throw new Error(`HTTP ${res.status} for ${url}`);
    return res;
  } finally {
    clearTimeout(timer);
  }
}

export async function getJson<T = unknown>(url: string, opts: HttpOptions = {}): Promise<T> {
  const res = await httpFetch(url, { ...opts, headers: { Accept: 'application/json', ...opts.headers } });
  return (await res.json()) as T;
}

export async function getText(url: string, opts: HttpOptions = {}): Promise<string> {
  const res = await httpFetch(url, opts);
  return res.text();
}

export function htmlToPlain(html: string): string {
  return convert(html, {
    wordwrap: false,
    selectors: [
      { selector: 'a', options: { ignoreHref: true } },
      { selector: 'img', format: 'skip' },
    ],
  }).replace(/\n{3,}/g, '\n\n').trim();
}

/** Strip simple highlight markup (<strong>, <em>, <mark>, spans) from API snippets. */
export function stripTags(s: string): string {
  return s
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Pick the passage of `text` that best matches the query terms (for long documents). */
export function bestPassage(text: string, query: string, size = 1200): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= size) return clean;
  const terms = queryTerms(query);
  const lower = clean.toLowerCase();
  // exact phrase first
  const phrase = query.replace(/["']/g, '').toLowerCase().trim();
  let at = phrase.length > 3 ? lower.indexOf(phrase) : -1;
  if (at < 0) {
    let bestScore = -1;
    const step = Math.floor(size / 2);
    for (let i = 0; i < lower.length; i += step) {
      const win = lower.slice(i, i + size);
      const score = terms.reduce((s, t) => s + (win.includes(t) ? 1 : 0), 0);
      if (score > bestScore) { bestScore = score; at = i; }
    }
  }
  const start = Math.max(0, at - Math.floor(size / 4));
  const out = clean.slice(start, start + size);
  return (start > 0 ? '…' : '') + out + (start + size < clean.length ? '…' : '');
}

const STOP = new Set(['the', 'and', 'for', 'with', 'that', 'this', 'from', 'what', 'are', 'was', 'which', 'under', 'into', 'about', 'does', 'have', 'has', 'any', 'all', 'how', 'when', 'who', 'its']);
export function queryTerms(query: string): string[] {
  return Array.from(new Set(
    query.toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, ' ').split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w)),
  ));
}

export function clampLimit(limit: number | undefined, def = 5, max = 20): number {
  const n = Math.floor(limit ?? def);
  return Math.min(Math.max(n, 1), max);
}

/** Log a source failure without throwing (sources must degrade to empty results). */
export function warn(source: string, err: unknown): void {
  if (process.env.NODE_ENV === 'test' && !process.env.SOURCES_DEBUG) return;
  const msg = err instanceof Error ? err.message : String(err);
  console.warn(`[sources:${source}] ${msg}`);
}
