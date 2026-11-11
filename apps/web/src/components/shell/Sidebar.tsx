'use client';
import { useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  BookMarked, Bot, Briefcase, CalendarRange, FileSignature, FolderLock, Handshake, Gauge, Inbox, LineChart, Network, ScanLine, Telescope, LogOut, Radar, MessagesSquare, Moon, MoreHorizontal, PanelLeftClose, PanelLeftOpen,
  Pencil, Settings, SquarePen, Sun, Trash2, Users, Workflow,
} from 'lucide-react';
import type { MeDTO, ThreadSummaryDTO } from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage, useTheme, useThreads } from '@/lib/hooks';
import { useThreadStreams } from '@/lib/thread-stream';
import { cn } from '@/lib/utils';
import {
  Button, Dialog, DialogContent, Input, Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger, Skeleton, Spinner, Tooltip,
} from '@/components/ui';
import { NotificationsBell } from './NotificationsBell';

type NavItem = { href: string; label: string; icon: typeof Bot; match: (p: string) => boolean; guest?: boolean; admin?: boolean; editor?: boolean };
const NAV: NavItem[] = [
  { href: '/', label: 'Assist', icon: MessagesSquare, match: (p: string) => p === '/' || p.startsWith('/t/') },
  { href: '/vault', label: 'Vault', icon: FolderLock, match: (p: string) => p.startsWith('/vault') },
  { href: '/workflows', label: 'Workflows', icon: Workflow, match: (p: string) => p.startsWith('/workflows') },
  { href: '/agents', label: 'Agents', icon: Bot, match: (p: string) => p.startsWith('/agents') },
  { href: '/library', label: 'Library', icon: BookMarked, match: (p: string) => p.startsWith('/library') },
  { href: '/research', label: 'Research', icon: Telescope, match: (p: string) => p.startsWith('/research') },
  { href: '/graph', label: 'Graph', icon: Network, match: (p: string) => p.startsWith('/graph') },
  // Phase 2
  { href: '/matters', label: 'Matters', icon: Briefcase, match: (p: string) => p.startsWith('/matters'), guest: true },
  { href: '/contracts', label: 'Contracts', icon: FileSignature, match: (p: string) => p.startsWith('/contracts') },
  { href: '/chronologies', label: 'Chronologies', icon: CalendarRange, match: (p: string) => p.startsWith('/chronologies') },
  { href: '/intake', label: 'Intake', icon: Inbox, match: (p: string) => p.startsWith('/intake') },
  { href: '/scan', label: 'Scan', icon: ScanLine, match: (p: string) => p.startsWith('/scan'), editor: true },
  { href: '/spaces', label: 'Spaces', icon: Handshake, match: (p: string) => p.startsWith('/spaces'), guest: true },
  { href: '/watch', label: 'Watch', icon: Radar, match: (p: string) => p.startsWith('/watch') },
  { href: '/insights', label: 'Insights', icon: LineChart, match: (p: string) => p.startsWith('/insights'), admin: true },
  { href: '/quality', label: 'Quality', icon: Gauge, match: (p: string) => p.startsWith('/quality'), admin: true },
];

function initials(name: string): string {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((s) => s[0]?.toUpperCase() ?? '').join('') || '?';
}

export function Sidebar({ me, collapsed, onToggle, onNavigate }: { me: MeDTO; collapsed: boolean; onToggle?: () => void; onNavigate?: () => void }) {
  const pathname = usePathname();
  const { theme, toggle } = useTheme();
  const canCreate = me.role !== 'viewer' && me.role !== 'guest';
  const isAdmin = me.role === 'owner' || me.role === 'admin';
  // Guests (external collaborators) only see the guest-enabled areas.
  const nav = NAV.filter((n) => (me.role === 'guest' ? n.guest : true) && (!n.admin || isAdmin) && (!n.editor || canCreate));

  const item = (active: boolean) =>
    cn(
      'flex h-8 items-center gap-2.5 rounded-md px-2 text-[13px] font-medium transition-colors',
      active ? 'bg-surface-3 text-fg' : 'text-fg-muted hover:bg-surface-2 hover:text-fg',
      collapsed && 'justify-center px-0',
    );

  const wrap = (label: string, node: React.ReactElement) => (collapsed ? <Tooltip content={label} side="right">{node}</Tooltip> : node);

  return (
    <nav aria-label="Primary" className={cn('flex h-full shrink-0 flex-col border-r border-border bg-surface transition-[width] duration-150 max-w-[85vw]', collapsed ? 'w-14' : 'w-60')}>
      <div className={cn('flex h-14 items-center', collapsed ? 'justify-center' : 'justify-between pl-4 pr-2')}>
        {!collapsed && (
          <Link href="/" onClick={onNavigate} className="rounded font-display text-[21px]">
            Edura
          </Link>
        )}
        {!collapsed && <NotificationsBell />}
        {onToggle && (
          <Tooltip content={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} side="right">
            <Button variant="ghost" size="icon" onClick={onToggle} aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}>
              {collapsed ? <PanelLeftOpen className="h-4 w-4" /> : <PanelLeftClose className="h-4 w-4" />}
            </Button>
          </Tooltip>
        )}
      </div>

      <div className="px-2">
        {canCreate &&
          wrap(
            'New thread',
            <Link
              href="/"
              onClick={onNavigate}
              className={cn(
                'mb-2 flex h-9 items-center gap-2 rounded-md border border-border-strong bg-surface text-[13px] font-medium text-fg shadow-card transition-colors hover:bg-surface-2',
                collapsed ? 'justify-center' : 'px-2.5',
              )}
            >
              <SquarePen className="h-4 w-4" />
              {!collapsed && 'New thread'}
            </Link>,
          )}
        <ul className="flex flex-col gap-0.5">
          {nav.map(({ href, label, icon: Icon, match }) => {
            const active = match(pathname);
            return (
              <li key={href}>
                {wrap(
                  label,
                  <Link href={href} onClick={onNavigate} aria-current={active ? 'page' : undefined} className={item(active)}>
                    <Icon className="h-4 w-4 shrink-0" />
                    {!collapsed && label}
                  </Link>,
                )}
              </li>
            );
          })}
        </ul>
      </div>

      <div className="mt-4 flex min-h-0 flex-1 flex-col">
        {!collapsed && <Recents pathname={pathname} onNavigate={onNavigate} />}
      </div>

      <div className="border-t border-border p-2">
        <ul className="flex flex-col gap-0.5">
          <li>
            {wrap(
              'Settings',
              <Link href="/settings" onClick={onNavigate} aria-current={pathname.startsWith('/settings') ? 'page' : undefined} className={item(pathname.startsWith('/settings'))}>
                <Settings className="h-4 w-4 shrink-0" />
                {!collapsed && 'Settings'}
              </Link>,
            )}
          </li>
          <li>
            {wrap(
              theme === 'dark' ? 'Light theme' : 'Dark theme',
              <button type="button" onClick={toggle} className={cn(item(false), 'w-full')}>
                {theme === 'dark' ? <Sun className="h-4 w-4 shrink-0" /> : <Moon className="h-4 w-4 shrink-0" />}
                {!collapsed && (theme === 'dark' ? 'Light theme' : 'Dark theme')}
              </button>,
            )}
          </li>
        </ul>
        <UserMenu me={me} collapsed={collapsed} onNavigate={onNavigate} />
      </div>
    </nav>
  );
}

function UserMenu({ me, collapsed, onNavigate }: { me: MeDTO; collapsed: boolean; onNavigate?: () => void }) {
  const router = useRouter();
  const admin = me.role === 'admin' || me.role === 'owner';
  async function logout() {
    try {
      await api.post('/auth/logout');
    } catch {
      /* the session may already be gone */
    }
    window.location.assign('/login');
  }
  return (
    <Menu>
      <MenuTrigger asChild>
        <button
          type="button"
          className={cn('mt-1 flex w-full items-center gap-2.5 rounded-md p-1.5 text-left transition-colors hover:bg-surface-2', collapsed && 'justify-center')}
          aria-label="Account menu"
        >
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-accent-soft text-[11px] font-semibold text-accent">
            {initials(me.user.name)}
          </span>
          {!collapsed && (
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] font-medium leading-tight">{me.user.name}</span>
              <span className="block truncate text-[11px] leading-tight text-fg-subtle">{me.workspace.name}</span>
            </span>
          )}
        </button>
      </MenuTrigger>
      <MenuContent side="top" align="start" className="w-56">
        <MenuLabel className="normal-case tracking-normal">
          <span className="block truncate text-[13px] font-medium text-fg">{me.user.email}</span>
          <span className="block text-[11px] capitalize text-fg-subtle">{me.role} · {me.workspace.region}</span>
        </MenuLabel>
        <MenuSeparator />
        <MenuItem onSelect={() => { onNavigate?.(); router.push('/settings'); }}>
          <Settings className="h-4 w-4 text-fg-subtle" /> Settings
        </MenuItem>
        {admin && (
          <MenuItem onSelect={() => { onNavigate?.(); router.push('/settings?tab=members'); }}>
            <Users className="h-4 w-4 text-fg-subtle" /> Members
          </MenuItem>
        )}
        <MenuSeparator />
        <MenuItem onSelect={logout}>
          <LogOut className="h-4 w-4 text-fg-subtle" /> Sign out
        </MenuItem>
      </MenuContent>
    </Menu>
  );
}

function Recents({ pathname, onNavigate }: { pathname: string; onNavigate?: () => void }) {
  const threads = useThreads();
  const streaming = useThreadStreams((s) => s.turns);
  const [renaming, setRenaming] = useState<ThreadSummaryDTO | null>(null);
  const [deleting, setDeleting] = useState<ThreadSummaryDTO | null>(null);

  return (
    <>
      <div className="px-4 pb-1.5 text-[11px] font-medium uppercase tracking-wide text-fg-subtle">Recents</div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {threads.isLoading && (
          <div className="space-y-2 px-2 pt-1">
            {[72, 88, 60, 80].map((w) => <Skeleton key={w} className="h-3.5" style={{ width: `${w}%` }} />)}
          </div>
        )}
        {threads.isError && <p className="px-2 text-xs text-fg-subtle">Could not load threads.</p>}
        {threads.data?.length === 0 && <p className="px-2 text-xs leading-relaxed text-fg-subtle">Your threads will appear here.</p>}
        <ul className="flex flex-col gap-px">
          {threads.data?.slice(0, 50).map((t) => {
            const active = pathname === `/t/${t.id}`;
            return (
              <li key={t.id} className="group relative">
                <Link
                  href={`/t/${t.id}`}
                  onClick={onNavigate}
                  aria-current={active ? 'page' : undefined}
                  title={t.title}
                  className={cn(
                    'flex h-[30px] items-center gap-1.5 rounded-md pl-2 pr-7 text-[13px] transition-colors',
                    active ? 'bg-surface-3 text-fg' : 'text-fg-muted hover:bg-surface-2 hover:text-fg',
                  )}
                >
                  {streaming[t.id] && <Spinner className="h-3 w-3 shrink-0" />}
                  <span className="truncate">{t.title || 'Untitled thread'}</span>
                  {t.shared && <Users className="h-3 w-3 shrink-0 text-fg-subtle" aria-label="Shared" />}
                </Link>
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
      {deleting && <DeleteThreadDialog thread={deleting} active={pathname === `/t/${deleting.id}`} onClose={() => setDeleting(null)} />}
    </>
  );
}

export function RenameThreadDialog({ thread, onClose }: { thread: Pick<ThreadSummaryDTO, 'id' | 'title'>; onClose: () => void }) {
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
      <DialogContent title="Rename thread" className="w-[min(440px,calc(100vw-32px))]">
        <form onSubmit={(e) => { e.preventDefault(); if (title.trim()) save.mutate(); }} className="flex flex-col gap-4">
          <Input autoFocus value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} aria-label="Thread title" />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
            <Button type="submit" loading={save.isPending} disabled={!title.trim()}>Save</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function DeleteThreadDialog({ thread, active, onClose }: { thread: Pick<ThreadSummaryDTO, 'id' | 'title'>; active: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const router = useRouter();
  const del = useMutation({
    mutationFn: () => api.del(`/threads/${thread.id}`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['threads'] });
      toast.success('Thread deleted');
      onClose();
      if (active) router.push('/');
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title="Delete thread?" description={`"${thread.title || 'Untitled thread'}" and its messages will be permanently removed.`} className="w-[min(440px,calc(100vw-32px))]">
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="danger" loading={del.isPending} onClick={() => del.mutate()}>Delete</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
