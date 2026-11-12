'use client';
import { useState } from 'react';
import { OrganiseDialog } from '@/components/vault-p8/OrganiseDialog';
import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FolderClosed, Pencil, Settings2, Share2, Sparkles, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import type { GridSummaryDTO, ProjectDTO } from '@edura/shared';
import {
  Badge, Button, Dialog, DialogContent, DialogFooter, EmptyState, Input, PageHeader, SkeletonRows, StatusDot, TableContainer, Textarea,
  buttonVariants, type ActionItem,
} from '@/components/ui';
import { useFeature } from '@/lib/features';
import { api } from '@/lib/api';
import { formatBytes } from '@/lib/utils';
import { AskTab } from '@/components/vault/AskTab';
import { FilesTab } from '@/components/vault/FilesTab';
import { GridsTab } from '@/components/vault/GridsTab';
import { ProjectControlsDialog } from '@/components/vault-p7/ProjectControlsDialog'; // Phase 7 — C
import { Field, TabBar, errMsg } from '@/components/vault/shared';
import { ShareDialogP8 } from '@/components/sharing-p8/SharePanel'; // Phase 8 — P

type Tab = 'files' | 'grids' | 'ask';
const TABS: Tab[] = ['files', 'grids', 'ask'];

export default function ProjectPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const router = useRouter();
  const params = useSearchParams();
  const qc = useQueryClient();
  const initial = params.get('tab') as Tab | null;
  const [tab, setTabState] = useState<Tab>(initial && TABS.includes(initial) ? initial : 'files');
  const [editOpen, setEditOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [controlsOpen, setControlsOpen] = useState(false); // Phase 7 — C
  const tv = useTranslations('vaultP7');
  const tvo = useTranslations('vaultP8.organise');
  const tp9 = useTranslations('vaultP9');
  const tr = useTranslations();
  const tn = useTranslations('vaultL2.project');
  const tShare = useTranslations('sharingP8');
  const organiseOn = useFeature('vault_organise');
  const [organiseOpen, setOrganiseOpen] = useState(false);

  const project = useQuery({ queryKey: ['project', projectId], queryFn: () => api.get<ProjectDTO>('/projects/' + projectId) });
  const grids = useQuery({ queryKey: ['grids', projectId], queryFn: () => api.get<GridSummaryDTO[]>(`/projects/${projectId}/grids`) });
  const p = project.data;
  const canEdit = !!p && p.permission !== 'view';
  const canManage = !!p && (p.permission === 'owner' || p.permission === 'admin');

  const setTab = (t: Tab) => {
    setTabState(t);
    window.history.replaceState(null, '', t === 'files' ? `/vault/${projectId}` : `/vault/${projectId}?tab=${t}`);
  };

  const remove = useMutation({
    mutationFn: () => api.del('/projects/' + projectId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['projects'] });
      toast.success(tn('recycled'));
      router.push('/vault');
    },
    onError: (e) => toast.error(errMsg(e, tn('deleteFailed'))),
  });

  if (project.isError) {
    return (
      <div className="px-4 py-10 sm:px-8">
        <EmptyState
          icon={<FolderClosed />}
          title={tn('unavailable')}
          description={errMsg(project.error, tn('loadFailed'))}
          action={<Link href="/vault" className={buttonVariants({ variant: 'secondary' })}>{tn('backToVault')}</Link>}
        />
      </div>
    );
  }

  const overflow: ActionItem[] = [
    { id: 'organise', label: tvo('button'), icon: <Sparkles />, onSelect: () => setOrganiseOpen(true), hidden: !organiseOn || !canEdit },
    { id: 'edit', label: tn('editDetails'), icon: <Pencil />, onSelect: () => setEditOpen(true), separatorBefore: true },
    { id: 'controls', label: tv('controls.menu'), icon: <Settings2 />, onSelect: () => setControlsOpen(true) },
    {
      id: 'delete', label: tn('deleteProject'), icon: <Trash2 />, danger: true, separatorBefore: true,
      onSelect: () => { if (p && window.confirm(tv('deleteProjectConfirm', { name: p.name, days: 30 }))) remove.mutate(); },
    },
  ];

  return (
    <div className="flex min-h-full flex-1 flex-col">
      <PageHeader
        bordered={false}
        breadcrumb={[{ label: tr('vault.title'), href: '/vault' }, { label: p?.name ?? '…' }]}
        title={p ? <span className="block truncate" title={p.name}>{p.name}</span> : <span aria-hidden className="skeleton-shimmer inline-block h-8 w-72 max-w-full rounded-md align-middle" />}
        subtitle={p ? <span className="line-clamp-2">{p.description || tn('noDescription')}</span> : undefined}
        meta={p && (
          <>
            <span className="tabular-nums">{tn('fileCount', { count: p.fileCount })}</span>
            <span aria-hidden>·</span>
            <span className="tabular-nums">{formatBytes(p.sizeBytes)}</span>
            {p.fileCount - p.readyCount > 0 && (
              <StatusDot tone="accent" pulse label={tp9('status.processing', { count: p.fileCount - p.readyCount })} className="text-xs" />
            )}
            {p.isKnowledgeBase && <Badge tone="accent">{tr('vault.knowledgeBase')}</Badge>}
            {!canManage && <Badge variant="outline">{tn('sharedAs', { permission: ['view', 'edit', 'admin', 'owner'].includes(p.permission) ? tn(`permission.${p.permission}`) : p.permission })}</Badge>}
          </>
        )}
        actions={canManage && (
          <Button variant="secondary" onClick={() => setShareOpen(true)}><Share2 className="h-4 w-4" />{tShare('share')}</Button>
        )}
        overflow={canManage ? overflow : undefined}
      />

      <TabBar<Tab>
        value={tab}
        onChange={setTab}
        tabs={[
          { id: 'files', label: tn('tabFiles'), count: p?.fileCount },
          { id: 'grids', label: tn('tabGrids'), count: grids.data?.length },
          { id: 'ask', label: tn('tabAsk') },
        ]}
      />

      <div className="flex min-h-0 flex-1 flex-col">
        {project.isLoading || !p ? (
          <div className="px-4 py-6 sm:px-8"><TableContainer><SkeletonRows rows={6} /></TableContainer></div>
        ) : tab === 'files' ? (
          <FilesTab projectId={projectId} canEdit={canEdit} />
        ) : tab === 'grids' ? (
          <GridsTab projectId={projectId} canEdit={canEdit} />
        ) : (
          <AskTab project={p} />
        )}
      </div>

      {p && <EditProjectDialog project={p} open={editOpen} onOpenChange={setEditOpen} />}
      {p && canManage && <ProjectControlsDialog project={p} open={controlsOpen} onOpenChange={setControlsOpen} />}
      {organiseOn && canEdit && <OrganiseDialog projectId={projectId} open={organiseOpen} onOpenChange={setOrganiseOpen} />}
      <ShareProjectDialog projectId={projectId} open={shareOpen} onOpenChange={setShareOpen} />
    </div>
  );
}

function EditProjectDialog({ project, open, onOpenChange }: { project: ProjectDTO; open: boolean; onOpenChange: (o: boolean) => void }) {
  const tn = useTranslations('vaultL2.project');
  const tcm = useTranslations('common');
  const qc = useQueryClient();
  const [name, setName] = useState(project.name);
  const [description, setDescription] = useState(project.description);
  const save = useMutation({
    mutationFn: () => api.patch<ProjectDTO>('/projects/' + project.id, { name: name.trim(), description: description.trim() }),
    onSuccess: (p) => {
      qc.setQueryData(['project', project.id], p);
      qc.invalidateQueries({ queryKey: ['projects'] });
      onOpenChange(false);
    },
    onError: (e) => toast.error(errMsg(e, tn('saveFailed'))),
  });
  return (
    <Dialog open={open} onOpenChange={(o) => { if (o) { setName(project.name); setDescription(project.description); } onOpenChange(o); }}>
      <DialogContent title={tn('editProject')}>
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (name.trim()) save.mutate(); }}>
          <Field label={tn('name')}><Input value={name} maxLength={200} onChange={(e) => setName(e.target.value)} /></Field>
          <Field label={tn('description')}><Textarea value={description} maxLength={2000} onChange={(e) => setDescription(e.target.value)} /></Field>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{tcm('cancel')}</Button>
            <Button type="submit" loading={save.isPending} disabled={!name.trim()}>{tcm('save')}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// Phase 8 — P: the shared picker (person, group or everyone in the workspace).
function ShareProjectDialog({ projectId, open, onOpenChange }: { projectId: string; open: boolean; onOpenChange: (o: boolean) => void }) {
  return <ShareDialogP8 resourceType="project" resourceId={projectId} title="" open={open} onOpenChange={onOpenChange} />;
}
