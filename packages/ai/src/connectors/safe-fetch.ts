// Phase 11 — S1 (review finding F4): one SSRF-safe fetch for every user-supplied URL the servers fetch
// (watch feeds, webhook deliveries, OIDC discovery and keys). Built on the connector guard in ./ssrf.ts:
//
//  - every URL (the first and each redirect hop) goes through assertSafeConnectorUrl: scheme, no credentials,
//    DNS resolved, and every address must be public (IPv4 and IPv6, IPv4-mapped / NAT64 forms, loopback only in
//    development);
//  - the socket connects through pinnedLookup, which re-checks the addresses at connect time, so a name that
//    rebinds to a private address between the check and the connect cannot be reached;
//  - redirects are followed by hand (redirect: 'manual'), at most `maxRedirects` hops, each one re-validated;
//    Authorization and Cookie headers are dropped when a redirect leaves the origin;
//  - one timeout covers connect, every hop and reading the body, which is capped at `maxBytes`.
import { Agent, fetch as undiciFetch, type RequestInit as UndiciRequestInit } from 'undici';
import { ConnectorUrlError, assertSafeConnectorUrl, pinnedLookup, type SafeUrlOptions } from './ssrf.js';

export const SAFE_FETCH_TIMEOUT_MS = 15_000;
export const SAFE_FETCH_MAX_BYTES = 5 * 1024 * 1024;
export const SAFE_FETCH_MAX_REDIRECTS = 5;

export interface SafeFetchOptions extends SafeUrlOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  /** Overall budget (connect, redirects and body). Default 15 s. */
  timeoutMs?: number;
  /** Largest body read; larger responses fail (or are cut, with overflow 'truncate'). Default 5 MB. */
  maxBytes?: number;
  overflow?: 'error' | 'truncate';
  /** Redirect hops followed (each re-validated). 0 = a redirect is returned as is. Default 5. */
  maxRedirects?: number;
  /** Only https:// targets (http:// is otherwise accepted for loopback in development, as for connectors). */
  httpsOnly?: boolean;
  signal?: AbortSignal;
  /** Tests: replaces the network call (the URL checks still run). */
  fetchImpl?: typeof fetch;
  /** Label used in error messages ("Feed", "Webhook", …). */
  label?: string;
}

export interface SafeFetchResult {
  status: number;
  statusText: string;
  headers: Headers;
  /** The URL that produced the response (after redirects). */
  url: string;
  redirects: number;
  body: Uint8Array;
  text(): string;
  json<T = unknown>(): T;
}

/** Thrown for refused targets (also for each refused redirect hop). Extends the connector error for callers that check it. */
export class UnsafeUrlError extends ConnectorUrlError {
  constructor(message: string) {
    super(message);
    this.name = 'UnsafeUrlError';
  }
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

async function checkUrl(raw: string, opts: SafeFetchOptions): Promise<URL> {
  let url: URL;
  try {
    url = await assertSafeConnectorUrl(raw, { allowLocalhost: opts.allowLocalhost, resolve: opts.resolve });
  } catch (err) {
    const msg = (err as Error).message.replace(/^Connectors /, `${opts.label ?? 'Requests'} `);
    throw new UnsafeUrlError(msg);
  }
  if (opts.httpsOnly && url.protocol !== 'https:') throw new UnsafeUrlError('Only https:// URLs are allowed');
  return url;
}

async function readCapped(res: Response, max: number, signal: AbortSignal, truncate = false): Promise<Uint8Array> {
  const declared = Number(res.headers.get('content-length') ?? 0);
  if (declared > max && !truncate) {
    await res.body?.cancel().catch(() => undefined);
    throw new Error(`Response is too large (over ${max} bytes)`);
  }
  if (!res.body) return new Uint8Array(0);
  const reader = res.body.getReader();
  const onAbort = (): void => { void reader.cancel().catch(() => undefined); };
  signal.addEventListener('abort', onAbort, { once: true });
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      if (signal.aborted) throw new Error('aborted');
      const { done, value } = await reader.read();
      if (done) break;
      if (total + value.byteLength > max) {
        await reader.cancel().catch(() => undefined);
        if (!truncate) throw new Error(`Response is too large (over ${max} bytes)`);
        chunks.push(value.subarray(0, max - total));
        total = max;
        break;
      }
      total += value.byteLength;
      chunks.push(value);
    }
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.byteLength; }
  return out;
}

/**
 * Fetches a user-supplied URL with the SSRF rules above. Resolves with the final response (any status; callers
 * decide what a non-2xx means). Rejects with UnsafeUrlError for refused targets, and with a plain Error for
 * timeouts, oversized bodies, too many redirects and network failures.
 */
export async function safeFetch(raw: string, opts: SafeFetchOptions = {}): Promise<SafeFetchResult> {
  const timeoutMs = opts.timeoutMs ?? SAFE_FETCH_TIMEOUT_MS;
  const maxRedirects = opts.maxRedirects ?? SAFE_FETCH_MAX_REDIRECTS;
  const maxBytes = opts.maxBytes ?? SAFE_FETCH_MAX_BYTES;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const onOuter = (): void => ctrl.abort();
  opts.signal?.addEventListener('abort', onOuter, { once: true });
  const dispatcher = opts.fetchImpl ? null : new Agent({
    connect: { lookup: pinnedLookup({ allowLocalhost: opts.allowLocalhost, resolve: opts.resolve }) as never },
    connections: 2,
  });
  let method = (opts.method ?? 'GET').toUpperCase();
  let body = opts.body;
  let headers: Record<string, string> = { ...(opts.headers ?? {}) };
  let current = await checkUrl(raw, opts).catch((err) => { cleanup(); throw err; });
  let hops = 0;

  function cleanup(): void {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onOuter);
    void dispatcher?.close().catch(() => undefined);
  }

  try {
    for (;;) {
      const init = { method, headers, body, redirect: 'manual', signal: ctrl.signal } as RequestInit;
      const res = opts.fetchImpl
        ? await opts.fetchImpl(current.href, init)
        : await undiciFetch(current.href, { ...(init as UndiciRequestInit), dispatcher: dispatcher! }) as unknown as Response;
      const location = res.headers.get('location');
      if (REDIRECT_STATUSES.has(res.status) && location && maxRedirects > 0) {
        await res.body?.cancel().catch(() => undefined);
        if (++hops > maxRedirects) throw new Error(`Too many redirects (more than ${maxRedirects})`);
        let next: URL;
        try { next = new URL(location, current); } catch { throw new UnsafeUrlError('Redirect to an invalid URL'); }
        const checked = await checkUrl(next.href, opts);
        if (checked.origin !== current.origin) {
          const kept: Record<string, string> = {};
          for (const [k, v] of Object.entries(headers)) if (!/^(authorization|cookie|proxy-authorization)$/i.test(k)) kept[k] = v;
          headers = kept;
        }
        if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === 'POST')) {
          method = 'GET';
          body = undefined;
          const kept: Record<string, string> = {};
          for (const [k, v] of Object.entries(headers)) if (!/^content-(type|length)$/i.test(k)) kept[k] = v;
          headers = kept;
        }
        current = checked;
        continue;
      }
      const bytes = await readCapped(res, maxBytes, ctrl.signal, opts.overflow === 'truncate');
      return {
        status: res.status,
        statusText: res.statusText,
        headers: res.headers,
        url: current.href,
        redirects: hops,
        body: bytes,
        text: () => new TextDecoder().decode(bytes),
        json: <T>() => JSON.parse(new TextDecoder().decode(bytes)) as T,
      };
    }
  } catch (err) {
    if (err instanceof UnsafeUrlError) throw err;
    if (ctrl.signal.aborted && !opts.signal?.aborted) throw new Error(`Timed out after ${Math.round(timeoutMs / 1000)}s`);
    throw err;
  } finally {
    cleanup();
  }
}

/** Validates a user-supplied URL for later fetching (DNS resolved, public addresses only). */
export async function assertSafeFetchUrl(raw: string, opts: Pick<SafeFetchOptions, 'allowLocalhost' | 'resolve' | 'httpsOnly' | 'label'> = {}): Promise<URL> {
  return checkUrl(raw, opts);
}
