'use client';
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { MoreHorizontal, Pencil, Plus, Radar, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import type { WatchFeedDTO, WatchProfileDTO } from '@edura/shared';
import { Button, EmptyState, Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger, Skeleton } from '@/components/ui';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { ProfileDialog } from './ProfileDialog';
import { errMsg } from './shared';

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
  const qc = useQueryClient();
  const [dialog, setDialog] = useState<{ open: boolean; profile: WatchProfileDTO | null }>({ open: false, profile: null });

  const remove = useMutation({
    mutationFn: (id: string) => api.del(`/watch/profiles/${id}`),
    onSuccess: (_d, id) => {
      if (selectedId === id) onSelect(null);
      void qc.invalidateQueries({ queryKey: ['watch'] });
      toast.success('Profile deleted');
    },
    onError: (e) => toast.error(errMsg(e, 'Could not delete the profile')),
  });

  const totalNew = (profiles ?? []).reduce((s, p) => s + p.newCount, 0);

  return (
    <nav aria-label="Watch profiles" className="flex min-h-0 flex-col gap-1">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="text-[11px] font-medium uppercase tracking-wide text-fg-subtle">Profiles</h2>
        <Button size="sm" variant="secondary" onClick={() => setDialog({ open: true, profile: null })}>
          <Plus className="h-3.5 w-3.5" />New profile
        </Button>
      </div>

      <button
        type="button"
        onClick={() => onSelect(null)}
        aria-current={selectedId === null ? 'true' : undefined}
        className={cn('flex items-center justify-between rounded-md px-2.5 py-2 text-left text-[13px] hover:bg-surface-2', selectedId === null && 'bg-surface-2 font-medium')}
      >
        <span>All profiles</span>
        {totalNew > 0 && <span className="rounded-full bg-accent-soft px-1.5 text-[11px] text-accent">{totalNew}</span>}
      </button>

      {loading && <div className="space-y-1.5">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-10 w-full" />)}</div>}

      {profiles?.map((p) => (
        <div key={p.id} className={cn('group flex items-center gap-1 rounded-md pr-1 hover:bg-surface-2', selectedId === p.id && 'bg-surface-2')}>
          <button
            type="button"
            onClick={() => onSelect(p.id)}
            aria-current={selectedId === p.id ? 'true' : undefined}
            className="min-w-0 flex-1 rounded-md px-2.5 py-2 text-left"
          >
            <span className={cn('block truncate text-[13px]', selectedId === p.id && 'font-medium')}>{p.name}</span>
            <span className="mt-0.5 block text-[11px] text-fg-subtle">
              {p.feedIds.length} {p.feedIds.length === 1 ? 'feed' : 'feeds'} · {p.digest === 'off' ? 'no digest' : `${p.digest} digest`}
            </span>
          </button>
          <span className="flex shrink-0 items-center gap-1">
            {p.newCount > 0 && <span className="rounded-full bg-accent-soft px-1.5 text-[11px] text-accent" title="New items">{p.newCount}</span>}
            <Menu>
              <MenuTrigger asChild>
                <button type="button" aria-label={`Actions for ${p.name}`} className="rounded p-1 text-fg-subtle opacity-70 hover:bg-surface-3 hover:text-fg group-hover:opacity-100 focus:opacity-100">
                  <MoreHorizontal className="h-3.5 w-3.5" />
                </button>
              </MenuTrigger>
              <MenuContent align="end">
                <MenuItem onSelect={() => setDialog({ open: true, profile: p })}><Pencil className="h-3.5 w-3.5" />Edit</MenuItem>
                <MenuSeparator />
                <MenuItem danger onSelect={() => { if (window.confirm(`Delete the profile "${p.name}"? Its matches are removed too.`)) remove.mutate(p.id); }}>
                  <Trash2 className="h-3.5 w-3.5" />Delete
                </MenuItem>
              </MenuContent>
            </Menu>
          </span>
        </div>
      ))}

      {profiles && profiles.length === 0 && !loading && (
        <EmptyState
          icon={<Radar className="h-7 w-7" />}
          title="No profiles yet"
          description="A profile describes what your team tracks. Matching items from the regulator feeds appear here."
          action={<Button size="sm" onClick={() => setDialog({ open: true, profile: null })}><Plus className="h-3.5 w-3.5" />Create a profile</Button>}
        />
      )}

      <ProfileDialog
        open={dialog.open}
        onOpenChange={(open) => setDialog((d) => ({ ...d, open }))}
        profile={dialog.profile}
        feeds={feeds}
        onSaved={(id) => onSelect(id)}
      />
    </nav>
  );
}
