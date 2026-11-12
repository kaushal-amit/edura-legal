'use client';
import { useState } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Archive, LayoutTemplate, Pencil, Share2, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { SpaceDetailDTO } from '@edura/shared';
import {
  Badge, Button, Dialog, DialogContent, EmptyState, PageHeader, buttonVariants,
  Skeleton, Tabs, TabsContent, TabsList, TabsTrigger,
} from '@/components/ui';
import { api } from '@/lib/api';
import { errorMessage, useMe } from '@/lib/hooks';
import { useSpace, useSpaceAction } from '@/components/spaces/api';
import { ResourcesTab } from '@/components/spaces/SpaceTabs';

// Phase 10: the default Resources tab loads with the page; other tabs and every dialog load on demand.
const tabFallback = () => <div className="space-y-3"><Skeleton className="h-16 rounded-lg" /><Skeleton className="h-16 rounded-lg" /></div>;
const MembersTab = dynamic(() => import('@/components/spaces/SpaceTabs').then((m) => m.MembersTab), { loading: tabFallback });
const ActivityTab = dynamic(() => import('@/components/spaces/SpaceTabs').then((m) => m.ActivityTab), { loading: tabFallback });
const PlaceholdersCard = dynamic(() => import('@/components/spaces/SpaceP7').then((m) => m.PlaceholdersCard));
const SpaceAccessTab = dynamic(() => import('@/components/spaces/SpaceP7').then((m) => m.SpaceAccessTab), { loading: tabFallback });
const SaveTemplateDialog = dynamic(() => import('@/components/spaces/SpaceP7').then((m) => m.SaveTemplateDialog));
const SpaceAnalyticsTab = dynamic(() => import('@/components/spaces/SpaceP8').then((m) => m.SpaceAnalyticsTab), { loading: tabFallback });
const SpaceGuestGroupsCard = dynamic(() => import('@/components/spaces/SpaceP8').then((m) => m.SpaceGuestGroupsCard));
const ShareResourceDialog = dynamic(() => import('@/components/spaces/ShareResourceDialog').then((m) => m.ShareResourceDialog));
const EditSpaceDialog = dynamic(() => import('@/components/spaces/EditSpaceDialog').then((m) => m.EditSpaceDialog));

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
      <div className="px-4 py-10 sm:px-8">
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
      {s && shareOpen && <ShareResourceDialog space={s} open={shareOpen} onOpenChange={setShareOpen} />}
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

