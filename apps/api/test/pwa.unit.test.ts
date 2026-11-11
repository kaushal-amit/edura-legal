/**
 * Unit tests for the Phase 3 mobile PWA pieces that need no database: the web app manifest, the service
 * worker's caching policy (run in a sandbox with stubbed caches and fetch), the mobile navigation rules,
 * and the scan image sizing. The web modules are pure TypeScript and are imported directly.
 */
import { existsSync, readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import manifest from '../../web/src/app/manifest.ts';
import { isMobileNavActive, mobileNav } from '../../web/src/components/pwa/mobile-nav.ts';
import { scanTargetSize } from '../../web/src/components/pwa/scan-images.ts';

const WEB = new URL('../../web/', import.meta.url);
const ORIGIN = 'https://edura.test';

describe('web app manifest', () => {
  const m = manifest();

  it('is an installable standalone app that starts at the root', () => {
    expect(m.name).toBe('Edura Legal');
    expect(m.short_name).toBe('Edura');
    expect(m.start_url).toBe('/');
    expect(m.display).toBe('standalone');
    expect(m.theme_color).toBe('#0f766e');
    expect(m.background_color).toBe('#f7f8fa');
  });

  it('declares 192 and 512 icons and a maskable icon, each present in public/', () => {
    const icons = m.icons ?? [];
    expect(icons.map((i) => i.sizes)).toEqual(['192x192', '512x512', '512x512']);
    expect(icons.some((i) => i.purpose === 'maskable')).toBe(true);
    for (const icon of icons) {
      expect(icon.type).toBe('image/png');
      const file = new URL('public' + icon.src, WEB);
      expect(existsSync(file)).toBe(true);
      const head = readFileSync(file).subarray(0, 8);
      expect(head.toString('hex')).toBe('89504e470d0a1a0a');
    }
  });
});

interface SwHarness {
  listeners: Record<string, (event: Record<string, unknown>) => void>;
  api: {
    classify(req: { method: string; url: string; mode: string; accept: string }, origin: string): string;
    storable(res: unknown): boolean;
    PRECACHE: string[];
    CACHE: string;
  };
  caches: { keys: ReturnType<typeof vi.fn>; delete: ReturnType<typeof vi.fn>; match: ReturnType<typeof vi.fn>; open: ReturnType<typeof vi.fn> };
  fetch: ReturnType<typeof vi.fn>;
  self: { skipWaiting: ReturnType<typeof vi.fn> };
}

/** Evaluates public/sw.js with stubbed globals. Nothing touches the network. */
function loadServiceWorker(): SwHarness {
  const source = readFileSync(new URL('public/sw.js', WEB), 'utf8');
  const listeners: SwHarness['listeners'] = {};
  const cacheStub = {
    keys: vi.fn(async () => [] as string[]),
    delete: vi.fn(async () => true),
    match: vi.fn(async () => undefined as unknown),
    open: vi.fn(async () => ({ put: vi.fn(async () => undefined), match: vi.fn(async () => undefined) })),
  };
  const fetchStub = vi.fn(async () => { throw new Error('offline'); });
  const self = {
    location: { origin: ORIGIN },
    addEventListener: (type: string, fn: (e: Record<string, unknown>) => void) => { listeners[type] = fn; },
    skipWaiting: vi.fn(),
    clients: { claim: vi.fn(async () => undefined) },
  } as unknown as Record<string, unknown>;
  const sandbox = { self, caches: cacheStub, fetch: fetchStub, URL, Response, console };
  runInNewContext(source, sandbox);
  return {
    listeners,
    api: (self as unknown as { eduraSw: SwHarness['api'] }).eduraSw,
    caches: cacheStub,
    fetch: fetchStub,
    self: self as unknown as SwHarness['self'],
  };
}

const req = (url: string, extra: Partial<{ method: string; mode: string; accept: string }> = {}) => ({
  method: 'GET', url, mode: 'cors', accept: '*/*', ...extra,
});

describe('service worker caching policy', () => {
  const sw = loadServiceWorker();

  it('never caches the API, cross-origin requests, or writes', () => {
    expect(sw.api.classify(req(`${ORIGIN}/api/threads`), ORIGIN)).toBe('bypass');
    expect(sw.api.classify(req(`${ORIGIN}/api`), ORIGIN)).toBe('bypass');
    expect(sw.api.classify(req(`${ORIGIN}/api/scans`, { method: 'POST' }), ORIGIN)).toBe('bypass');
    expect(sw.api.classify(req(`${ORIGIN}/api/files/1`, { mode: 'navigate', accept: 'text/html' }), ORIGIN)).toBe('bypass');
    expect(sw.api.classify(req('https://other.example/x.js'), ORIGIN)).toBe('bypass');
    expect(sw.api.classify(req(`${ORIGIN}/_next/image?url=x`), ORIGIN)).toBe('bypass');
  });

  it('serves hashed Next assets, icons and the offline page cache-first', () => {
    expect(sw.api.classify(req(`${ORIGIN}/_next/static/chunks/app.js`), ORIGIN)).toBe('static');
    expect(sw.api.classify(req(`${ORIGIN}/icons/icon-192.png`), ORIGIN)).toBe('static');
    expect(sw.api.classify(req(`${ORIGIN}/offline`, { mode: 'navigate', accept: 'text/html' }), ORIGIN)).toBe('static');
    expect(sw.api.classify(req(`${ORIGIN}/manifest.webmanifest`), ORIGIN)).toBe('static');
  });

  it('treats every page navigation as network-only, so signed-in HTML is never stored', () => {
    expect(sw.api.classify(req(`${ORIGIN}/t/abc`, { mode: 'navigate', accept: 'text/html' }), ORIGIN)).toBe('navigate');
    expect(sw.api.classify(req(`${ORIGIN}/vault/p1`, { accept: 'text/html,application/xhtml+xml' }), ORIGIN)).toBe('navigate');
    expect(sw.api.classify(req(`${ORIGIN}/scan`, { mode: 'navigate' }), ORIGIN)).toBe('navigate');
  });

  it('refuses to store private, no-store, cookie-setting, opaque or failed responses', () => {
    const ok = (headers: Record<string, string> = {}, type = 'basic', status = 200) => ({
      ok: status >= 200 && status < 300, status, type, headers: { get: (k: string) => headers[k.toLowerCase()] ?? null },
    });
    expect(sw.api.storable(ok())).toBe(true);
    expect(sw.api.storable(ok({}, 'opaque'))).toBe(false);
    expect(sw.api.storable(ok({}, 'basic', 500))).toBe(false);
    expect(sw.api.storable(ok({ 'cache-control': 'private, no-cache' }))).toBe(false);
    expect(sw.api.storable(ok({ 'cache-control': 'no-store' }))).toBe(false);
    expect(sw.api.storable(ok({ 'set-cookie': 'edura_session=x' }))).toBe(false);
  });

  it('precaches only public offline assets, never pages or API routes', () => {
    for (const path of sw.api.PRECACHE) {
      expect(path.startsWith('/api')).toBe(false);
      expect(path).not.toBe('/');
    }
    expect(sw.api.PRECACHE).toContain('/offline');
  });

  it('answers a failed navigation with the cached offline page, and leaves API calls to the browser', () => {
    const cachedOffline = { status: 200, offline: true };
    sw.caches.match.mockResolvedValueOnce(cachedOffline);
    const respondWith = vi.fn();
    sw.listeners.fetch!({
      request: { method: 'GET', url: `${ORIGIN}/t/abc`, mode: 'navigate', headers: { get: () => 'text/html' } },
      respondWith,
    });
    expect(respondWith).toHaveBeenCalledTimes(1);
    return (respondWith.mock.calls[0]![0] as Promise<unknown>).then((res) => {
      expect(res).toBe(cachedOffline);
      expect(sw.caches.match).toHaveBeenCalledWith('/offline');
    });
  });

  it('does not intercept API requests at all', () => {
    const respondWith = vi.fn();
    sw.listeners.fetch!({
      request: { method: 'GET', url: `${ORIGIN}/api/threads`, mode: 'cors', headers: { get: () => 'application/json' } },
      respondWith,
    });
    expect(respondWith).not.toHaveBeenCalled();
  });

  it('deletes only older versions of its own cache on activate', async () => {
    sw.caches.keys.mockResolvedValueOnce(['edura-static-v0', `edura-static-${sw.api.CACHE.slice('edura-static-'.length)}`, 'unrelated-cache']);
    let pending: Promise<unknown> = Promise.resolve();
    sw.listeners.activate!({ waitUntil: (p: Promise<unknown>) => { pending = p; } });
    await pending;
    expect(sw.caches.delete).toHaveBeenCalledTimes(1);
    expect(sw.caches.delete).toHaveBeenCalledWith('edura-static-v0');
  });

  it('takes over only when the page asks (SKIP_WAITING)', () => {
    sw.listeners.message!({ data: { type: 'SKIP_WAITING' } });
    expect(sw.self.skipWaiting).toHaveBeenCalledTimes(1);
    sw.listeners.message!({ data: { type: 'OTHER' } });
    expect(sw.self.skipWaiting).toHaveBeenCalledTimes(1);
  });
});

describe('mobile navigation rules', () => {
  const tabKeys = (role: Parameters<typeof mobileNav>[0]) => mobileNav(role).tabs.map((t) => t.key);
  const moreKeys = (role: Parameters<typeof mobileNav>[0]) => mobileNav(role).more.map((t) => t.key);

  it('gives members Assist, Vault, Matters and Scan, with the rest under More', () => {
    expect(tabKeys('member')).toEqual(['assist', 'vault', 'matters', 'scan']);
    expect(moreKeys('member')).toEqual(expect.arrayContaining(['workflows', 'contracts', 'settings']));
    expect(moreKeys('member')).not.toContain('insights');
  });

  it('shows insights under More only to admins and owners', () => {
    expect(moreKeys('admin')).toContain('insights');
    expect(moreKeys('owner')).toContain('insights');
  });

  it('never offers Scan to viewers, who are read-only', () => {
    expect(tabKeys('viewer')).toEqual(['assist', 'vault', 'matters']);
    expect(moreKeys('viewer')).not.toContain('scan');
  });

  it('shows guests only the guest-enabled areas', () => {
    expect(tabKeys('guest')).toEqual(['matters', 'spaces']);
    expect(mobileNav('guest').tabs.concat(mobileNav('guest').more).map((t) => t.key)).not.toContain('assist');
    expect(moreKeys('guest')).toEqual(['settings']);
  });

  it('never lists an item twice and always keeps Settings reachable', () => {
    for (const role of ['owner', 'admin', 'member', 'viewer', 'guest'] as const) {
      const all = [...tabKeys(role), ...moreKeys(role)];
      expect(new Set(all).size).toBe(all.length);
      expect(all).toContain('settings');
    }
  });

  it('marks Assist active for thread pages and matches sections by path segment', () => {
    const item = (key: string) => mobileNav('owner').tabs.concat(mobileNav('owner').more).find((t) => t.key === key)!;
    expect(isMobileNavActive(item('assist'), '/t/abc')).toBe(true);
    expect(isMobileNavActive(item('assist'), '/')).toBe(true);
    expect(isMobileNavActive(item('assist'), '/vault/p1')).toBe(false);
    expect(isMobileNavActive(item('vault'), '/vault/p1')).toBe(true);
    expect(isMobileNavActive(item('vault'), '/vaultish')).toBe(false);
  });
});

describe('scan image sizing', () => {
  it('scales the longest side to 2000px and keeps the aspect ratio', () => {
    expect(scanTargetSize(4032, 3024)).toEqual({ width: 2000, height: 1500 });
    expect(scanTargetSize(3000, 4000)).toEqual({ width: 1500, height: 2000 });
  });

  it('never enlarges a small image and handles empty input', () => {
    expect(scanTargetSize(800, 600)).toEqual({ width: 800, height: 600 });
    expect(scanTargetSize(0, 0)).toEqual({ width: 1, height: 1 });
  });
});
