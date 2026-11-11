// Mobile navigation rules (pure, no React): which items sit in the bottom tab bar and which live under "More".
// Mirrors the desktop sidebar's role rules in components/shell/Sidebar.tsx.

export type MobileRole = 'owner' | 'admin' | 'member' | 'viewer' | 'guest';

export interface MobileNavItem {
  key: 'assist' | 'vault' | 'matters' | 'scan' | 'spaces' | 'workflows' | 'agents' | 'library' | 'contracts' | 'chronologies' | 'intake' | 'watch' | 'insights' | 'settings';
  href: string;
  label: string;
}

const ITEM: Record<MobileNavItem['key'], MobileNavItem> = {
  assist: { key: 'assist', href: '/', label: 'Assist' },
  vault: { key: 'vault', href: '/vault', label: 'Vault' },
  matters: { key: 'matters', href: '/matters', label: 'Matters' },
  scan: { key: 'scan', href: '/scan', label: 'Scan' },
  spaces: { key: 'spaces', href: '/spaces', label: 'Spaces' },
  workflows: { key: 'workflows', href: '/workflows', label: 'Workflows' },
  agents: { key: 'agents', href: '/agents', label: 'Agents' },
  library: { key: 'library', href: '/library', label: 'Library' },
  contracts: { key: 'contracts', href: '/contracts', label: 'Contracts' },
  chronologies: { key: 'chronologies', href: '/chronologies', label: 'Chronologies' },
  intake: { key: 'intake', href: '/intake', label: 'Intake' },
  watch: { key: 'watch', href: '/watch', label: 'Watch' },
  insights: { key: 'insights', href: '/insights', label: 'Insights' },
  settings: { key: 'settings', href: '/settings', label: 'Settings' },
};

/** Guests only see the guest-enabled areas (Matters, Spaces). */
const GUEST_ITEMS: MobileNavItem['key'][] = ['matters', 'spaces'];
/** Workspace members, admins and owners. Viewers get everything except Scan, since scanning writes. */
const INTERNAL_ITEMS: MobileNavItem['key'][] = [
  'assist', 'vault', 'matters', 'workflows', 'agents', 'library', 'contracts', 'chronologies', 'intake', 'spaces', 'watch', 'insights', 'settings',
];
const ADMIN_ONLY: MobileNavItem['key'][] = ['insights'];
const TABS_FOR: Record<MobileRole, MobileNavItem['key'][]> = {
  guest: ['matters', 'spaces'],
  viewer: ['assist', 'vault', 'matters'],
  member: ['assist', 'vault', 'matters', 'scan'],
  admin: ['assist', 'vault', 'matters', 'scan'],
  owner: ['assist', 'vault', 'matters', 'scan'],
};

/** Bottom tab bar items, and the items behind "More". The tab bar is never shown on desktop widths. */
export function mobileNav(role: MobileRole): { tabs: MobileNavItem[]; more: MobileNavItem[] } {
  const isAdmin = role === 'owner' || role === 'admin';
  const allowed = (key: MobileNavItem['key']): boolean => {
    if (key === 'scan') return role !== 'viewer' && role !== 'guest'; // scanning writes, so editors only
    if (role === 'guest') return GUEST_ITEMS.includes(key);
    if (ADMIN_ONLY.includes(key)) return isAdmin;
    return INTERNAL_ITEMS.includes(key);
  };
  const tabs = TABS_FOR[role].filter(allowed).map((k) => ITEM[k]);
  const tabKeys = new Set<string>(tabs.map((t) => t.key));
  const more = (role === 'guest' ? [] : [...INTERNAL_ITEMS, 'settings' as const])
    .filter((k, i, all) => all.indexOf(k) === i)
    .filter((k) => allowed(k) && !tabKeys.has(k))
    .map((k) => ITEM[k]);
  // Settings is always reachable from "More", for everyone.
  if (!more.some((m) => m.key === 'settings')) more.push(ITEM.settings);
  return { tabs, more };
}

/** True when the path belongs to the item (the same matching the desktop sidebar uses). */
export function isMobileNavActive(item: MobileNavItem, pathname: string): boolean {
  if (item.key === 'assist') return pathname === '/' || pathname.startsWith('/t/');
  return pathname === item.href || pathname.startsWith(item.href + '/');
}
