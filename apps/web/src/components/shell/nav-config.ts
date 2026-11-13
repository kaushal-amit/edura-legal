// Phase 9: the grouped primary navigation (one source for the sidebar and the top-bar page context).
// Translate, Scan, Help and Notifications are not in the primary nav: Translate and Scan are Ctrl/Cmd+K quick
// actions (and on the Assist home), Help and Notifications sit in the top bar. Settings is in the user menu.
import {
  BookMarked, Bot, Briefcase, CalendarRange, FilePen, FileSignature, FolderLock, Gauge, Handshake, Inbox, Landmark, LineChart,
  MessagesSquare, Network, NotebookPen, Radar, Table2, Telescope, Workflow, type LucideIcon,
} from 'lucide-react';
import type { FeatureKey, MeDTO } from '@edura/shared';

export type NavGroupId = 'work' | 'practice' | 'automate' | 'monitor' | 'admin';
export interface NavItem {
  href: string;
  /** Message key (full path). */
  label: string;
  icon: LucideIcon;
  match: (p: string) => boolean;
  /** Visible to guests (external collaborators). */
  guest?: boolean;
  /** Owners and admins only. */
  admin?: boolean;
  /** Not for viewers or guests (the area writes). */
  editor?: boolean;
  /** Hidden when this workspace feature is off. */
  feature?: FeatureKey;
  /** Phase 13 — A1: shown in the Essentials navigation (the default for people in their first two weeks). */
  essential?: boolean;
}
export interface NavGroup { id: NavGroupId; label: string; items: NavItem[]; admin?: boolean }

const starts = (prefix: string) => (p: string) => p === prefix || p.startsWith(prefix + '/');

export const NAV_GROUPS: NavGroup[] = [
  {
    id: 'work', label: 'shell.groups.work', items: [
      { essential: true, href: '/', label: 'nav.assist', icon: MessagesSquare, match: (p) => p === '/' || p.startsWith('/t/') || p.startsWith('/assist') },
      { essential: true, href: '/vault', label: 'nav.vault', icon: FolderLock, match: (p) => starts('/vault')(p) && !/^\/vault\/[^/]+\/grids/.test(p) },
      { href: '/documents', label: 'nav.documents', icon: FilePen, match: starts('/documents'), feature: 'documents' },
      { href: '/drafts', label: 'nav.drafts', icon: NotebookPen, match: starts('/drafts') }, // Phase 14 — M
      { href: '/grids', label: 'gridP7.nav', icon: Table2, match: (p) => starts('/grids')(p) || /^\/vault\/[^/]+\/grids/.test(p) },
    ],
  },
  {
    id: 'practice', label: 'shell.groups.practice', items: [
      { essential: true, href: '/matters', label: 'nav.matters', icon: Briefcase, match: starts('/matters'), guest: true },
      { essential: true, href: '/contracts', label: 'nav.contracts', icon: FileSignature, match: starts('/contracts') },
      { essential: true, href: '/chronologies', label: 'nav.chronologies', icon: CalendarRange, match: starts('/chronologies') },
      { href: '/research', label: 'nav.research', icon: Telescope, match: starts('/research') },
      { essential: true, href: '/intake', label: 'nav.intake', icon: Inbox, match: starts('/intake') },
      { href: '/spaces', label: 'nav.spaces', icon: Handshake, match: starts('/spaces'), guest: true },
    ],
  },
  {
    id: 'automate', label: 'shell.groups.automate', items: [
      { essential: true, href: '/workflows', label: 'nav.workflows', icon: Workflow, match: starts('/workflows') },
      { href: '/agents', label: 'nav.agents', icon: Bot, match: starts('/agents') },
      { href: '/library', label: 'nav.library', icon: BookMarked, match: starts('/library') },
    ],
  },
  {
    id: 'monitor', label: 'shell.groups.monitor', items: [
      { href: '/watch', label: 'nav.watch', icon: Radar, match: starts('/watch') },
      { href: '/graph', label: 'nav.graph', icon: Network, match: starts('/graph') },
    ],
  },
  {
    id: 'admin', label: 'shell.groups.admin', admin: true, items: [
      { href: '/insights', label: 'nav.insights', icon: LineChart, match: starts('/insights'), admin: true },
      { href: '/quality', label: 'nav.quality', icon: Gauge, match: starts('/quality'), admin: true },
      { href: '/governance', label: 'vaultP7.nav.governance', icon: Landmark, match: starts('/governance'), admin: true },
    ],
  },
];

/** Pages outside the primary nav, for the top-bar context line. */
export const SECONDARY_PAGES: { label: string; match: (p: string) => boolean }[] = [
  { label: 'shell.settings', match: starts('/settings') },
  { label: 'assistP7.nav.translate', match: starts('/translate') },
  { label: 'nav.scan', match: starts('/scan') },
  { label: 'assistP7.nav.help', match: starts('/help') },
  { label: 'p11.support.title', match: starts('/support') }, // Phase 11 — B3
  { label: 'adminP7.nav.notifications', match: starts('/notifications') },
];

/** The groups and items this person can see (role, guest and feature-flag rules). */
export function visibleNav(me: Pick<MeDTO, 'role'>, flags: Partial<Record<FeatureKey, boolean>> | undefined, defaults: (k: FeatureKey) => boolean): NavGroup[] {
  const isAdmin = me.role === 'owner' || me.role === 'admin';
  const canCreate = me.role !== 'viewer' && me.role !== 'guest';
  return NAV_GROUPS
    .filter((g) => !g.admin || isAdmin)
    .map((g) => ({
      ...g,
      items: g.items.filter((n) => (me.role === 'guest' ? n.guest : true) && (!n.admin || isAdmin) && (!n.editor || canCreate)
        && (!n.feature || (flags?.[n.feature] ?? defaults(n.feature)))),
    }))
    .filter((g) => g.items.length > 0);
}

/**
 * Phase 13 — A1: the Essentials navigation keeps the core items (plus the page you are on, so it never vanishes)
 * and drops groups left empty. Returns how many items it hid, for the "Show everything" control.
 */
export function essentialsNav(groups: NavGroup[], pathname: string): { groups: NavGroup[]; hidden: number } {
  let hidden = 0;
  const out = groups.map((g) => {
    const items = g.items.filter((i) => i.essential || i.match(pathname));
    hidden += g.items.length - items.length;
    return { ...g, items };
  }).filter((g) => g.items.length > 0);
  return { groups: out, hidden };
}

/** Group label + page label for the current path (top bar). */
export function pageContext(pathname: string): { group?: string; page: string } | null {
  for (const g of NAV_GROUPS) {
    const item = g.items.find((i) => i.match(pathname));
    if (item) return { group: g.label, page: item.label };
  }
  const s = SECONDARY_PAGES.find((x) => x.match(pathname));
  return s ? { page: s.label } : null;
}
