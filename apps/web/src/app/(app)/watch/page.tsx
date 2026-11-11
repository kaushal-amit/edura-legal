'use client';
import { Suspense, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { Settings2 } from 'lucide-react';
import type { WatchFeedDTO, WatchItemDTO, WatchProfileDTO } from '@edura/shared';
import { Button, EmptyState, PageHeader, Skeleton } from '@/components/ui';
import { ItemDetail } from '@/components/watch/ItemDetail';
import { FeedsDialog } from '@/components/watch/FeedsDialog';
import { DEFAULT_ITEM_FILTERS, ItemsPane, type ItemFilters } from '@/components/watch/ItemsPane';
import { ProfilesPane } from '@/components/watch/ProfilesPane';
import { api } from '@/lib/api';
import { isAdminRole, useMe } from '@/lib/hooks';

export default function WatchPage() {
  return (
    <Suspense fallback={<div className="p-8"><Skeleton className="h-8 w-48" /></div>}>
      <WatchView />
    </Suspense>
  );
}

function WatchView() {
  const params = useSearchParams();
  const me = useMe();
  const isAdmin = isAdminRole(me.data?.role);
  const [profileId, setProfileId] = useState<string | null>(params.get('profile'));
  const [filters, setFilters] = useState<ItemFilters>(DEFAULT_ITEM_FILTERS);
  const [selected, setSelected] = useState<WatchItemDTO | null>(null);
  const [feedsOpen, setFeedsOpen] = useState(false);

  const profiles = useQuery({ queryKey: ['watch', 'profiles'], queryFn: () => api.get<WatchProfileDTO[]>('/watch/profiles'), enabled: me.data?.role !== 'guest' });
  const feeds = useQuery({ queryKey: ['watch', 'feeds'], queryFn: () => api.get<WatchFeedDTO[]>('/watch/feeds'), enabled: me.data?.role !== 'guest' });

  if (me.data?.role === 'guest') {
    return (
      <div className="px-4 sm:px-8 py-10">
        <EmptyState title="Watch is not available to guests" description="Ask a member of your firm if you need a regulatory update shared with you." />
      </div>
    );
  }

  const selectProfile = (id: string | null) => {
    setProfileId(id);
    setSelected(null);
  };

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <PageHeader
        title="Watch"
        subtitle="New regulator and court items, scored against what your team tracks."
        actions={isAdmin && (
          <Button variant="secondary" onClick={() => setFeedsOpen(true)}>
            <Settings2 className="h-4 w-4" />Manage feeds
          </Button>
        )}
      />

      <div className="grid min-h-0 flex-1 grid-cols-1 grid-rows-[auto_minmax(0,1fr)] md:grid-cols-[200px_minmax(0,1fr)] md:grid-rows-none xl:grid-cols-[220px_minmax(0,1fr)_420px]">
        <aside className="max-h-[32vh] min-h-0 overflow-auto border-b border-border px-3 py-4 md:max-h-none md:border-b-0 md:border-r">
          <ProfilesPane
            profiles={profiles.data}
            feeds={feeds.data ?? []}
            loading={profiles.isLoading}
            selectedId={profileId}
            onSelect={selectProfile}
          />
        </aside>

        <main className="min-h-0 overflow-auto px-6 py-4">
          {profiles.data && profiles.data.length === 0 && !profiles.isLoading ? (
            <EmptyState
              title="Start with a profile"
              description="A profile is a short description of what your team tracks, for example “US privacy rules affecting SaaS clients; FTC enforcement”. Items from the feeds you pick are scored against it, and high matches notify you."
            />
          ) : (
            <ItemsPane
              profileId={profileId}
              filters={filters}
              onFiltersChange={setFilters}
              selectedMatchId={selected?.matchId ?? null}
              onSelect={setSelected}
            />
          )}
        </main>

        {selected && (
          <aside
            className="fixed inset-y-0 right-0 z-30 flex w-[min(440px,100vw)] flex-col overflow-auto border-l border-border bg-surface p-5 shadow-pop xl:static xl:z-auto xl:w-auto xl:shadow-none"
            aria-label="Selected item"
          >
            <ItemDetail key={selected.matchId} row={selected} onClose={() => setSelected(null)} />
          </aside>
        )}
      </div>

      {isAdmin && feeds.data && (
        <FeedsDialog open={feedsOpen} onOpenChange={setFeedsOpen} feeds={feeds.data} />
      )}
    </div>
  );
}
