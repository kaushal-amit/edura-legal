'use client';
// Phase 6 — Multilingual (agent M). Keeps the locale cookie in step with the signed-in user's choice: when the
// profile locale (or the workspace default) differs from the cookie, the cookie is updated and the server
// components are refreshed so the new messages load. Mount once, inside the (app) layout.
import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { resolveLocale } from '@edura/shared';
import { useMe } from '@/lib/hooks';
import { readLocaleCookie, writeLocaleCookie } from './cookie';

export function LocaleSync() {
  const router = useRouter();
  const me = useMe();
  const userLocale = (me.data?.user as { locale?: string | null } | undefined)?.locale ?? null;
  const workspaceDefault = me.data?.settings?.defaultLocale ?? null;

  useEffect(() => {
    if (!me.data) return;
    const wanted = resolveLocale({ userLocale, workspaceDefault });
    if (readLocaleCookie() !== wanted) {
      writeLocaleCookie(wanted);
      router.refresh();
    }
  }, [me.data, userLocale, workspaceDefault, router]);

  return null;
}
