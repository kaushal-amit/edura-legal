'use client';
import { useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Inbox, Search } from 'lucide-react';
import type { Paginated, WatchItemDTO, WatchMatchStatus, WatchRelevance } from '@edura/shared';
import { Button, EmptyState, Input, Select, Skeleton } from '@/components/ui';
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
  const [searchDraft, setSearchDraft] = useState(filters.q);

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
  });
  const rows = items.data?.pages.flatMap((pg) => pg.items) ?? [];

  return (
    <section aria-label="Items" className="flex min-h-0 flex-col">
      <form
        className="mb-3 flex flex-wrap items-center gap-2"
        onSubmit={(e) => { e.preventDefault(); onFiltersChange({ ...filters, q: searchDraft.trim() }); }}
      >
        <div className="relative min-w-[180px] flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-fg-subtle" />
          <Input
            aria-label="Search items"
            value={searchDraft}
            onChange={(e) => setSearchDraft(e.target.value)}
            placeholder="Search titles and summaries"
            className="pl-8"
          />
        </div>
        <Select aria-label="Relevance" value={filters.relevance} onChange={(e) => onFiltersChange({ ...filters, relevance: e.target.value as ItemFilters['relevance'] })} className="w-36">
          <option value="">Any relevance</option>
          <option value="high">High</option>
          <option value="medium">Medium</option>
          <option value="low">Low</option>
        </Select>
        <Select aria-label="Status" value={filters.status} onChange={(e) => onFiltersChange({ ...filters, status: e.target.value as ItemFilters['status'] })} className="w-36">
          <option value="">Not dismissed</option>
          <option value="new">Unread</option>
          <option value="read">Read</option>
          <option value="saved">Saved</option>
          <option value="dismissed">Dismissed</option>
        </Select>
      </form>

      {items.isLoading && <div className="space-y-2">{[0, 1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-20 w-full rounded-lg" />)}</div>}

      {items.isError && (
        <EmptyState title="Items could not be loaded" description="Try again in a moment." action={<Button variant="outline" onClick={() => items.refetch()}>Retry</Button>} />
      )}

      {items.data && rows.length === 0 && (
        <EmptyState
          icon={<Inbox className="h-7 w-7" />}
          title={filters.q || filters.relevance || filters.status !== '' ? 'Nothing matches these filters' : 'No items yet'}
          description={
            filters.q || filters.relevance || filters.status !== ''
              ? 'Clear the filters to see more.'
              : 'Feeds are checked every 30 minutes. New items that match this profile appear here with a relevance label and a one-line reason.'
          }
        />
      )}

      <ul className="flex flex-col gap-2" aria-label="Matched items">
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
                  'flex w-full flex-col gap-1.5 rounded-lg border border-border bg-surface px-4 py-3 text-left transition-colors hover:border-border-strong',
                  selected && 'border-accent bg-accent-soft/40',
                )}
              >
                <span className="flex items-center gap-2 text-[11px] text-fg-subtle">
                  <RelevanceChip relevance={r.relevance} />
                  <span className="truncate">{r.item.feedName}</span>
                  {r.item.jurisdiction && <span>· {r.item.jurisdiction}</span>}
                  <span className="ml-auto shrink-0 tabular-nums">{shortDate(r.item.publishedAt ?? r.item.fetchedAt)}</span>
                </span>
                <span className={cn('text-[14px] leading-snug', unread ? 'font-semibold text-fg' : 'font-medium text-fg-muted')}>
                  {unread && <span className="mr-1.5 inline-block h-1.5 w-1.5 translate-y-[-2px] rounded-full bg-accent" aria-label="Unread" />}
                  {r.item.title}
                </span>
                {r.rationale && <span className="line-clamp-2 text-[12.5px] text-fg-muted">{r.rationale}</span>}
                {r.status === 'saved' && <span className="text-[11px] font-medium text-positive">Saved to Vault</span>}
              </button>
            </li>
          );
        })}
      </ul>

      {items.hasNextPage && (
        <div className="mt-3 flex justify-center">
          <Button variant="outline" loading={items.isFetchingNextPage} onClick={() => items.fetchNextPage()}>Load more</Button>
        </div>
      )}
    </section>
  );
}
