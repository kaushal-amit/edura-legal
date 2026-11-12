'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Archive, LayoutTemplate, Pencil, Share2, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { SpaceDetailDTO } from '@edura/shared';
import {
  Badge, Button, Dialog, DialogContent, EmptyState, Field, Input, PageHeader, buttonVariants,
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
  const ts = useTranslations('spaces');
  const tc = useTranslations('common');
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
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['spaces'] }); toast.success(ts('detail.deleted')); router.push('/spaces'); },
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (space.isError) {
    return (
      <div className="px-4 sm:px-8 py-10">
        <EmptyState title={ts('detail.unavailable')} description={errorMessage(space.error)}
          action={<Link href="/spaces" className={buttonVariants({ variant: 'secondary' })}>{ts('detail.back')}</Link>} />
      </div>
    );
  }

  return (
    <Tabs value={tab} onValueChange={setTab} className="flex h-full min-h-0 flex-1 flex-col">
      <PageHeader
        breadcrumb={[{ label: ts('page.title'), href: '/spaces' }]}
        title={s ? <span className="flex flex-wrap items-center gap-2">{s.name}{s.status === 'archived' && <Badge variant="outline">{ts('page.archived')}</Badge>}</span> : <Skeleton className="h-8 w-72" />}
        subtitle={s ? (s.description || undefined) : undefined}
        bordered={false}
        meta={s ? (
          <>
            <span>{s.counterpartyName ? ts('detail.withName', { name: s.counterpartyName }) : ts('detail.external')}</span>
            <span>{s.requireGuestApproval ? ts('create.twoSided') : ts('detail.hostOnly')}</span>
            {s.myRole && <span>{ts('detail.youAre', { role: s.myRole })}</span>}
          </>
        ) : undefined}
        actions={s && canShare ? <Button onClick={() => setShareOpen(true)}><Share2 className="h-4 w-4" />{ts('tabs.shareResource')}</Button> : undefined}
        overflow={s && s.canManage ? [
          { id: 'edit', label: ts('detail.editDetails'), icon: <Pencil className="h-4 w-4" />, onSelect: () => setEditOpen(true) },
          { id: 'tpl', label: tr('templates.saveAs'), icon: <LayoutTemplate className="h-4 w-4" />, onSelect: () => setTemplateOpen(true) },
          { id: 'arch', label: s.status === 'active' ? ts('detail.archive') : ts('detail.reactivate'), icon: <Archive className="h-4 w-4" />, onSelect: () => archive.mutate(s.status === 'active' ? 'archived' : 'active') },
          { id: 'del', label: ts('detail.deleteSpace'), icon: <Trash2 className="h-4 w-4" />, danger: true, hidden: !isOwner, separatorBefore: true, onSelect: () => setDeleteOpen(true) },
        ] : undefined}
      >
        <TabsList className="overflow-x-auto">
          <TabsTrigger value="resources">{ts('detail.tabResources')}{s && s.pendingCount > 0 && <span className="text-xs tabular-nums text-caution">{s.pendingCount}</span>}</TabsTrigger>
          <TabsTrigger value="members">{ts('detail.tabMembers')}</TabsTrigger>
          <TabsTrigger value="activity">{ts('detail.tabActivity')}</TabsTrigger>
          {s?.canManage && <TabsTrigger value="access">{tr('access.tab')}</TabsTrigger>}
          {s?.canManage && <TabsTrigger value="analytics">{tp('analytics.tab')}</TabsTrigger>}
        </TabsList>
      </PageHeader>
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
          <DialogContent title={ts('detail.deleteTitle')} description={ts('detail.deleteDesc', { name: s.name })}>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setDeleteOpen(false)}>{tc('cancel')}</Button>
              <Button variant="danger" loading={remove.isPending} onClick={() => remove.mutate()}>{tc('delete')}</Button>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </Tabs>
  );
}

function EditSpaceDialog({ space, onClose }: { space: SpaceDetailDTO; onClose: () => void }) {
  const ts = useTranslations('spaces');
  const tc = useTranslations('common');
  const [name, setName] = useState(space.name);
  const [counterparty, setCounterparty] = useState(space.counterpartyName);
  const [description, setDescription] = useState(space.description);
  const [twoSided, setTwoSided] = useState(space.requireGuestApproval);
  const save = useSpaceAction(space.id, () => api.patch<SpaceDetailDTO>(`/spaces/${space.id}`, {
    name: name.trim(), counterpartyName: counterparty.trim(), description, requireGuestApproval: twoSided,
  }), ts('detail.updated'));
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={ts('detail.editTitle')}>
        <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); if (name.trim()) save.mutate(undefined, { onSuccess: onClose }); }}>
          <Field label={ts('create.name')} htmlFor="es-name"><Input id="es-name" value={name} maxLength={200} onChange={(e) => setName(e.target.value)} /></Field>
          <Field label={ts('create.externalParty')} htmlFor="es-cp"><Input id="es-cp" value={counterparty} maxLength={200} onChange={(e) => setCounterparty(e.target.value)} /></Field>
          <Field label={ts('create.descriptionLabel')} htmlFor="es-desc"><Textarea id="es-desc" value={description} maxLength={4000} onChange={(e) => setDescription(e.target.value)} /></Field>
          <label className="flex items-center gap-3 text-ui">
            <Switch checked={twoSided} onCheckedChange={setTwoSided} aria-label={ts('create.requireGuestApproval')} />
            {ts('detail.requireGuestApprovalLong')}
          </label>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onClose}>{tc('cancel')}</Button>
            <Button type="submit" loading={save.isPending} disabled={!name.trim()}>{tc('save')}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
