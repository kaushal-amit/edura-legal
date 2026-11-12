'use client';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query';
import { Inbox, Search } from 'lucide-react';
import type { Paginated, WatchItemDTO, WatchMatchStatus, WatchRelevance } from '@edura/shared';
import { Button, EmptyState, ErrorState, Input, Select, Skeleton } from '@/components/ui';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { RelevanceChip, shortDate } from './shared';

export interface ItemFilters {
  relevance: WatchRelevance | '';
  status: WatchMatchStatus | '';
  q: string;
}

export const DEFAULT_ITEM_FILTERS: ItemFilters = { relevance: '', status: '', q: '' };

/** Centre column: the matched items for the selected profile, with filters and paging. */
export function ItemsPane({
  profileId, filters, onFiltersChange, selectedMatchId, onSelect,
}: {
  profileId: string | null;
  filters: ItemFilters;
  onFiltersChange: (f: ItemFilters) => void;
  selectedMatchId: string | null;
  onSelect: (item: WatchItemDTO) => void;
}) {
  const t = useTranslations('watchL.items');
  const tsh = useTranslations('watchL.shared');
  const [searchDraft, setSearchDraft] = useState(filters.q);
  // Search as you type (debounced); Enter applies at once.
  useEffect(() => {
    const q = searchDraft.trim();
    if (q === filters.q) return;
    const id = setTimeout(() => onFiltersChange({ ...filters, q }), 250);
    return () => clearTimeout(id);
  }, [searchDraft]); // eslint-disable-line react-hooks/exhaustive-deps

  const items = useInfiniteQuery({
    queryKey: ['watch', 'items', { profileId, ...filters }],
    initialPageParam: '',
    queryFn: ({ pageParam }) => {
      const p = new URLSearchParams({ limit: '50' });
      if (profileId) p.set('profileId', profileId);
      if (filters.relevance) p.set('relevance', filters.relevance);
      if (filters.status) p.set('status', filters.status);
      if (filters.q) p.set('q', filters.q);
      if (pageParam) p.set('cursor', pageParam);
      return api.get<Paginated<WatchItemDTO>>(`/watch/items?${p.toString()}`);
    },
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    // Keep the current rows while a new filter or search loads.
    placeholderData: keepPreviousData,
  });
  const rows = items.data?.pages.flatMap((pg) => pg.items) ?? [];

  return (
    <section aria-label={t('items')} className="flex min-h-0 flex-col">
      <form method="post"
        className="mb-3 flex flex-wrap items-center gap-2"
        onSubmit={(e) => { e.preventDefault(); onFiltersChange({ ...filters, q: searchDraft.trim() }); }}
      >
        <div className="relative min-w-[180px] flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-fg-subtle" aria-hidden />
          <Input
            type="search"
            aria-label={t('searchItems')}
            value={searchDraft}
            onChange={(e) => setSearchDraft(e.target.value)}
            placeholder={t('searchPlaceholder')}
            className="pl-8"
          />
        </div>
        <Select aria-label={t('relevance')} value={filters.relevance} onChange={(e) => onFiltersChange({ ...filters, relevance: e.target.value as ItemFilters['relevance'] })} className="w-36">
          <option value="">{t('anyRelevance')}</option>
          <option value="high">{t('high')}</option>
          <option value="medium">{t('medium')}</option>
          <option value="low">{t('low')}</option>
        </Select>
        <Select aria-label={t('status')} value={filters.status} onChange={(e) => onFiltersChange({ ...filters, status: e.target.value as ItemFilters['status'] })} className="w-36">
          <option value="">{t('notDismissed')}</option>
          <option value="new">{t('unread')}</option>
          <option value="read">{t('read')}</option>
          <option value="saved">{t('saved')}</option>
          <option value="dismissed">{t('dismissed')}</option>
        </Select>
      </form>

      {items.isLoading && <div className="space-y-2">{[0, 1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-20 w-full rounded-lg" />)}</div>}

      {items.isError && (
        <ErrorState title={t('loadFailed')} description={t('loadFailedDesc')} onRetry={() => items.refetch()} />
      )}

      {items.data && rows.length === 0 && (
        <EmptyState
          icon={<Inbox />}
          title={filters.q || filters.relevance || filters.status !== '' ? t('noMatch') : t('noItems')}
          description={
            filters.q || filters.relevance || filters.status !== ''
              ? t('clearFilters')
              : t('noItemsDesc')
          }
        />
      )}

      <ul className={cn('flex flex-col gap-2.5 transition-opacity', items.isPlaceholderData && 'opacity-60')} aria-label={t('matchedItems')} aria-busy={items.isPlaceholderData || undefined}>
        {rows.map((r) => {
          const selected = r.matchId === selectedMatchId;
          const unread = r.status === 'new';
          return (
            <li key={r.matchId}>
              <button
                type="button"
                onClick={() => onSelect(r)}
                aria-current={selected ? 'true' : undefined}
                className={cn(
                  'flex w-full flex-col gap-1.5 rounded-lg border border-border bg-surface px-4 py-3 text-left shadow-card transition-all hover:border-border-strong hover:shadow-raised focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]',
                  selected && 'border-accent bg-accent-soft/40',
                )}
              >
                <span className="flex items-center gap-2 text-xs text-fg-subtle">
                  <RelevanceChip relevance={r.relevance} />
                  <span className="truncate">{r.item.feedName}</span>
                  {r.item.jurisdiction && <span>· {r.item.jurisdiction}</span>}
                  <span className="ml-auto shrink-0 tabular-nums">{shortDate(r.item.publishedAt ?? r.item.fetchedAt, tsh('noDate'))}</span>
                </span>
                <span className={cn('text-sm leading-snug', unread ? 'font-semibold text-fg' : 'font-medium text-fg-muted')}>
                  {unread && <span className="mr-1.5 inline-block h-1.5 w-1.5 translate-y-[-2px] rounded-full bg-accent" aria-label={t('unreadLabel')} />}
                  {r.item.title}
                </span>
                {r.rationale && <span className="line-clamp-2 text-xs leading-relaxed text-fg-muted">{r.rationale}</span>}
                {r.status === 'saved' && <span className="text-xs font-medium text-positive">{t('savedToVault')}</span>}
              </button>
            </li>
          );
        })}
      </ul>

      {items.hasNextPage && (
        <div className="mt-3 flex justify-center">
          <Button variant="secondary" loading={items.isFetchingNextPage} onClick={() => items.fetchNextPage()}>{t('loadMore')}</Button>
        </div>
      )}
    </section>
  );
}
