'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Archive, ChevronLeft, LayoutTemplate, MoreHorizontal, Pencil, Share2, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { SpaceDetailDTO } from '@edura/shared';
import {
  Badge, Button, Dialog, DialogContent, EmptyState, Field, Input, Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger,
  Skeleton, Switch, Tabs, TabsContent, TabsList, TabsTrigger, Textarea,
} from '@/components/ui';
import { api } from '@/lib/api';
import { errorMessage, useMe } from '@/lib/hooks';
import { useSpace, useSpaceAction } from '@/components/spaces/api';
import { ShareResourceDialog } from '@/components/spaces/ShareResourceDialog';
import { ActivityTab, MembersTab, ResourcesTab } from '@/components/spaces/SpaceTabs';
import { PlaceholdersCard, SaveTemplateDialog, SpaceAccessTab } from '@/components/spaces/SpaceP7'; // Phase 7 — G5-G7
import { SpaceAnalyticsTab, SpaceGuestGroupsCard } from '@/components/spaces/SpaceP8'; // Phase 8 — P

export default function SpacePage() {
  const { spaceId } = useParams<{ spaceId: string }>();
  const router = useRouter();
  const qc = useQueryClient();
  const me = useMe();
  const tr = useTranslations('adminP7');
  const tp = useTranslations('sharingP8'); // Phase 8 — P
  const space = useSpace(spaceId);
  const [tab, setTab] = useState('resources');
  const [shareOpen, setShareOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [templateOpen, setTemplateOpen] = useState(false);
  const s = space.data;
  const guest = me.data?.role === 'guest' || s?.myRole === 'guest';
  const canShare = !!s && !guest && me.data?.role !== 'viewer' && (!!s.myRole || s.canManage) && s.status === 'active';
  const isOwner = !!s && !!me.data && (s.ownerId === me.data.user.id || me.data.role === 'owner' || me.data.role === 'admin');

  const archive = useSpaceAction(spaceId, (status: 'active' | 'archived') => api.patch<SpaceDetailDTO>(`/spaces/${spaceId}`, { status }));
  const remove = useMutation({
    mutationFn: () => api.del(`/spaces/${spaceId}`),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['spaces'] }); toast.success('Space deleted'); router.push('/spaces'); },
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (space.isError) {
    return (
      <div className="px-4 sm:px-8 py-10">
        <EmptyState title="Space unavailable" description={errorMessage(space.error)}
          action={<Link href="/spaces"><Button variant="secondary">Back to Spaces</Button></Link>} />
      </div>
    );
  }

  return (
    <Tabs value={tab} onValueChange={setTab} className="flex h-full min-h-0 flex-1 flex-col">
      <div className="border-b border-border px-4 sm:px-8 pb-0 pt-5">
        <Link href="/spaces" className="mb-2 inline-flex items-center gap-1 rounded text-xs text-fg-subtle hover:text-fg">
          <ChevronLeft className="h-3.5 w-3.5" />Spaces
        </Link>
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="min-w-0">
            {s ? (
              <>
                <h1 className="flex flex-wrap items-center gap-2 font-display text-[28px]">
                  {s.name}
                  {s.status === 'archived' && <Badge>Archived</Badge>}
                </h1>
                <p className="mt-1 text-sm text-fg-muted">
                  {s.counterpartyName ? `With ${s.counterpartyName}` : 'External collaboration'}
                  {s.requireGuestApproval ? ' · two-sided approval' : ' · host approval only'}
                  {s.myRole && ` · you are ${s.myRole === 'guest' ? 'a guest' : `a ${s.myRole === 'space_admin' ? 'space admin' : s.myRole}`}`}
                </p>
                {s.description && <p className="mt-2 max-w-3xl text-[13px] text-fg-muted">{s.description}</p>}
              </>
            ) : (
              <><Skeleton className="h-8 w-72" /><Skeleton className="mt-2 h-4 w-48" /></>
            )}
          </div>
          {s && (
            <div className="flex items-center gap-2">
              {canShare && <Button onClick={() => setShareOpen(true)}><Share2 className="h-4 w-4" />Share resource</Button>}
              {s.canManage && (
                <Menu>
                  <MenuTrigger asChild>
                    <Button variant="ghost" size="icon" aria-label="Space actions"><MoreHorizontal className="h-4 w-4" /></Button>
                  </MenuTrigger>
                  <MenuContent align="end">
                    <MenuItem onSelect={() => setEditOpen(true)}><Pencil className="h-3.5 w-3.5 text-fg-subtle" />Edit details</MenuItem>
                    <MenuItem onSelect={() => setTemplateOpen(true)}><LayoutTemplate className="h-3.5 w-3.5 text-fg-subtle" />{tr('templates.saveAs')}</MenuItem>
                    <MenuItem onSelect={() => archive.mutate(s.status === 'active' ? 'archived' : 'active')}>
                      <Archive className="h-3.5 w-3.5 text-fg-subtle" />{s.status === 'active' ? 'Archive (withdraws access)' : 'Reactivate'}
                    </MenuItem>
                    {isOwner && (
                      <>
                        <MenuSeparator />
                        <MenuItem danger onSelect={() => setDeleteOpen(true)}><Trash2 className="h-3.5 w-3.5" />Delete space</MenuItem>
                      </>
                    )}
                  </MenuContent>
                </Menu>
              )}
            </div>
          )}
        </div>
        <div className="mt-5">
          <TabsList className="border-b-0">
            <TabsTrigger value="resources">Resources{s && s.pendingCount > 0 && <Badge tone="caution">{s.pendingCount}</Badge>}</TabsTrigger>
            <TabsTrigger value="members">Members</TabsTrigger>
            <TabsTrigger value="activity">Activity</TabsTrigger>
            {s?.canManage && <TabsTrigger value="access">{tr('access.tab')}</TabsTrigger>}
            {s?.canManage && <TabsTrigger value="analytics">{tp('analytics.tab')}</TabsTrigger>}
          </TabsList>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-auto px-4 sm:px-8 py-6">
        {!s ? (
          <div className="space-y-3">{[1, 2, 3].map((i) => <Skeleton key={i} className="h-16 rounded-lg" />)}</div>
        ) : (
          <>
            <TabsContent value="resources">
              {!guest && <PlaceholdersCard spaceId={s.id} onShare={canShare ? () => setShareOpen(true) : undefined} />}
              <ResourcesTab space={s} onShare={canShare ? () => setShareOpen(true) : undefined} />
            </TabsContent>
            <TabsContent value="members">
              <MembersTab space={s} meId={me.data?.user.id ?? ''} />
              {s.canManage && <div className="mt-4"><SpaceGuestGroupsCard space={s} /></div>}
            </TabsContent>
            <TabsContent value="activity"><ActivityTab spaceId={s.id} /></TabsContent>
            {s.canManage && <TabsContent value="access"><SpaceAccessTab space={s} /></TabsContent>}
            {s.canManage && <TabsContent value="analytics"><SpaceAnalyticsTab space={s} /></TabsContent>}
          </>
        )}
      </div>
      {s && <ShareResourceDialog space={s} open={shareOpen} onOpenChange={setShareOpen} />}
      {s && templateOpen && <SaveTemplateDialog space={s} onClose={() => setTemplateOpen(false)} />}
      {s && editOpen && <EditSpaceDialog space={s} onClose={() => setEditOpen(false)} />}
      {s && (
        <Dialog open={deleteOpen} onOpenChange={setDeleteOpen}>
          <DialogContent title="Delete space?" description={`"${s.name}" will be removed. Guests lose access to everything shared in it. The shared resources themselves are not deleted.`}>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setDeleteOpen(false)}>Cancel</Button>
              <Button variant="danger" loading={remove.isPending} onClick={() => remove.mutate()}>Delete</Button>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </Tabs>
  );
}

function EditSpaceDialog({ space, onClose }: { space: SpaceDetailDTO; onClose: () => void }) {
  const [name, setName] = useState(space.name);
  const [counterparty, setCounterparty] = useState(space.counterpartyName);
  const [description, setDescription] = useState(space.description);
  const [twoSided, setTwoSided] = useState(space.requireGuestApproval);
  const save = useSpaceAction(space.id, () => api.patch<SpaceDetailDTO>(`/spaces/${space.id}`, {
    name: name.trim(), counterpartyName: counterparty.trim(), description, requireGuestApproval: twoSided,
  }), 'Space updated');
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title="Edit space">
        <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); if (name.trim()) save.mutate(undefined, { onSuccess: onClose }); }}>
          <Field label="Name" htmlFor="es-name"><Input id="es-name" value={name} maxLength={200} onChange={(e) => setName(e.target.value)} /></Field>
          <Field label="External party" htmlFor="es-cp"><Input id="es-cp" value={counterparty} maxLength={200} onChange={(e) => setCounterparty(e.target.value)} /></Field>
          <Field label="Description" htmlFor="es-desc"><Textarea id="es-desc" value={description} maxLength={4000} onChange={(e) => setDescription(e.target.value)} /></Field>
          <label className="flex items-center gap-3 text-[13px]">
            <Switch checked={twoSided} onCheckedChange={setTwoSided} aria-label="Require guest approval" />
            Require a guest approval for shared items
          </label>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
            <Button type="submit" loading={save.isPending} disabled={!name.trim()}>Save</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
