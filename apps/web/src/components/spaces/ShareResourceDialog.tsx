'use client';
import { useMemo, useState } from 'react';
import { FileSignature, FolderClosed, LayoutGrid, MessageSquare, Briefcase, Search } from 'lucide-react';
import { SPACE_RESOURCE_TYPES, type SharePermission, type SpaceDetailDTO, type SpaceResourceType } from '@edura/shared';
import { Badge, Button, Dialog, DialogContent, EmptyState, Field, Input, Select, Skeleton, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { RESOURCE_LABELS, useShareable, useSpaceAction, type ShareableResource } from './api';

export const RESOURCE_ICONS: Record<SpaceResourceType, typeof FolderClosed> = {
  project: FolderClosed, thread: MessageSquare, grid: LayoutGrid, matter: Briefcase, contract: FileSignature,
};

export function ShareResourceDialog({ space, open, onOpenChange }: { space: SpaceDetailDTO; open: boolean; onOpenChange: (o: boolean) => void }) {
  const items = useShareable(space.id, open);
  const [type, setType] = useState<SpaceResourceType | 'all'>('all');
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<ShareableResource | null>(null);
  const [permission, setPermission] = useState<SharePermission>('view');
  const [note, setNote] = useState('');
  const share = useSpaceAction(space.id, () => api.post<SpaceDetailDTO>(`/spaces/${space.id}/resources`, {
    resourceType: picked!.resourceType, resourceId: picked!.resourceId, permission, note: note.trim() || undefined,
  }), 'Shared. Waiting for approval where needed.');

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (items.data ?? []).filter((r) => (type === 'all' || r.resourceType === type) && (!needle || r.title.toLowerCase().includes(needle)));
  }, [items.data, q, type]);

  const close = () => { setPicked(null); setNote(''); setPermission('view'); onOpenChange(false); };
  const twoSided = space.requireGuestApproval && space.guestCount > 0;

  return (
    <Dialog open={open} onOpenChange={(o) => (o ? onOpenChange(true) : close())}>
      <DialogContent title="Share into this space" className="w-[min(640px,calc(100vw-32px))]"
        description={twoSided
          ? `Guests from ${space.counterpartyName || 'the external party'} see it only after a host and a guest approve.`
          : 'Members see it as soon as a host approves.'}>
        <div className="flex flex-col gap-4">
          <div className="flex gap-2">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-fg-subtle" />
              <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search your resources" className="pl-8" aria-label="Search your resources" />
            </div>
            <Select value={type} onChange={(e) => setType(e.target.value as SpaceResourceType | 'all')} aria-label="Resource type" className="w-40">
              <option value="all">All types</option>
              {SPACE_RESOURCE_TYPES.map((t) => <option key={t} value={t}>{RESOURCE_LABELS[t]}s</option>)}
            </Select>
          </div>
          <div className="max-h-72 overflow-y-auto rounded-md border border-border" role="listbox" aria-label="Your resources">
            {items.isLoading ? (
              <div className="space-y-2 p-3">{[1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-8" />)}</div>
            ) : filtered.length === 0 ? (
              <EmptyState title="Nothing to share" description="Only resources you own can be shared into a space." />
            ) : (
              <ul className="divide-y divide-border">
                {filtered.map((r) => {
                  const Icon = RESOURCE_ICONS[r.resourceType];
                  const selected = picked?.resourceId === r.resourceId && picked.resourceType === r.resourceType;
                  return (
                    <li key={`${r.resourceType}:${r.resourceId}`}>
                      <button
                        type="button" role="option" aria-selected={selected} disabled={r.alreadyShared}
                        onClick={() => setPicked(r)}
                        className={cn('flex w-full items-center gap-3 px-3 py-2 text-left text-[13px] transition-colors hover:bg-surface-2 focus-visible:bg-surface-2 focus-visible:outline-none disabled:opacity-50',
                          selected && 'bg-accent-soft')}
                      >
                        <Icon className="h-4 w-4 shrink-0 text-fg-subtle" />
                        <span className="min-w-0 flex-1 truncate">{r.title || 'Untitled'}</span>
                        <span className="text-[11px] text-fg-subtle">{RESOURCE_LABELS[r.resourceType]}</span>
                        {r.alreadyShared && <Badge>Already shared</Badge>}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
          <div className="grid grid-cols-[180px_1fr] gap-3">
            <Field label="Permission" htmlFor="share-perm">
              <Select id="share-perm" value={permission} onChange={(e) => setPermission(e.target.value as SharePermission)}>
                <option value="view">Can view</option>
                <option value="edit">Can edit</option>
              </Select>
            </Field>
            <Field label="Note to approvers (optional)" htmlFor="share-note">
              <Textarea id="share-note" value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)} className="min-h-9" placeholder="Why this is being shared" />
            </Field>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={close}>Cancel</Button>
            <Button disabled={!picked} loading={share.isPending} onClick={() => share.mutate(undefined, { onSuccess: close })}>Request share</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
