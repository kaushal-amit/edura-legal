'use client';
// A next/link that prefetches its page's code and first query on hover, focus and pointer-down (lib/prefetch.ts).
import { forwardRef } from 'react';
import Link from 'next/link';
import { usePrefetchRoute } from '@/lib/prefetch';

type LinkProps = React.ComponentProps<typeof Link>;

export const PrefetchLink = forwardRef<HTMLAnchorElement, LinkProps & { href: string }>(function PrefetchLink(
  { href, onPointerEnter, onPointerLeave, onPointerDown, onFocus, ...rest },
  ref,
) {
  const { intent } = usePrefetchRoute();
  const h = intent(href);
  return (
    <Link
      ref={ref}
      href={href}
      onPointerEnter={(e) => { h.onPointerEnter(e); onPointerEnter?.(e); }}
      onPointerLeave={(e) => { h.onPointerLeave(); onPointerLeave?.(e); }}
      onPointerDown={(e) => { h.onPointerDown(e); onPointerDown?.(e); }}
      onFocus={(e) => { h.onFocus(); onFocus?.(e); }}
      {...rest}
    />
  );
});
