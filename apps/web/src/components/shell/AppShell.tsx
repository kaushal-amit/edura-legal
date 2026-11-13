'use client';
// Phase 9: app shell. Sidebar (desktop rail or mobile sheet) + content column with a 48px top bar (page context on the
// left; status, notifications and help on the right). Workspace-wide states (demo mode, email transport) are compact
// status pills in the top bar instead of full-width banners.
import { useCallback, useEffect, useRef } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { usePathname, useRouter } from 'next/navigation';
import { ChevronRight, CircleHelp, FlaskConical, Menu as MenuIcon, SquarePen } from 'lucide-react';
import { useMe } from '@/lib/hooks';
import { TABLET_QUERY, useMediaQuery, useUiStore, useUiStoreHydration } from '@/lib/stores/ui';
import { cn } from '@/lib/utils';
import { Button, Popover, PopoverContent, PopoverTrigger, Sheet, SheetContent, Skeleton, Tooltip } from '@/components/ui';
import { NotificationsBell } from './NotificationsBell';
import { Sidebar } from './Sidebar';
import { AccentTheme, BrandMark, WorkspaceNotice } from './WorkspaceExperience';
import { pageContext } from './nav-config';
import { useMainScroll } from './useMainScroll';
import { EmailTransportBanner } from '@/components/settings/EmailPrefsSection';
import { VerifyEmailBanner } from '@/components/auth/VerifyEmailBanner';
import { BillingStatusPill } from '@/components/billing/BillingStatusPill'; // Phase 11 — B1
import { ActivationPill } from '@/components/activation/ActivationPill'; // Phase 13 — A1

// The search palette (cmdk + its queries) loads on first open, not with every page.
const CommandPalette = dynamic(() => import('@/components/search/CommandPalette').then((m) => m.CommandPalette), { ssr: false });
// Phase 11 — B1: the upgrade prompt opens when the plan refuses an action (its dialog code loads with it, not the shell).
const UpgradePromptHost = dynamic(() => import('@/components/billing/UpgradePrompt').then((m) => m.UpgradePromptHost), { ssr: false });

/** Ctrl/Cmd+K and the "open search" event open the palette; the palette component itself is loaded lazily. */
function useCommandShortcut() {
  const setOpen = useUiStore((s) => s.setCommandOpen);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setOpen(!useUiStore.getState().commandOpen); }
    };
    const onOpen = () => setOpen(true);
    window.addEventListener('keydown', onKey);
    window.addEventListener('edura:open-search', onOpen);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('edura:open-search', onOpen); };
  }, [setOpen]);
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const t = useTranslations('shell');
  const me = useMe();
  useUiStoreHydration();
  useCommandShortcut();
  const railCollapsed = useUiStore((s) => s.railCollapsed);
  const setRailCollapsed = useUiStore((s) => s.setRailCollapsed);
  const tabletExpanded = useUiStore((s) => s.tabletExpanded);
  const setTabletExpanded = useUiStore((s) => s.setTabletExpanded);
  const mobileOpen = useUiStore((s) => s.mobileNavOpen);
  const setMobileOpen = useUiStore((s) => s.setMobileNavOpen);
  const commandOpen = useUiStore((s) => s.commandOpen);
  const tablet = useMediaQuery(TABLET_QUERY);
  // Tablets (768–1279px) get the icon rail by default so content keeps its width; desktop follows the person's choice.
  const collapsed = tablet ? !tabletExpanded : railCollapsed;
  // Stable callbacks: the sidebar and its Recents list are not re-rendered by the shell for nothing.
  const toggleRail = useCallback(
    () => (tablet ? setTabletExpanded(!tabletExpanded) : setRailCollapsed(!railCollapsed)),
    [tablet, tabletExpanded, railCollapsed, setTabletExpanded, setRailCollapsed],
  );
  const closeMobileNav = useCallback(() => setMobileOpen(false), [setMobileOpen]);
  const mainRef = useRef<HTMLElement>(null);
  // Phase 13 — L1: requester seats (Ask Legal only) never get the legal team's app shell.
  const router = useRouter();
  const isRequester = me.data?.role === 'requester';
  useEffect(() => { if (isRequester) router.replace('/ask'); }, [isRequester, router]);


  if (me.isLoading) return <ShellSkeleton />;
  if (!me.data) {
    // A 401 already redirects to /login inside the API client; anything else is a real failure.
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
        <div className="font-display text-2xl">{t('appUnreachable')}</div>
        <p className="max-w-sm text-ui text-fg-muted">{me.error?.status === 401 ? t('redirectingSignIn') : t('serverNoResponse')}</p>
        {me.error?.status !== 401 && <Button variant="secondary" onClick={() => me.refetch()}>{t('retry')}</Button>}
      </div>
    );
  }
  if (isRequester) return <ShellSkeleton />;
  const canCreate = me.data.role !== 'viewer' && me.data.role !== 'guest';

  return (
    <div className="flex h-full bg-bg">
      <div className="hidden h-full md:block">
        <Sidebar me={me.data} collapsed={collapsed} onToggle={toggleRail} />
      </div>

      <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
        <SheetContent side="left" title={t('navigation')} hideHeader className="w-auto max-w-[85vw] border-r-0 md:hidden">
          <Sidebar me={me.data} collapsed={false} onNavigate={closeMobileNav} />
        </SheetContent>
      </Sheet>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-[var(--topbar-h)] shrink-0 items-center gap-2 border-b border-border bg-bg/90 px-2 backdrop-blur supports-[backdrop-filter]:bg-bg/75 md:px-4">
          {/* Mobile: menu + brand */}
          <Button variant="ghost" size="icon" className="md:hidden" aria-label={t('openNavigation')} onClick={() => setMobileOpen(true)}>
            <MenuIcon className="h-4 w-4" />
          </Button>
          <Link href="/" className="min-w-0 truncate font-display text-[18px] font-semibold tracking-[-0.02em] md:hidden"><BrandMark /></Link>
          {/* Desktop: page context */}
          <PageContext />

          <div className="ml-auto flex shrink-0 items-center gap-1">
            {me.data.mockLlm && <DemoModePill admin={me.data.role === 'owner' || me.data.role === 'admin'} />}
            <EmailTransportBanner variant="pill" />
            <BillingStatusPill />
            <ActivationPill />
            <NotificationsBell />
            <Tooltip content={t('help')} side="bottom">
              <Link href="/help" aria-label={t('help')} className="hidden h-8 w-8 items-center justify-center rounded-md text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg md:flex">
                <CircleHelp className="h-4 w-4" />
              </Link>
            </Tooltip>
            {canCreate && (
              <Link href="/" aria-label={t('newThread')} className="flex h-8 w-8 items-center justify-center rounded-md text-fg-muted hover:bg-surface-2 hover:text-fg md:hidden">
                <SquarePen className="h-4 w-4" />
              </Link>
            )}
          </div>
        </header>
        <WorkspaceNotice />
        <VerifyEmailBanner />
        <AccentTheme />
        <main ref={mainRef} className="relative flex min-h-0 flex-1 flex-col overflow-y-auto overflow-x-hidden">{children}</main>
        <RouteChange mainRef={mainRef} />
      </div>
      {commandOpen && <CommandPalette />}
      <UpgradePromptHost />
    </div>
  );
}

/**
 * Work that follows the route: close the mobile nav sheet and the tablet's expanded rail, and set <main>'s scroll
 * position (top for a new page, restored on Back/Forward). Kept in its own component (as is PageContext) so a
 * navigation re-renders these, not the whole shell.
 */
function RouteChange({ mainRef }: { mainRef: React.RefObject<HTMLElement | null> }) {
  const pathname = usePathname();
  const setMobileOpen = useUiStore((s) => s.setMobileNavOpen);
  const setTabletExpanded = useUiStore((s) => s.setTabletExpanded);
  useEffect(() => { setMobileOpen(false); setTabletExpanded(false); }, [pathname, setMobileOpen, setTabletExpanded]);
  useMainScroll(mainRef, true);
  return null;
}

/** "Group › Page" for the current route (desktop only). */
function PageContext() {
  const pathname = usePathname();
  const tr = useTranslations();
  const ctx = pageContext(pathname);
  if (!ctx) return <div className="hidden flex-1 md:block" />;
  return (
    <div className="hidden min-w-0 flex-1 items-center gap-1.5 text-ui md:flex">
      {ctx.group && (
        <>
          <span className="truncate text-fg-subtle">{tr(ctx.group)}</span>
          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-fg-subtle opacity-60" aria-hidden />
        </>
      )}
      <span className="truncate font-medium text-fg-muted">{tr(ctx.page)}</span>
    </div>
  );
}

/** Compact "Demo mode" status (was a full-width banner); the full explanation opens on click. */
function DemoModePill({ admin }: { admin: boolean }) {
  const t = useTranslations('shell');
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          role="status"
          className="mr-1 inline-flex h-7 items-center gap-1.5 rounded-full border border-caution/30 bg-caution-soft px-2.5 text-xs font-medium text-caution transition-colors hover:border-caution/50"
        >
          <FlaskConical className="h-3.5 w-3.5 shrink-0" aria-hidden />
          <span className="max-sm:sr-only">{t('demoModeShort')}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[340px] p-4">
        <p className="text-ui font-medium text-fg">{t('demoModeShort')}</p>
        <p className="mt-1 text-ui leading-relaxed text-fg-muted">{t('demoMode')}</p>
        {admin && <p className="mt-2 text-xs leading-relaxed text-fg-subtle">{t('demoModeAdmin')}</p>}
      </PopoverContent>
    </Popover>
  );
}

function ShellSkeleton() {
  const t = useTranslations('shell');
  return (
    <div className="flex h-full bg-bg" aria-busy="true" aria-label={t('loadingWorkspace')}>
      <div className={cn('hidden w-[var(--sidebar-w)] shrink-0 flex-col gap-3 border-r border-border bg-surface-raised p-4 md:flex')}>
        <Skeleton className="h-5 w-20" />
        <Skeleton className="mt-2 h-8 w-full" />
        <Skeleton className="h-8 w-full" />
        <div className="mt-4 space-y-3">{[60, 75, 50, 70, 55].map((w) => <Skeleton key={w} className="h-4" style={{ width: `${w}%` }} />)}</div>
      </div>
      <div className="flex flex-1 flex-col">
        <div className="h-[var(--topbar-h)] border-b border-border" />
        <div className="flex flex-1 flex-col items-center justify-center gap-4 px-6">
          <Skeleton className="h-9 w-72 max-w-full" />
          <Skeleton className="h-32 w-[680px] max-w-full rounded-xl" />
        </div>
      </div>
    </div>
  );
}
