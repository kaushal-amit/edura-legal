'use client';
// Mount below-the-fold content (and so start its queries and code) only when it comes near the viewport.
//   <WhenVisible minHeight={320}><HeavyPanel /></WhenVisible>
// Until then a plain block of `minHeight` holds the place (no shimmer: nothing is loading yet). Once shown, it stays.
import { useEffect, useRef, useState } from 'react';

export function useInView<T extends Element>(rootMargin = '200px'): [React.RefObject<T | null>, boolean] {
  const ref = useRef<T>(null);
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || inView) return;
    if (typeof IntersectionObserver === 'undefined') { setInView(true); return; }
    // Pages scroll inside the shell's <main>; observing against it lets rootMargin reach below its visible edge.
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) { setInView(true); io.disconnect(); }
    }, { root: el.closest('main'), rootMargin });
    io.observe(el);
    return () => io.disconnect();
  }, [inView, rootMargin]);
  return [ref, inView];
}

export function WhenVisible({ children, minHeight, className, rootMargin }: {
  children: React.ReactNode; minHeight: number; className?: string; rootMargin?: string;
}) {
  const [ref, inView] = useInView<HTMLDivElement>(rootMargin);
  if (inView) return <>{children}</>;
  return <div ref={ref} className={className} style={{ minHeight }} aria-hidden />;
}
