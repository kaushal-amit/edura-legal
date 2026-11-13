'use client';
import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { PrefetchLink } from '@/components/common/PrefetchLink';
import { useIdleRoutePrefetch } from '@/lib/prefetch';
import { usePathname } from 'next/navigation';
import {
  Bot, BookMarked, Briefcase, CalendarRange, FileSignature, FolderLock, Handshake, Inbox, LineChart, MessagesSquare,
  MoreHorizontal, Radar, ScanLine, Settings, Workflow, type LucideIcon,
} from 'lucide-react';
import { useMe } from '@/lib/hooks';
import { cn } from '@/lib/utils';
import { Dialog, DialogContent } from '@/components/ui';
import { isMobileNavActive, mobileNav, type MobileNavItem } from './mobile-nav';

const ICONS: Record<MobileNavItem['key'], LucideIcon> = {
  assist: MessagesSquare, vault: FolderLock, matters: Briefcase, scan: ScanLine, spaces: Handshake,
  workflows: Workflow, agents: Bot, library: BookMarked, contracts: FileSignature, chronologies: CalendarRange,
  intake: Inbox, watch: Radar, insights: LineChart, settings: Settings,
};

/** Bottom tab bar for phones (below 768px). Each tab is at least 56px tall. "More" opens the rest of the navigation. */
export function MobileTabBar() {
  const t = useTranslations('pwa');
  const tn = useTranslations('nav');
  const ts = useTranslations('shell');
  const navLabel = (key: MobileNavItem['key']) => (key === 'settings' ? ts('settings') : tn(key));
  const me = useMe();
  const pathname = usePathname();
  const [moreOpen, setMoreOpen] = useState(false);
  const role = me.data?.role;
  const nav = useMemo(() => (role && role !== 'requester' ? mobileNav(role) : null), [role]); // Phase 13 — L1: requesters use /ask
  // Phones: load the tab pages' code while idle (the desktop sidebar does the same for its items).
  useIdleRoutePrefetch(useMemo(() => (nav && typeof window !== 'undefined' && window.matchMedia?.('(max-width: 767px)').matches ? nav.tabs.map((t) => t.href) : []), [nav]));
  if (!nav) return null;
  const { tabs, more } = nav;

  const tabClass = (active: boolean) => cn(
    'relative flex min-h-14 min-w-0 flex-1 flex-col items-center justify-center gap-1 px-1 text-[11px] font-medium transition-colors',
    // Phase 9: ink for the active tab with a short top indicator; muted otherwise.
    active ? 'text-fg before:absolute before:inset-x-1/4 before:top-0 before:h-0.5 before:rounded-b before:bg-fg' : 'text-fg-subtle hover:text-fg',
  );

  return (
    <>
      <nav aria-label={t('main')} className="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-surface-raised/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-md supports-[backdrop-filter]:bg-surface-raised/80 md:hidden">
        <ul className="flex items-stretch px-1">
          {tabs.map((item) => {
            const Icon = ICONS[item.key];
            const active = isMobileNavActive(item, pathname);
            return (
              <li key={item.key} className="flex min-w-0 flex-1">
                <PrefetchLink href={item.href} aria-current={active ? 'page' : undefined} className={tabClass(active)}>
                  <Icon className="h-[22px] w-[22px]" aria-hidden="true" />
                  <span className="max-w-full truncate">{navLabel(item.key)}</span>
                </PrefetchLink>
              </li>
            );
          })}
          <li className="flex min-w-0 flex-1">
            <button
              type="button"
              aria-haspopup="dialog"
              aria-expanded={moreOpen}
              onClick={() => setMoreOpen(true)}
              className={tabClass(more.some((m) => isMobileNavActive(m, pathname)))}
            >
              <MoreHorizontal className="h-[22px] w-[22px]" aria-hidden="true" />
              <span>{t('more')}</span>
            </button>
          </li>
        </ul>
      </nav>

      <Dialog open={moreOpen} onOpenChange={setMoreOpen}>
        <DialogContent title={t('more')} className="w-[min(420px,calc(100vw-32px))]">
          <ul className="flex flex-col gap-0.5">
            {more.map((item) => {
              const Icon = ICONS[item.key];
              const active = isMobileNavActive(item, pathname);
              return (
                <li key={item.key}>
                  <PrefetchLink
                    href={item.href}
                    onClick={() => setMoreOpen(false)}
                    aria-current={active ? 'page' : undefined}
                    className={cn(
                      'flex min-h-11 items-center gap-3 rounded-md px-3 text-sm font-medium transition-colors',
                      active ? 'bg-surface-3 text-fg' : 'text-fg-muted hover:bg-surface-2 hover:text-fg',
                    )}
                  >
                    <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                    {navLabel(item.key)}
                  </PrefetchLink>
                </li>
              );
            })}
          </ul>
        </DialogContent>
      </Dialog>
    </>
  );
}
