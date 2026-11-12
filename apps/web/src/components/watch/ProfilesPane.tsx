'use client';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { MoreHorizontal, Pencil, Plus, Radar, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import type { WatchFeedDTO, WatchProfileDTO } from '@edura/shared';
import { Button, EmptyState, Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger, Skeleton } from '@/components/ui';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import dynamic from 'next/dynamic';
import { errMsg } from './shared';
import { confirmAsync } from '@/components/common/confirm';

// The profile form loads when it is opened.
const ProfileDialog = dynamic(() => import('./ProfileDialog').then((m) => m.ProfileDialog), { ssr: false });

/** Left column: the user's profiles, each with new and high counts. "All items" is the first entry. */
export function ProfilesPane({
  profiles, feeds, loading, selectedId, onSelect,
}: {
  profiles: WatchProfileDTO[] | undefined;
  feeds: WatchFeedDTO[];
  loading: boolean;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
}) {
  const t = useTranslations('watchL.profiles');
  const qc = useQueryClient();
  const [dialog, setDialog] = useState<{ open: boolean; profile: WatchProfileDTO | null }>({ open: false, profile: null });

  const remove = useMutation({
    mutationFn: (id: string) => api.del(`/watch/profiles/${id}`),
    onSuccess: (_d, id) => {
      if (selectedId === id) onSelect(null);
      void qc.invalidateQueries({ queryKey: ['watch'] });
      toast.success(t('deleted'));
    },
    onError: (e) => toast.error(errMsg(e, t('deleteFailed'))),
  });

  const totalNew = (profiles ?? []).reduce((s, p) => s + p.newCount, 0);

  return (
    <nav aria-label={t('watchProfiles')} className="flex min-h-0 flex-col gap-1">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="eyebrow">{t('profiles')}</h2>
        <Button size="sm" variant="secondary" onClick={() => setDialog({ open: true, profile: null })}>
          <Plus className="h-3.5 w-3.5" aria-hidden />{t('newProfile')}
        </Button>
      </div>

      <button
        type="button"
        onClick={() => onSelect(null)}
        aria-current={selectedId === null ? 'true' : undefined}
        className={cn('flex items-center justify-between rounded-md px-2.5 py-2 text-left text-ui transition-colors hover:bg-surface-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]', selectedId === null && 'bg-surface-3 font-medium')}
      >
        <span>{t('allProfiles')}</span>
        {totalNew > 0 && <span className="text-xs font-medium tabular-nums text-accent">{totalNew}</span>}
      </button>

      {loading && <div className="space-y-1.5">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-10 w-full" />)}</div>}

      {profiles?.map((p) => (
        <div key={p.id} className={cn('group flex items-center gap-1 rounded-md pr-1 transition-colors hover:bg-surface-2', selectedId === p.id && 'bg-surface-3 hover:bg-surface-3')}>
          <button
            type="button"
            onClick={() => onSelect(p.id)}
            aria-current={selectedId === p.id ? 'true' : undefined}
            className="min-w-0 flex-1 rounded-md px-2.5 py-2 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
          >
            <span className={cn('block truncate text-ui', selectedId === p.id && 'font-medium')}>{p.name}</span>
            <span className="mt-0.5 block text-2xs text-fg-subtle">
              {t('feedCount', { count: p.feedIds.length })} · {t('digestShort.' + p.digest)}
            </span>
          </button>
          <span className="flex shrink-0 items-center gap-1">
            {p.newCount > 0 && <span className="text-xs font-medium tabular-nums text-accent" title={t('newItems')}>{p.newCount}</span>}
            <Menu>
              <MenuTrigger asChild>
                <button type="button" aria-label={t('actionsFor', { name: p.name })} className="rounded-md p-1 text-fg-subtle opacity-70 hover:bg-surface-3 hover:text-fg group-hover:opacity-100 focus:opacity-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
                  <MoreHorizontal className="h-3.5 w-3.5" />
                </button>
              </MenuTrigger>
              <MenuContent align="end">
                <MenuItem onSelect={() => setDialog({ open: true, profile: p })}><Pencil className="h-3.5 w-3.5" />{t('edit')}</MenuItem>
                <MenuSeparator />
                <MenuItem danger onSelect={() => { void confirmAsync(t('confirmDelete', { name: p.name })).then((ok) => { if (ok) remove.mutate(p.id); }); }}>
                  <Trash2 className="h-3.5 w-3.5" />{t('delete')}
                </MenuItem>
              </MenuContent>
            </Menu>
          </span>
        </div>
      ))}

      {profiles && profiles.length === 0 && !loading && (
        <EmptyState
          icon={<Radar />}
          compact
          title={t('noProfiles')}
          description={t('noProfilesDesc')}
          action={<Button size="sm" onClick={() => setDialog({ open: true, profile: null })}><Plus className="h-3.5 w-3.5" aria-hidden />{t('createProfile')}</Button>}
        />
      )}

      {dialog.open && <ProfileDialog
        open={dialog.open}
        onOpenChange={(open) => setDialog((d) => ({ ...d, open }))}
        profile={dialog.profile}
        feeds={feeds}
        onSaved={(id) => onSelect(id)}
      />}
    </nav>
  );
}
