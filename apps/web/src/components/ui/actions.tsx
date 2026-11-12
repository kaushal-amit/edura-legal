'use client';
/**
 * Action helpers: OverflowActions (a "More" menu) and ActionBar / Toolbar (one row of actions that never wraps;
 * whatever does not fit collapses into "More").
 */
import * as React from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { MoreHorizontal } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button, buttonVariants, type ButtonSize, type ButtonVariant } from './button';
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from './menu';

export interface ActionItem {
  /** Stable key. */
  id: string;
  label: string;
  icon?: React.ReactNode;
  onSelect?: () => void;
  /** Renders a link instead of a button. */
  href?: string;
  /** Inline button style (ActionBar). Default 'secondary'; use 'primary' for the one primary action. */
  variant?: ButtonVariant;
  disabled?: boolean;
  loading?: boolean;
  /** Destructive: red text in the menu. */
  danger?: boolean;
  /** Skip entirely (handy for role / feature gating inline). */
  hidden?: boolean;
  /** Always put this one in the "More" menu, even when there is room. */
  overflow?: boolean;
  /** Inline as an icon-only button (label becomes the tooltip / aria-label). */
  iconOnly?: boolean;
  /** Draw a separator above this item inside the menu. */
  separatorBefore?: boolean;
  /** Higher stays inline longer when space runs out. The primary action is always kept first. */
  priority?: number;
}

function MenuEntries({ items }: { items: ActionItem[] }) {
  return (
    <>
      {items.map((a, i) => (
        <React.Fragment key={a.id}>
          {a.separatorBefore && i > 0 && <MenuSeparator />}
          {a.href ? (
            <MenuItem asChild danger={a.danger} disabled={a.disabled}>
              <Link href={a.href}>{a.icon && <span className="text-fg-subtle [&_svg]:h-4 [&_svg]:w-4">{a.icon}</span>}{a.label}</Link>
            </MenuItem>
          ) : (
            <MenuItem danger={a.danger} disabled={a.disabled || a.loading} onSelect={() => a.onSelect?.()}>
              {a.icon && <span className={cn('[&_svg]:h-4 [&_svg]:w-4', !a.danger && 'text-fg-subtle')}>{a.icon}</span>}
              {a.label}
            </MenuItem>
          )}
        </React.Fragment>
      ))}
    </>
  );
}

/** A "More" (⋯) menu for secondary actions. Renders nothing when every action is hidden. */
export function OverflowActions({ actions, label, align = 'end', size = 'icon', variant = 'ghost', className }: {
  actions: ActionItem[]; label?: string; align?: 'start' | 'center' | 'end'; size?: 'icon' | 'icon-sm' | 'sm' | 'md';
  variant?: ButtonVariant; className?: string;
}) {
  const t = useTranslations('ui');
  const items = actions.filter((a) => !a.hidden);
  if (!items.length) return null;
  const text = label ?? t('moreActions');
  const iconOnly = size === 'icon' || size === 'icon-sm';
  return (
    <Menu>
      <MenuTrigger asChild>
        <Button variant={variant} size={size} aria-label={text} title={iconOnly ? text : undefined} className={className}>
          <MoreHorizontal className="h-4 w-4" />
          {!iconOnly && t('more')}
        </Button>
      </MenuTrigger>
      <MenuContent align={align} className="w-56">
        <MenuEntries items={items} />
      </MenuContent>
    </Menu>
  );
}

function InlineAction({ a, size }: { a: ActionItem; size: 'sm' | 'md' }) {
  const variant = a.variant ?? 'secondary';
  const btnSize: ButtonSize = a.iconOnly ? (size === 'sm' ? 'icon-sm' : 'icon') : size;
  const content = (
    <>
      {a.icon}
      {!a.iconOnly && a.label}
    </>
  );
  if (a.href) {
    return (
      <Link href={a.href} aria-label={a.iconOnly ? a.label : undefined} title={a.iconOnly ? a.label : undefined}
        aria-disabled={a.disabled || undefined} className={buttonVariants({ variant, size: btnSize })}>
        {content}
      </Link>
    );
  }
  return (
    <Button variant={variant} size={btnSize} onClick={a.onSelect} disabled={a.disabled} loading={a.loading}
      aria-label={a.iconOnly ? a.label : undefined} title={a.iconOnly ? a.label : undefined}>
      {content}
    </Button>
  );
}

/**
 * One row of actions that never wraps. Actions that do not fit (or have `overflow: true`) move into a "More" menu,
 * measured live as the row resizes. `leading` (search box, filters, segmented control) sits on the left and does
 * not collapse. Put the primary action first in `actions` and give it variant 'primary'.
 */
export function ActionBar({ actions, leading, className, size = 'sm', align = 'end', moreLabel, moreVariant = 'secondary' }: {
  actions: ActionItem[]; leading?: React.ReactNode; className?: string; size?: 'sm' | 'md'; align?: 'start' | 'end'; moreLabel?: string;
  /** Style of the "More" button; use 'ghost' when the inline actions are ghost buttons. */
  moreVariant?: 'secondary' | 'ghost';
}) {
  const visible = actions.filter((a) => !a.hidden);
  const candidates = visible.filter((a) => !a.overflow);
  const rowRef = React.useRef<HTMLDivElement>(null);
  const leadRef = React.useRef<HTMLDivElement>(null);
  const measureRef = React.useRef<HTMLDivElement>(null);
  const [fit, setFit] = React.useState<Set<string> | null>(null);
  const key = candidates.map((a) => `${a.id}:${a.label}:${a.iconOnly ? 1 : 0}`).join('|');

  React.useLayoutEffect(() => {
    const row = rowRef.current;
    const measure = measureRef.current;
    if (!row || !measure) return;
    const compute = () => {
      const gap = 8;
      const moreW = size === 'sm' ? 28 : 32;
      const widths = new Map<string, number>();
      measure.querySelectorAll<HTMLElement>('[data-action-id]').forEach((el) => widths.set(el.dataset.actionId!, el.offsetWidth));
      const rowW = row.clientWidth;
      const total = candidates.reduce((s, a) => s + (widths.get(a.id) ?? 0) + gap, 0) - gap;
      // The leading block (search, filters) gives way first: the primary action and "More" always stay visible.
      const leadNatural = leadRef.current ? leadRef.current.offsetWidth + 12 : 0;
      const forcedOverflow = visible.length > candidates.length;
      if (leadNatural + total + (forcedOverflow ? moreW + gap : 0) <= rowW) { setFit(new Set(candidates.map((a) => a.id))); return; }
      const primary = candidates.find((a) => a.variant === 'primary');
      const required = (primary ? (widths.get(primary.id) ?? 0) + gap : 0) + moreW;
      const avail = rowW - Math.min(leadNatural, Math.max(0, rowW - required));
      // Keep the primary first, then by priority, then in the given order.
      const order = candidates.map((a, i) => ({ a, i })).sort((x, y) =>
        Number(y.a.variant === 'primary') - Number(x.a.variant === 'primary') || (y.a.priority ?? 0) - (x.a.priority ?? 0) || x.i - y.i);
      let used = moreW;
      const keep = new Set<string>();
      for (const { a } of order) {
        const w = (widths.get(a.id) ?? 0) + gap;
        if (used + w > avail && !(a === primary && keep.size === 0)) break;
        used += w;
        keep.add(a.id);
      }
      setFit(keep);
    };
    compute();
    const ro = new ResizeObserver(compute);
    ro.observe(row);
    if (leadRef.current) ro.observe(leadRef.current);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, size, visible.length]);

  const inline = candidates.filter((a) => (fit ? fit.has(a.id) : true));
  const rest = visible.filter((a) => a.overflow || (fit ? !fit.has(a.id) : false));

  return (
    <div ref={rowRef} className={cn('relative flex min-h-8 min-w-0 flex-1 flex-nowrap items-center gap-3 overflow-hidden', className)}>
      {leading && (
        // The outer box may shrink (and clip) when space runs out; the inner box keeps the natural width for measuring.
        <div className="min-w-0 shrink overflow-hidden">
          <div ref={leadRef} className="flex w-max items-center gap-2">{leading}</div>
        </div>
      )}
      <div className={cn('flex shrink-0 flex-nowrap items-center gap-2', align === 'end' && 'ml-auto')}>
        {inline.map((a) => <InlineAction key={a.id} a={a} size={size} />)}
        {rest.length > 0 && <OverflowActions actions={rest} size={size === 'sm' ? 'icon-sm' : 'icon'} variant={moreVariant} label={moreLabel} />}
      </div>
      {/* Off-screen copy used only to measure each action's natural width. */}
      <div ref={measureRef} aria-hidden className="pointer-events-none invisible absolute left-0 top-0 flex h-0 w-max gap-2 overflow-hidden" inert>
        {candidates.map((a) => (
          <span key={a.id} data-action-id={a.id} className="inline-flex shrink-0"><InlineAction a={a} size={size} /></span>
        ))}
      </div>
    </div>
  );
}
/** Alias of ActionBar. */
export const Toolbar = ActionBar;

/** A thin vertical divider between groups inside a toolbar row. */
export function ToolbarSeparator({ className }: { className?: string }) {
  return <span aria-hidden className={cn('mx-1 h-5 w-px shrink-0 bg-border', className)} />;
}
