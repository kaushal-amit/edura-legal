'use client';
// Phase 5 — Live sync status for DMS folder syncs (Drive channels, Graph subscriptions). Owned by agent L.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Radio, RadioTower } from 'lucide-react';
import type { DmsLiveStatusDTO, DmsSyncDTO } from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { Badge, Button, Tooltip } from '@/components/ui';

export type DmsLive = DmsLiveStatusDTO & { errors: Array<{ syncId: string; error: string; at: string }> };

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : 'never');

export function useDmsLive() {
  return useQuery({ queryKey: ['dms', 'live'], queryFn: () => api.get<DmsLive>('/dms/live'), refetchInterval: 60_000 });
}

/** One line above the sync list: whether change notifications can reach this server. */
export function LiveSyncNote({ live }: { live: DmsLive | undefined }) {
  if (!live) return null;
  if (live.pushEnabled) {
    return (
      <p className="mb-2 flex items-center gap-1.5 text-xs text-fg-muted">
        <RadioTower className="h-3.5 w-3.5 text-positive" aria-hidden />
        Live updates are on: changes in Drive and SharePoint start a sync within seconds. Schedules still run as a fallback; manual-only syncs get no live updates.
      </p>
    );
  }
  return (
    <p className="mb-2 flex items-center gap-1.5 text-xs text-fg-muted">
      <Radio className="h-3.5 w-3.5" aria-hidden /> Live updates are off. {live.reason}
    </p>
  );
}

/** Badge (and "Reconnect live updates" for errors) for one sync. */
export function LiveSyncBadge({ sync, live }: { sync: DmsSyncDTO; live: DmsLive | undefined }) {
  const qc = useQueryClient();
  const rewatch = useMutation({
    mutationFn: () => api.post<{ outcome: string; error: string | null }>(`/dms/syncs/${sync.id}/watch`),
    onSuccess: (r) => {
      if (r.error) toast.error(`Live updates could not be turned on: ${r.error.slice(0, 160)}`);
      else toast.success('Live updates are on for this sync');
      qc.invalidateQueries({ queryKey: ['dms', 'live'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  if (!live?.pushEnabled || sync.schedule === 'manual') return null;
  const w = live.watches.find((x) => x.syncId === sync.id);
  const err = live.errors.find((x) => x.syncId === sync.id);
  if (w?.status === 'active' && !err) {
    return (
      <Tooltip content={`Renews automatically before ${when(w.expiresAt)}. ${w.notifications} notification${w.notifications === 1 ? '' : 's'}; last ${when(w.lastNotificationAt)}.`}>
        <span><Badge tone="positive">Live</Badge></span>
      </Tooltip>
    );
  }
  return (
    <span className="flex items-center gap-1.5">
      <Tooltip content={err?.error ?? (w ? `The watch ${w.status === 'expired' ? 'expired' : 'stopped'}; it is replaced on the next check.` : 'Starts after the first sync.')}>
        <span><Badge tone={err ? 'negative' : 'neutral'}>{err ? 'Live: error' : w ? 'Live: renewing' : 'Live: pending'}</Badge></span>
      </Tooltip>
      {(err || w) && sync.mine && (
        <Button size="sm" variant="ghost" loading={rewatch.isPending} onClick={() => rewatch.mutate()}>Retry</Button>
      )}
    </span>
  );
}
