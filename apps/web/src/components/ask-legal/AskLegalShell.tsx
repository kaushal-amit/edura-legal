'use client';
// Phase 13 — L1: the frame of /ask. Workspace branding, the person's name and sign out; a way back into Edura for the
// legal team. Requester seats never see the app shell (Vault, Assist and the rest are closed to them).
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { LogOut } from 'lucide-react';
import { Button, Skeleton } from '@/components/ui';
import { api } from '@/lib/api';
import { useMe } from '@/lib/hooks';
import { AccentTheme, BrandMark } from '@/components/shell/WorkspaceExperience';

export function AskLegalShell({ children }: { children: React.ReactNode }) {
  const t = useTranslations('askLegal.app');
  const me = useMe();
  const signOut = async () => {
    let next = '/login';
    try {
      const r = await api.post<{ redirectUrl?: string } | undefined>('/auth/logout');
      if (r?.redirectUrl && /^https?:\/\//.test(r.redirectUrl)) next = r.redirectUrl;
    } catch { /* already signed out */ }
    window.location.assign(next);
  };
  const internal = me.data && me.data.role !== 'requester' && me.data.role !== 'guest';
  return (
    <div className="min-h-full bg-bg">
      <AccentTheme />
      <header className="sticky top-0 z-10 border-b border-border bg-surface/95 backdrop-blur supports-[backdrop-filter]:bg-surface/80">
        <div className="mx-auto flex h-14 max-w-3xl items-center justify-between gap-3 px-4">
          <div className="flex min-w-0 items-center gap-2">
            <BrandMark className="truncate font-display text-lg font-semibold" />
            <span className="hidden text-xs text-fg-subtle sm:inline">{t('brandSuffix')}</span>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {me.isLoading ? <Skeleton className="h-6 w-24" /> : me.data && (
              <>
                <span className="hidden max-w-[12rem] truncate text-xs text-fg-muted sm:inline">{me.data.user.name}</span>
                {internal && <Link href="/intake" className="rounded-md px-2 py-1 text-xs font-medium text-fg-muted hover:bg-surface-2 hover:text-fg">{t('openEdura')}</Link>}
                <Button variant="ghost" size="icon" aria-label={t('signOut')} onClick={() => void signOut()}><LogOut className="h-4 w-4" aria-hidden /></Button>
              </>
            )}
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-3xl px-4 pb-[calc(4rem+env(safe-area-inset-bottom))] pt-6 sm:pt-10">{children}</main>
    </div>
  );
}
