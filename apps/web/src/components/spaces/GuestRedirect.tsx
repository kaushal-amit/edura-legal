'use client';
import { useEffect } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useMe } from '@/lib/hooks';

/**
 * Guests (external collaborators) land on /spaces. Render this on pages a guest should not stay on
 * (e.g. the Assist home `/`): it redirects when `me.role === 'guest'`.
 */
export function GuestRedirect({ to = '/spaces' }: { to?: string }) {
  const me = useMe();
  const router = useRouter();
  const pathname = usePathname();
  useEffect(() => {
    if (me.data?.role === 'guest' && pathname !== to) router.replace(to);
  }, [me.data?.role, pathname, router, to]);
  return null;
}
