'use client';
import { useTranslations } from 'next-intl';
import { Suspense, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { Settings2 } from 'lucide-react';
import type { WatchFeedDTO, WatchItemDTO, WatchProfileDTO } from '@edura/shared';
import { Button, EmptyState, PageHeader, PageSkeleton } from '@/components/ui';
import { ItemDetail } from '@/components/watch/ItemDetail';
import { DEFAULT_ITEM_FILTERS, ItemsPane, type ItemFilters } from '@/components/watch/ItemsPane';
import { ProfilesPane } from '@/components/watch/ProfilesPane';
import { api } from '@/lib/api';
import dynamic from 'next/dynamic';
import { isAdminRole, useMe } from '@/lib/hooks';

// Feed management (admins only) loads when opened.
const FeedsDialog = dynamic(() => import('@/components/watch/FeedsDialog').then((m) => m.FeedsDialog), { ssr: false });

export default function WatchPage() {
  return (
    <Suspense fallback={<PageSkeleton variant="list" />}>
      <WatchView />
    </Suspense>
  );
}

function WatchView() {
  const t = useTranslations('watchL.page');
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
      <div className="px-4 py-10 sm:px-8">
        <EmptyState title={t('guestTitle')} description={t('guestDesc')} />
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
        title={t('title')}
        subtitle={t('subtitle')}
        actions={isAdmin && (
          <Button variant="secondary" onClick={() => setFeedsOpen(true)}>
            <Settings2 className="h-4 w-4" aria-hidden />{t('manageFeeds')}
          </Button>
        )}
      />

      <div className="grid min-h-0 flex-1 grid-cols-1 grid-rows-[auto_minmax(0,1fr)] md:grid-cols-[200px_minmax(0,1fr)] md:grid-rows-none xl:grid-cols-[220px_minmax(0,1fr)_420px]">
        <aside className="max-h-[32dvh] min-h-0 overflow-auto border-b border-border bg-surface-raised px-3 py-4 md:max-h-none md:border-b-0 md:border-r">
          <ProfilesPane
            profiles={profiles.data}
            feeds={feeds.data ?? []}
            loading={profiles.isLoading}
            selectedId={profileId}
            onSelect={selectProfile}
          />
        </aside>

        <main className="min-h-0 overflow-auto px-4 py-5 sm:px-6">
          {profiles.data && profiles.data.length === 0 && !profiles.isLoading ? (
            <EmptyState
              title={t('startTitle')}
              description={t('startDesc')}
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
            className="fixed inset-y-0 right-0 z-30 flex w-[min(440px,100vw)] flex-col overflow-auto border-l border-border bg-surface p-5 shadow-pop anim-sheet-right xl:static xl:z-auto xl:w-auto xl:shadow-none"
            aria-label={t('selectedItem')}
          >
            <ItemDetail key={selected.matchId} row={selected} onClose={() => setSelected(null)} />
          </aside>
        )}
      </div>

      {isAdmin && feeds.data && feedsOpen && (
        <FeedsDialog open={feedsOpen} onOpenChange={setFeedsOpen} feeds={feeds.data} />
      )}
    </div>
  );
}
