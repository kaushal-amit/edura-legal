'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useUiStore } from '@/lib/stores/ui';
import { useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import {
  Bot, Briefcase, FileSignature, FileText, FolderLock, Grid3x3, Languages, LifeBuoy, MessageSquare, NotebookPen, PenLine, ScanLine, Scale, Search, Telescope, Workflow,
} from 'lucide-react';
import type { GlobalSearchDTO, SearchResultType } from '@edura/shared';
import { api } from '@/lib/api';
import { useAssistFeature } from '@/lib/assist-p7';
import { useMe } from '@/lib/hooks';
import { usePrefetchRoute } from '@/lib/prefetch';
import { cn } from '@/lib/utils';
import { Spinner, Kbd } from '@/components/ui';

const ICONS: Record<SearchResultType, React.ComponentType<{ className?: string }>> = {
  thread: MessageSquare, project: FolderLock, file: FileText, grid: Grid3x3, workflow: Workflow, agent: Bot,
  matter: Briefcase, contract: FileSignature, document: NotebookPen, chronology: Scale, research: Telescope,
};

interface Row { key: string; title: string; subtitle: string | null; href: string; icon: React.ComponentType<{ className?: string }>; group: string }

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

/**
 * A1 — global search, opened with Ctrl/Cmd+K anywhere in the app shell. Results come from GET /api/search
 * (already filtered by access); Enter or click opens the item. Quick actions cover the Phase 7 pages.
 */
export function CommandPalette() {
  const t = useTranslations('assistP7.search');
  const router = useRouter();
  const enabled = useAssistFeature('global_search');
  const translateOn = useAssistFeature('translate');
  const stylesOn = useAssistFeature('writing_styles');
  const helpOn = useAssistFeature('help');
  // Phase 9: Scan left the primary nav, so it is a quick action here (editors only, as before).
  const role = useMe().data?.role;
  const scanOn = !!role && role !== 'viewer' && role !== 'guest';
  // Open state lives in the UI store: the shell handles Ctrl/Cmd+K and mounts this component on first open.
  const open = useUiStore((s) => s.commandOpen);
  const setOpen = useUiStore((s) => s.setCommandOpen);
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const term = useDebounced(q.trim(), 180);

  useEffect(() => { if (!open) { setQ(''); setActive(0); } }, [open]);

  const results = useQuery({
    queryKey: ['global-search', term],
    queryFn: () => api.get<GlobalSearchDTO>(`/search?q=${encodeURIComponent(term)}`),
    enabled: open && term.length > 0,
    staleTime: 15_000,
  });

  const rows: Row[] = useMemo(() => {
    const actions: Row[] = [
      ...(translateOn ? [{ key: 'a:translate', title: t('actions.translate'), subtitle: null, href: '/translate', icon: Languages, group: t('actions.title') }] : []),
      ...(stylesOn ? [{ key: 'a:styles', title: t('actions.styles'), subtitle: null, href: '/assist/styles', icon: PenLine, group: t('actions.title') }] : []),
      ...(scanOn ? [{ key: 'a:scan', title: t('actions.scan'), subtitle: null, href: '/scan', icon: ScanLine, group: t('actions.title') }] : []),
      ...(helpOn ? [{ key: 'a:help', title: t('actions.help'), subtitle: null, href: '/help', icon: LifeBuoy, group: t('actions.title') }] : []),
    ];
    const needle = term.toLowerCase();
    const shownActions = needle ? actions.filter((a) => a.title.toLowerCase().includes(needle)) : actions;
    const found = (term ? results.data?.groups ?? [] : []).flatMap((g) => g.items.map((i) => ({
      key: `${i.type}:${i.id}`, title: i.title, subtitle: i.subtitle, href: i.href, icon: ICONS[i.type], group: t(`groups.${g.type}`),
    })));
    return [...found, ...shownActions];
  }, [results.data, term, t, translateOn, stylesOn, helpOn, scanOn]);

  useEffect(() => setActive(0), [rows.length, term]);
  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [active]);
  // The highlighted result is the likely next page: warm its code and first query once it stays highlighted.
  const { prefetch } = usePrefetchRoute();
  const activeHref = open ? rows[active]?.href : undefined;
  useEffect(() => {
    if (!activeHref) return;
    const id = setTimeout(() => prefetch(activeHref), 120);
    return () => clearTimeout(id);
  }, [activeHref, prefetch]);

  if (!enabled) return null;

  const go = (r: Row | undefined) => {
    if (!r) return;
    setOpen(false);
    prefetch(r.href, true); // the first query starts with the navigation, not after the page code loads
    router.push(r.href);
  };

  let lastGroup = '';
  return (
    <DialogPrimitive.Root open={open} onOpenChange={setOpen}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="anim-fade-in fixed inset-0 z-40 bg-[var(--overlay)] backdrop-blur-[2px]" />
        <DialogPrimitive.Content
          className="anim-fade-in fixed left-1/2 top-[12vh] z-50 w-[min(640px,calc(100vw-24px))] -translate-x-1/2 overflow-hidden rounded-xl border border-border bg-surface shadow-pop focus:outline-none"
          aria-describedby={undefined}
        >
          <DialogPrimitive.Title className="sr-only">{t('title')}</DialogPrimitive.Title>
          <div className="relative border-b border-border">
            <Search className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-fg-subtle" />
            <input
              autoFocus
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder={t('placeholder')}
              aria-label={t('title')}
              role="combobox"
              aria-expanded
              aria-controls="global-search-list"
              aria-activedescendant={rows[active] ? `gs-${active}` : undefined}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown') { e.preventDefault(); setActive((i) => Math.min(i + 1, rows.length - 1)); }
                else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((i) => Math.max(i - 1, 0)); }
                else if (e.key === 'Enter') { e.preventDefault(); go(rows[active]); }
              }}
              className="h-12 w-full bg-transparent pl-11 pr-12 text-base text-fg placeholder:text-fg-subtle focus:outline-none"
            />
            {results.isFetching && <Spinner className="absolute right-4 top-1/2 h-4 w-4 -translate-y-1/2" />}
          </div>
          <div ref={listRef} id="global-search-list" role="listbox" aria-label={t('results')} className="max-h-[min(440px,60vh)] overflow-y-auto p-1.5">
            {term && results.isError && <p role="alert" className="px-3 py-8 text-center text-ui text-negative">{t('error')}</p>}
            {term && results.isSuccess && rows.length === 0 && <p className="px-3 py-8 text-center text-ui text-fg-muted">{t('empty', { q: term })}</p>}
            {!term && rows.length === 0 && <p className="px-3 py-8 text-center text-ui text-fg-subtle">{t('hint')}</p>}
            {rows.map((r, i) => {
              const header = r.group !== lastGroup ? r.group : null;
              lastGroup = r.group;
              const Icon = r.icon;
              return (
                <div key={r.key}>
                  {header && <div className="eyebrow px-2.5 pb-1.5 pt-3">{header}</div>}
                  <button
                    type="button"
                    id={`gs-${i}`}
                    data-index={i}
                    role="option"
                    aria-selected={i === active}
                    onMouseEnter={() => setActive(i)}
                    onClick={() => go(r)}
                    className={cn('flex w-full items-center gap-3 rounded-md px-2.5 py-2 text-left transition-colors duration-100', i === active ? 'bg-surface-2' : 'hover:bg-surface-2')}
                  >
                    <span className={cn('flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-border bg-surface-raised', i === active ? 'text-accent' : 'text-fg-subtle')}><Icon className="h-4 w-4" /></span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-ui font-medium text-fg">{r.title}</span>
                      {r.subtitle && <span className="block truncate text-xs text-fg-subtle">{r.subtitle}</span>}
                    </span>
                  </button>
                </div>
              );
            })}
          </div>
          <div className="flex items-center justify-between gap-3 border-t border-border bg-surface-raised px-3 py-2 text-2xs text-fg-subtle">
            <span className="min-w-0 truncate">{t('footer')}</span>
            <Kbd>Esc</Kbd>
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
