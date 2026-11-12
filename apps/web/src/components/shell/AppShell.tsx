'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { usePathname } from 'next/navigation';
import { FlaskConical, Menu as MenuIcon, SquarePen } from 'lucide-react';
import { useMe, useStoredFlag } from '@/lib/hooks';
import { Button, Skeleton } from '@/components/ui';
import { useFocusTrap } from '@/components/pwa/useFocusTrap';
import { NotificationsBell } from './NotificationsBell';
import { Sidebar } from './Sidebar';
import { AccentTheme, WorkspaceNotice } from './WorkspaceExperience';
import { CommandPalette } from '@/components/search/CommandPalette';
import { EmailTransportBanner } from '@/components/settings/EmailPrefsSection';

export function AppShell({ children }: { children: React.ReactNode }) {
  const t = useTranslations('shell');
  const me = useMe();
  const pathname = usePathname();
  const [collapsed, setCollapsed] = useStoredFlag('edura-rail-collapsed');
  const [mobileOpen, setMobileOpen] = useState(false);
  const drawerRef = useFocusTrap<HTMLDivElement>(mobileOpen);

  useEffect(() => setMobileOpen(false), [pathname]);
  useEffect(() => {
    if (!mobileOpen) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setMobileOpen(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mobileOpen]);

  if (me.isLoading) return <ShellSkeleton />;
  if (!me.data) {
    // A 401 already redirects to /login inside the API client; anything else is a real failure.
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
        <div className="font-display text-xl">{t('appUnreachable')}</div>
        <p className="max-w-sm text-sm text-fg-muted">{me.error?.status === 401 ? t('redirectingSignIn') : t('serverNoResponse')}</p>
        {me.error?.status !== 401 && <Button variant="outline" onClick={() => me.refetch()}>{t('retry')}</Button>}
      </div>
    );
  }

  return (
    <div className="flex h-full">
      <div className="hidden h-full md:block">
        <Sidebar me={me.data} collapsed={collapsed} onToggle={() => setCollapsed(!collapsed)} />
      </div>

      {mobileOpen && (
        <div className="fixed inset-0 z-40 md:hidden" role="dialog" aria-modal="true" aria-label={t('navigation')}>
          <div className="absolute inset-0 bg-black/40" onClick={() => setMobileOpen(false)} />
          <div ref={drawerRef} className="absolute inset-y-0 left-0 shadow-pop">
            <Sidebar me={me.data} collapsed={false} onNavigate={() => setMobileOpen(false)} />
          </div>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-12 shrink-0 items-center justify-between border-b border-border bg-surface px-2 md:hidden">
          <Button variant="ghost" size="icon" aria-label={t('openNavigation')} onClick={() => setMobileOpen(true)}>
            <MenuIcon className="h-4 w-4" />
          </Button>
          <Link href="/" className="font-display text-lg">Edura</Link>
          <div className="flex items-center gap-1">
            <NotificationsBell />
            <Link href="/" aria-label={t('newThread')} className="flex h-8 w-8 items-center justify-center rounded-md text-fg-muted hover:bg-surface-2 hover:text-fg">
              <SquarePen className="h-4 w-4" />
            </Link>
          </div>
        </header>
        {me.data.mockLlm && (
          <div role="status" className="flex shrink-0 items-center justify-center gap-2 border-b border-border bg-caution-soft px-4 py-1.5 text-center text-xs text-caution">
            <FlaskConical className="h-3.5 w-3.5 shrink-0" />
            <span>{t('demoMode')}{(me.data.role === 'owner' || me.data.role === 'admin') && ` ${t('demoModeAdmin')}`}</span>{/* Phase 8 — S */}
          </div>
        )}
        <WorkspaceNotice />
        <EmailTransportBanner />
        <AccentTheme />
        <main className="relative flex min-h-0 flex-1 flex-col overflow-y-auto">{children}</main>
      </div>
      <CommandPalette />
    </div>
  );
}

function ShellSkeleton() {
  const t = useTranslations('shell');
  return (
    <div className="flex h-full" aria-busy="true" aria-label={t('loadingWorkspace')}>
      <div className="hidden w-60 shrink-0 flex-col gap-3 border-r border-border bg-surface p-4 md:flex">
        <Skeleton className="h-6 w-20" />
        <Skeleton className="mt-2 h-9 w-full" />
        {[0, 1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-5 w-3/4" />)}
      </div>
      <div className="flex flex-1 flex-col items-center justify-center gap-4 px-6">
        <Skeleton className="h-8 w-72 max-w-full" />
        <Skeleton className="h-28 w-[640px] max-w-full" />
      </div>
    </div>
  );
}
