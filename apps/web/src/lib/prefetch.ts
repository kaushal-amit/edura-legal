'use client';
// Intent prefetch: warm a page's code and first data before the click lands.
//
//   const pf = usePrefetchRoute();
//   <Link href={href} {...pf.intent(href)}>…</Link>       // or <PrefetchLink href={href}>…</PrefetchLink>
//   <TableRow onClick={() => router.push(href)} {...pf.intent(href)}>
//
// Hover or focus (after ~80 ms, so passing the pointer over a list does nothing) calls router.prefetch(href), which
// loads the route's full RSC payload and, through it, the page's JS chunks, plus the page's first query from
// lib/route-queries.ts. Pointer-down starts both at once (no debounce): the request runs while the click completes and
// the route chunk loads. Each href is prefetched at most once a minute; the data prefetch also respects staleTime.
// useIdleRoutePrefetch(hrefs) loads route code only (no data) for the primary navigation while the browser is idle.
import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { useMe } from './hooks';
import { prefetchRouteData } from './route-queries';

const ONCE_PER_MS = 60_000;
const HOVER_DELAY_MS = 80;
/** href → last time its route code was prefetched (module-wide, shared by every link). */
const codePrefetched = new Map<string, number>();
/** href → last time its data was prefetched on hover/focus. */
const dataPrefetched = new Map<string, number>();

function due(map: Map<string, number>, href: string, now = Date.now()): boolean {
  const last = map.get(href);
  if (last !== undefined && now - last < ONCE_PER_MS) return false;
  map.set(href, now);
  return true;
}

/** Only same-origin app paths are prefetched (not /api downloads, external links or hashes). */
function prefetchable(href: string): boolean {
  return href.startsWith('/') && !href.startsWith('//') && !href.startsWith('/api/');
}

export interface IntentHandlers {
  onPointerEnter: (e: React.PointerEvent) => void;
  onPointerLeave: () => void;
  onPointerDown: (e: React.PointerEvent) => void;
  onFocus: () => void;
}

export function usePrefetchRoute() {
  const router = useRouter();
  const qc = useQueryClient();
  const role = useMe().data?.role;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  /** Prefetch code and data now. `force` skips the once-a-minute limit for the data (staleTime still applies). */
  const prefetch = useCallback((href: string, force = false) => {
    if (!prefetchable(href)) return;
    if (due(codePrefetched, href)) router.prefetch(href);
    if (due(dataPrefetched, href) || force) void prefetchRouteData(qc, href, { role });
  }, [router, qc, role]);

  const intent = useCallback((href: string): IntentHandlers => ({
    onPointerEnter: (e) => {
      if (e.pointerType === 'touch') return; // touch has no hover; pointer-down covers it
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => { timer.current = null; prefetch(href); }, HOVER_DELAY_MS);
    },
    onPointerLeave: () => { if (timer.current) { clearTimeout(timer.current); timer.current = null; } },
    onPointerDown: (e) => { if (e.button === 0) prefetch(href, true); },
    onFocus: () => prefetch(href),
  }), [prefetch]);

  return useMemo(() => ({ prefetch, intent }), [prefetch, intent]);
}

type IdleHandle = number;
const ric: (cb: () => void) => IdleHandle = (cb) =>
  typeof window !== 'undefined' && 'requestIdleCallback' in window
    ? window.requestIdleCallback(cb, { timeout: 4000 })
    : (setTimeout(cb, 300) as unknown as number);
const cic = (h: IdleHandle) => {
  if (typeof window !== 'undefined' && 'cancelIdleCallback' in window) window.cancelIdleCallback(h);
  else clearTimeout(h);
};

/**
 * Load the route code (not data) for these hrefs, one per idle period, after the page has settled. Skipped on
 * metered or slow connections (Save-Data, 2G). Pass a stable key (for example hrefs.join()) as the dependency.
 */
export function useIdleRoutePrefetch(hrefs: readonly string[]) {
  const router = useRouter();
  const key = hrefs.join('|');
  useEffect(() => {
    const conn = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
    if (conn?.saveData || /(^|-)2g$/.test(conn?.effectiveType ?? '')) return;
    const queue = key ? key.split('|').filter(prefetchable) : [];
    let handle: IdleHandle | null = null;
    let cancelled = false;
    const next = () => {
      handle = null;
      if (cancelled) return;
      const href = queue.shift();
      if (href === undefined) return;
      if (due(codePrefetched, href)) router.prefetch(href);
      handle = ric(next);
    };
    // Give the current page's own requests a head start before starting.
    const start = setTimeout(() => { handle = ric(next); }, 1200);
    return () => { cancelled = true; clearTimeout(start); if (handle !== null) cic(handle); };
  }, [key, router]);
}
