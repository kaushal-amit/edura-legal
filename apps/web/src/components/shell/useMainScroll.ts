'use client';
// Scroll position of the shell's <main> scroller. The browser and Next.js restore window scroll only, and pages scroll
// inside <main>, so this does it for <main>: a new page (link, router.push) starts at the top; Back/Forward returns
// to where that page was left. A query-string change on the same page (tabs, filters with { scroll: false }) keeps
// the position. Positions are kept in memory per URL (the 50 most recent).
import { useEffect, useLayoutEffect, useRef } from 'react';
import { usePathname } from 'next/navigation';

const positions = new Map<string, number>();
const urlKey = () => location.pathname + location.search;

// Back/Forward flag. Next.js renders the restored page inside its own popstate listener, so ours must run first: a
// capture listener registered at load fires before the router's (bubble) listener on window.
// It expires after a second, so a popstate that does not change the page (same path) cannot leak into a later click.
let poppedAt = -Infinity;
if (typeof window !== 'undefined') window.addEventListener('popstate', () => { poppedAt = performance.now(); }, { capture: true });

// useLayoutEffect warns during server rendering; the shell is a client component but is still pre-rendered.
const useIsoLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

/** `ready`: whether <main> is mounted yet (the shell shows a skeleton until the session loads). */
export function useMainScroll(ref: React.RefObject<HTMLElement | null>, ready: boolean) {
  const pathname = usePathname();
  const first = useRef(true);

  // Record the position of the current URL as the person scrolls.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let frame = 0;
    const onScroll = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const key = urlKey();
        positions.delete(key); // re-insert so the most recent stay at the end
        positions.set(key, el.scrollTop);
        if (positions.size > 50) positions.delete(positions.keys().next().value as string);
      });
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      el.removeEventListener('scroll', onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [ref, ready]);

  // On a page change: Back/Forward restores, anything else starts at the top.
  useIsoLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (first.current) { first.current = false; return; } // a full load keeps the browser's behaviour
    const wasPop = performance.now() - poppedAt < 1000;
    poppedAt = -Infinity;
    if (!wasPop) { el.scrollTop = 0; return; }
    const target = positions.get(urlKey()) ?? 0;
    // The page may still be filling in (data from the cache renders at once; otherwise wait a little for height).
    let tries = 0;
    let frame = 0;
    const apply = () => {
      el.scrollTop = target;
      if (Math.abs(el.scrollTop - target) > 1 && tries++ < 30) frame = requestAnimationFrame(apply);
    };
    apply();
    const stop = () => { tries = Infinity; };
    el.addEventListener('wheel', stop, { passive: true, once: true });
    el.addEventListener('touchstart', stop, { passive: true, once: true });
    return () => { cancelAnimationFrame(frame); el.removeEventListener('wheel', stop); el.removeEventListener('touchstart', stop); };
  }, [pathname, ref, ready]);
}
