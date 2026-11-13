'use client';
// Phase 9: grouped, collapsible primary navigation (248px / 56px rail). Top: brand, search, New thread. Middle (scrolls):
// nav groups with remembered open/closed state, then Recents. Bottom: the user menu (Settings, Theme, Language, Help,
// Sign out). Role, guest and feature-flag rules live in nav-config.ts.
import { memo, useEffect, useMemo, useState } from 'react';
import { useUiStore } from '@/lib/stores/ui';
import Link from 'next/link';
import { PrefetchLink } from '@/components/common/PrefetchLink';
import { useIdleRoutePrefetch } from '@/lib/prefetch';
import { usePathname, useRouter } from 'next/navigation';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import {
  ChevronDown, ChevronsUpDown, CircleHelp, Globe, LogOut, Monitor, Moon, MoreHorizontal, PanelLeftClose, PanelLeftOpen, Pencil, Search,
  Settings, SquarePen, Sun, Trash2, Users, ListTree, ListMinus,
} from 'lucide-react';
import { FEATURE_DEFINITIONS, LOCALES, LOCALE_NATIVE_NAMES, resolveLocale, type Locale, type MeDTO, type ThreadSummaryDTO } from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage, useTheme, useThreads, type ThemePreference } from '@/lib/hooks';
import { useThreadStreams } from '@/lib/thread-stream';
import { useFeatureFlags } from '@/lib/features';
import { useAssistFeature } from '@/lib/assist-p7';
import { writeLocaleCookie } from '@/i18n/cookie';
import { cn } from '@/lib/utils';
import {
  Avatar, Button, Dialog, DialogContent, Input, Kbd, Menu, MenuContent, MenuItem, MenuLabel, MenuRadioGroup, MenuRadioItem, MenuSeparator,
  MenuSub, MenuSubContent, MenuSubTrigger, MenuTrigger, Skeleton, Spinner, Tooltip,
} from '@/components/ui';
import { BrandMark } from './WorkspaceExperience';
import { essentialsNav, visibleNav, type NavGroupId } from './nav-config';
import { useNavMode } from '@/lib/ui-preferences'; // Phase 13 — A1

/** Which nav groups the person has closed (persisted in the UI store). */
function useClosedGroups(): [Set<NavGroupId>, (id: NavGroupId) => void] {
  const closedGroups = useUiStore((st) => st.closedGroups);
  const toggleGroup = useUiStore((st) => st.toggleGroup);
  const closed = useMemo(() => new Set(closedGroups), [closedGroups]);
  return [closed, toggleGroup];
}

export function Sidebar({ me, collapsed, onToggle, onNavigate }: { me: MeDTO; collapsed: boolean; onToggle?: () => void; onNavigate?: () => void }) {
  const pathname = usePathname();
  const tr = useTranslations();
  const canCreate = me.role !== 'viewer' && me.role !== 'guest';
  const flags = useFeatureFlags().data?.flags;
  const searchOn = useAssistFeature('global_search');
  // Only role and flags change the nav, so navigation does not rebuild it.
  const allGroups = useMemo(() => visibleNav({ role: me.role }, flags, (k) => FEATURE_DEFINITIONS[k].defaultEnabled), [me.role, flags]);
  // Phase 13 — A1: the Essentials view (core items only) for new people, with "Show everything" (remembered per person).
  const nav = useNavMode();
  const essentials = nav.mode === 'essentials' && me.role !== 'guest';
  const trimmed = useMemo(() => essentialsNav(allGroups, pathname), [allGroups, pathname]);
  const groups = essentials ? trimmed.groups : allGroups;
  // Desktop and tablet: load the code of every page in the nav while the browser is idle (data loads on hover, focus
  // or press). Phones prefetch only their bottom tabs (components/pwa/MobileTabBar.tsx).
  useIdleRoutePrefetch(useMemo(
    () => (typeof window !== 'undefined' && window.matchMedia?.('(min-width: 768px)').matches ? groups.flatMap((g) => g.items.map((i) => i.href)) : []),
    [groups],
  ));
  const [closed, toggleGroup] = useClosedGroups();
  const [mac, setMac] = useState(false);
  useEffect(() => setMac(/Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)), []);

  const wrap = (label: string, node: React.ReactElement) => (collapsed ? <Tooltip content={label} side="right">{node}</Tooltip> : node);
  const itemCls = (active: boolean) =>
    cn(
      'group/item relative flex h-8 items-center gap-2.5 rounded-md text-ui font-medium transition-colors duration-150',
      collapsed ? 'w-10 justify-center' : 'px-2.5',
      active ? 'bg-surface-3 text-fg' : 'text-fg-muted hover:bg-surface-2 hover:text-fg',
    );

  return (
    <nav
      aria-label={tr('shell.navigation')}
      className={cn(
        'flex h-full shrink-0 flex-col border-r border-border bg-surface-raised transition-[width] duration-150 ease-out',
        collapsed ? 'w-[var(--sidebar-w-collapsed)]' : 'w-[var(--sidebar-w)] max-w-[85vw]',
      )}
    >
      {/* Brand + collapse */}
      <div className={cn('flex h-12 shrink-0 items-center', collapsed ? 'justify-center' : 'justify-between pl-4 pr-2')}>
        {!collapsed && (
          <Link href="/" onClick={onNavigate} className="min-w-0 rounded font-display text-[19px] font-semibold tracking-[-0.02em] text-fg">
            <BrandMark />
          </Link>
        )}
        {onToggle && (
          <Tooltip content={collapsed ? tr('shell.expandSidebar') : tr('shell.collapseSidebar')} side="right">
            <Button variant="ghost" size="icon-sm" onClick={onToggle} aria-label={collapsed ? tr('shell.expandSidebar') : tr('shell.collapseSidebar')}>
              {collapsed ? <PanelLeftOpen className="h-4 w-4" /> : <PanelLeftClose className="h-4 w-4" />}
            </Button>
          </Tooltip>
        )}
      </div>

      {/* Search + New thread */}
      <div className={cn('flex shrink-0 flex-col gap-1.5 pb-3', collapsed ? 'items-center px-2' : 'px-3')}>
        {searchOn &&
          wrap(
            tr('shell.search'),
            <button
              type="button"
              onClick={() => window.dispatchEvent(new Event('edura:open-search'))}
              aria-label={tr('shell.search')}
              aria-keyshortcuts={mac ? 'Meta+K' : 'Control+K'}
              className={cn(
                'flex h-8 items-center gap-2 rounded-md border border-border bg-surface text-ui text-fg-subtle shadow-card transition-colors hover:border-border-strong hover:text-fg-muted',
                collapsed ? 'w-10 justify-center border-transparent bg-transparent shadow-none hover:bg-surface-2' : 'px-2.5',
              )}
            >
              <Search className="h-4 w-4 shrink-0" />
              {!collapsed && (
                <>
                  <span className="flex-1 truncate text-left">{tr('shell.search')}</span>
                  <Kbd className="max-sm:hidden [@media(pointer:coarse)]:hidden">{mac ? '⌘K' : 'Ctrl K'}</Kbd>
                </>
              )}
            </button>,
          )}
        {canCreate &&
          wrap(
            tr('shell.newThread'),
            <Link
              href="/"
              onClick={onNavigate}
              aria-label={collapsed ? tr('shell.newThread') : undefined}
              className={cn(
                'flex h-8 items-center gap-2 rounded-md bg-primary text-ui font-medium text-primary-fg shadow-card transition-colors hover:bg-primary-hover',
                collapsed ? 'w-10 justify-center' : 'px-2.5',
              )}
            >
              <SquarePen className="h-4 w-4 shrink-0" />
              {!collapsed && tr('shell.newThread')}
            </Link>,
          )}
      </div>

      {/* Scrolling middle: groups + recents */}
      <div className={cn('min-h-0 flex-1 overflow-y-auto overflow-x-hidden pb-3', collapsed ? 'px-2' : 'px-3')}>
        {groups.map((g, gi) => {
          const hasActive = g.items.some((i) => i.match(pathname));
          const open = collapsed || !closed.has(g.id) || hasActive;
          const listId = `nav-group-${g.id}`;
          return (
            <div key={g.id} className={cn(gi > 0 && (collapsed ? 'mt-2 border-t border-border pt-2' : 'mt-3'))}>
              {!collapsed && (
                <button
                  type="button"
                  onClick={() => toggleGroup(g.id)}
                  aria-expanded={open}
                  aria-controls={listId}
                  className="group/hdr flex h-6 w-full items-center justify-between rounded px-2.5 text-left"
                >
                  <span className="eyebrow transition-colors group-hover/hdr:text-fg-muted">{tr(g.label)}</span>
                  <ChevronDown className={cn('h-3.5 w-3.5 text-fg-subtle opacity-0 transition-[opacity,transform] duration-150 group-hover/hdr:opacity-100 group-focus-visible/hdr:opacity-100', !open && '-rotate-90 opacity-100')} />
                </button>
              )}
              {open && (
                <ul id={listId} className={cn('flex flex-col gap-px', !collapsed && 'mt-0.5', collapsed && 'items-center')}>
                  {g.items.map(({ href, label, icon: Icon, match }) => {
                    const active = match(pathname);
                    return (
                      <li key={href}>
                        {wrap(
                          tr(label),
                          <PrefetchLink href={href} onClick={onNavigate} aria-current={active ? 'page' : undefined} aria-label={collapsed ? tr(label) : undefined} className={itemCls(active)}>
                            <Icon className={cn('h-4 w-4 shrink-0', active ? 'text-fg' : 'text-fg-subtle group-hover/item:text-fg-muted')} />
                            {!collapsed && <span className="truncate">{tr(label)}</span>}
                          </PrefetchLink>,
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          );
        })}
        {me.role !== 'guest' && trimmed.hidden > 0 && wrap(
          essentials ? tr('activationP13.nav.showAll', { count: trimmed.hidden }) : tr('activationP13.nav.essentials'),
          <button
            type="button"
            onClick={() => nav.setMode(essentials ? 'full' : 'essentials')}
            aria-label={collapsed ? (essentials ? tr('activationP13.nav.showAll', { count: trimmed.hidden }) : tr('activationP13.nav.essentials')) : undefined}
            className={cn('mt-2 flex h-7 items-center gap-2 rounded-md text-xs text-fg-subtle transition-colors hover:bg-surface-2 hover:text-fg', collapsed ? 'w-10 justify-center' : 'w-full px-2.5')}
          >
            {essentials ? <ListTree className="h-3.5 w-3.5 shrink-0" /> : <ListMinus className="h-3.5 w-3.5 shrink-0" />}
            {!collapsed && <span className="truncate">{essentials ? tr('activationP13.nav.showAll', { count: trimmed.hidden }) : tr('activationP13.nav.essentials')}</span>}
          </button>,
        )}
        {!collapsed && me.role !== 'guest' && <Recents activeId={pathname.startsWith('/t/') ? pathname.slice(3) : null} onNavigate={onNavigate} />}
      </div>

      {/* User menu */}
      <div className={cn('shrink-0 border-t border-border p-2', collapsed && 'flex justify-center')}>
        <UserMenu me={me} collapsed={collapsed} onNavigate={onNavigate} />
      </div>
    </nav>
  );
}

function UserMenu({ me, collapsed, onNavigate }: { me: MeDTO; collapsed: boolean; onNavigate?: () => void }) {
  const router = useRouter();
  const tr = useTranslations();
  const qc = useQueryClient();
  const { preference, setPreference } = useTheme();
  const admin = me.role === 'admin' || me.role === 'owner';
  const userLocale = ((me.user as { locale?: string | null }).locale ?? null) as Locale | null;
  const setLocale = useMutation({
    mutationFn: (locale: Locale | null) => api.patch<void>('/auth/me/locale', { locale }),
    onSuccess: (_d, locale) => {
      writeLocaleCookie(resolveLocale({ userLocale: locale, workspaceDefault: me.settings.defaultLocale }));
      qc.invalidateQueries({ queryKey: ['me'] });
      router.refresh();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  async function logout() {
    let next = '/login';
    try {
      // OIDC sessions get the identity provider's sign-out URL, so its session ends too.
      const r = await api.post<{ redirectUrl?: string } | undefined>('/auth/logout');
      if (r?.redirectUrl && /^https?:\/\//.test(r.redirectUrl)) next = r.redirectUrl;
    } catch {
      /* the session may already be gone */
    }
    window.location.assign(next);
  }
  const go = (href: string) => { onNavigate?.(); router.push(href); };
  const themeIcon = preference === 'dark' ? Moon : preference === 'light' ? Sun : Monitor;
  const ThemeIcon = themeIcon;
  return (
    <Menu>
      <MenuTrigger asChild>
        <button
          type="button"
          className={cn(
            'flex items-center gap-2.5 rounded-md text-left transition-colors hover:bg-surface-2 data-[state=open]:bg-surface-2',
            collapsed ? 'h-10 w-10 justify-center' : 'w-full p-1.5',
          )}
          aria-label={tr('shell.accountMenu')}
        >
          <Avatar name={me.user.name} size="md" className="bg-accent-soft text-accent ring-0" />
          {!collapsed && (
            <>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-ui font-medium leading-tight text-fg">{me.user.name}</span>
                <span className="block truncate text-2xs leading-tight text-fg-subtle">{me.workspace.name}</span>
              </span>
              <ChevronsUpDown className="h-3.5 w-3.5 shrink-0 text-fg-subtle" />
            </>
          )}
        </button>
      </MenuTrigger>
      <MenuContent side="top" align="start" sideOffset={8} className="w-60">
        <div className="px-2 pb-2 pt-1.5">
          <span className="block truncate text-ui font-medium text-fg">{me.user.email}</span>
          <span className="block text-2xs text-fg-subtle"><span className="capitalize">{me.role}</span> · {me.workspace.region.toUpperCase()}</span>
        </div>
        <MenuSeparator />
        <MenuItem onSelect={() => go('/settings')}>
          <Settings className="h-4 w-4 text-fg-subtle" /> {tr('shell.settings')}
        </MenuItem>
        {admin && (
          <MenuItem onSelect={() => go('/settings?tab=members')}>
            <Users className="h-4 w-4 text-fg-subtle" /> {tr('shell.members')}
          </MenuItem>
        )}
        <MenuSub>
          <MenuSubTrigger>
            <ThemeIcon className="h-4 w-4 text-fg-subtle" /> {tr('shell.theme')}
          </MenuSubTrigger>
          <MenuSubContent className="min-w-40">
            <MenuRadioGroup value={preference} onValueChange={(v) => setPreference(v as ThemePreference)}>
              <MenuRadioItem value="light"><Sun className="h-4 w-4 text-fg-subtle" /> {tr('shell.themeLight')}</MenuRadioItem>
              <MenuRadioItem value="dark"><Moon className="h-4 w-4 text-fg-subtle" /> {tr('shell.themeDark')}</MenuRadioItem>
              <MenuRadioItem value="system"><Monitor className="h-4 w-4 text-fg-subtle" /> {tr('shell.themeSystem')}</MenuRadioItem>
            </MenuRadioGroup>
          </MenuSubContent>
        </MenuSub>
        <MenuSub>
          <MenuSubTrigger>
            <Globe className="h-4 w-4 text-fg-subtle" /> {tr('settings.tabs.language')}
          </MenuSubTrigger>
          <MenuSubContent className="min-w-48">
            <MenuRadioGroup value={userLocale ?? ''} onValueChange={(v) => setLocale.mutate(v ? (v as Locale) : null)}>
              <MenuRadioItem value="">{tr('shell.languageDefault')}</MenuRadioItem>
              {LOCALES.map((l) => <MenuRadioItem key={l} value={l}>{LOCALE_NATIVE_NAMES[l]}</MenuRadioItem>)}
            </MenuRadioGroup>
          </MenuSubContent>
        </MenuSub>
        <MenuItem onSelect={() => go('/help')}>
          <CircleHelp className="h-4 w-4 text-fg-subtle" /> {tr('assistP7.nav.help')}
        </MenuItem>
        <MenuSeparator />
        <MenuItem onSelect={logout}>
          <LogOut className="h-4 w-4 text-fg-subtle" /> {tr('shell.signOut')}
        </MenuItem>
      </MenuContent>
    </Menu>
  );
}

const RECENTS_CAP = 30;

/** Memoised: on navigation it re-renders only when the open thread changes (it shows which one is active). */
const Recents = memo(function Recents({ activeId, onNavigate }: { activeId: string | null; onNavigate?: () => void }) {
  const tr = useTranslations();
  const threads = useThreads();
  const streaming = useThreadStreams((s) => s.turns);
  const [renaming, setRenaming] = useState<ThreadSummaryDTO | null>(null);
  const [deleting, setDeleting] = useState<ThreadSummaryDTO | null>(null);

  return (
    <div className="mt-4">
      <div className="eyebrow flex h-6 items-center px-2.5">{tr('shell.recents')}</div>
      <div className="mt-0.5">
        {threads.isLoading && (
          <div className="space-y-2.5 px-2.5 pt-1.5">
            {[72, 88, 60, 80].map((w) => <Skeleton key={w} className="h-3" style={{ width: `${w}%` }} />)}
          </div>
        )}
        {threads.isError && <p className="px-2.5 text-xs text-fg-subtle">{tr('shell.threadsError')}</p>}
        {threads.data?.length === 0 && <p className="px-2.5 text-xs leading-relaxed text-fg-subtle">{tr('shell.threadsEmpty')}</p>}
        <ul className="flex flex-col gap-px">
          {threads.data?.slice(0, RECENTS_CAP).map((t) => {
            const active = activeId === t.id;
            return (
              <li key={t.id} className="group relative">
                <PrefetchLink
                  href={`/t/${t.id}`}
                  onClick={onNavigate}
                  aria-current={active ? 'page' : undefined}
                  title={t.title}
                  className={cn(
                    'flex h-7 items-center gap-1.5 rounded-md pl-2.5 pr-7 text-ui transition-colors',
                    active ? 'bg-surface-3 text-fg' : 'text-fg-muted hover:bg-surface-2 hover:text-fg',
                  )}
                >
                  {streaming[t.id] && <Spinner className="h-3 w-3 shrink-0" />}
                  <span className="truncate">{t.title || tr('shell.untitledThread')}</span>
                  {t.shared && <Users className="h-3 w-3 shrink-0 text-fg-subtle" aria-label={tr('shell.shared')} />}
                </PrefetchLink>
                <Menu>
                  <MenuTrigger asChild>
                    <button
                      type="button"
                      aria-label={`Actions for ${t.title || 'thread'}`}
                      className="absolute right-1 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded text-fg-subtle opacity-0 hover:bg-surface-3 hover:text-fg focus-visible:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100"
                    >
                      <MoreHorizontal className="h-3.5 w-3.5" />
                    </button>
                  </MenuTrigger>
                  <MenuContent align="start">
                    <MenuItem onSelect={() => setRenaming(t)}><Pencil className="h-3.5 w-3.5 text-fg-subtle" /> Rename</MenuItem>
                    <MenuItem danger onSelect={() => setDeleting(t)}><Trash2 className="h-3.5 w-3.5" /> Delete</MenuItem>
                  </MenuContent>
                </Menu>
              </li>
            );
          })}
        </ul>
      </div>
      {renaming && <RenameThreadDialog thread={renaming} onClose={() => setRenaming(null)} />}
      {deleting && <DeleteThreadDialog thread={deleting} active={activeId === deleting.id} onClose={() => setDeleting(null)} />}
    </div>
  );
});

export function RenameThreadDialog({ thread, onClose }: { thread: Pick<ThreadSummaryDTO, 'id' | 'title'>; onClose: () => void }) {
  const tr = useTranslations();
  const qc = useQueryClient();
  const [title, setTitle] = useState(thread.title);
  const save = useMutation({
    mutationFn: () => api.patch<ThreadSummaryDTO>(`/threads/${thread.id}`, { title: title.trim() }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['threads'] });
      qc.invalidateQueries({ queryKey: ['thread', thread.id] });
      onClose();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={tr('shell.renameThread')} className="w-[min(440px,calc(100vw-32px))]">
        <form method="post" onSubmit={(e) => { e.preventDefault(); if (title.trim()) save.mutate(); }} className="flex flex-col gap-4">
          <Input autoFocus value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} aria-label={tr('shell.threadTitle')} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onClose}>{tr('common.cancel')}</Button>
            <Button type="submit" loading={save.isPending} disabled={!title.trim()}>{tr('common.save')}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function DeleteThreadDialog({ thread, active, onClose }: { thread: Pick<ThreadSummaryDTO, 'id' | 'title'>; active: boolean; onClose: () => void }) {
  const tr = useTranslations();
  const qc = useQueryClient();
  const router = useRouter();
  const del = useMutation({
    mutationFn: () => api.del(`/threads/${thread.id}`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['threads'] });
      toast.success(tr('shell.threadDeleted'));
      onClose();
      if (active) router.push('/');
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={tr('shell.deleteThreadTitle')} description={tr('shell.deleteThreadDescription', { title: thread.title || tr('shell.untitledThread') })} className="w-[min(440px,calc(100vw-32px))]">
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>{tr('common.cancel')}</Button>
          <Button variant="danger" loading={del.isPending} onClick={() => del.mutate()}>{tr('common.delete')}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
