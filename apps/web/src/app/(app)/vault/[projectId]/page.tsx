'use client';
import { confirmAsync } from '@/components/common/confirm';
import { useEffect, useState } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FolderClosed, Pencil, Settings2, Share2, Sparkles, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import type { GridSummaryDTO, ProjectDTO } from '@edura/shared';
import type { z } from 'zod';
import { Badge, Button, Dialog, DialogContent, DialogFooter, EmptyState, Input, PageHeader, SkeletonRows, StatusDot, TableContainer, Textarea, buttonVariants, type ActionItem } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
import { useFeature } from '@/lib/features';
import { api } from '@/lib/api';
import { projectQuery } from '@/lib/route-queries';
import { formatBytes } from '@/lib/utils';
import { FilesTab } from '@/components/vault/FilesTab';
import { TabBar, errMsg } from '@/components/vault/shared';
import { projectFormSchema } from '@/components/vault/CreateProjectDialog';

// Phase 10: the Grids and Ask tabs and every dialog load on demand; dialogs mount only while open.
const TabSkeleton = () => <div className="px-4 py-6 sm:px-8"><TableContainer><SkeletonRows rows={6} /></TableContainer></div>;
const GridsTab = dynamic(() => import('@/components/vault/GridsTab').then((m) => m.GridsTab), { loading: TabSkeleton });
const AskTab = dynamic(() => import('@/components/vault/AskTab').then((m) => m.AskTab), { loading: TabSkeleton });
const OrganiseDialog = dynamic(() => import('@/components/vault-p8/OrganiseDialog').then((m) => m.OrganiseDialog));
const ProjectControlsDialog = dynamic(() => import('@/components/vault-p7/ProjectControlsDialog').then((m) => m.ProjectControlsDialog)); // Phase 7 — C
const ShareDialogP8 = dynamic(() => import('@/components/sharing-p8/SharePanel').then((m) => m.ShareDialogP8)); // Phase 8 — P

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
  // Phase 14 — F1: "Create review grid" next step (after an upload, or from an Assist answer's cited files).
  const [gridPreset, setGridPreset] = useState<string[] | null>(() => (params.get('newGrid') === '1' ? (params.get('files') ?? '').split(',').filter(Boolean) : null));
  const tv = useTranslations('vaultP7');
  const tvo = useTranslations('vaultP8.organise');
  const tp9 = useTranslations('vaultP9');
  const tr = useTranslations();
  const tn = useTranslations('vaultL2.project');
  const tShare = useTranslations('sharingP8');
  const organiseOn = useFeature('vault_organise');
  const [organiseOpen, setOrganiseOpen] = useState(false);

  const project = useQuery(projectQuery(projectId));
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
      onSelect: () => { if (p) void confirmAsync(tv('deleteProjectConfirm', { name: p.name, days: 30 })).then((ok) => { if (ok) remove.mutate(); }); },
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
          <FilesTab
            projectId={projectId} canEdit={canEdit}
            onNextStep={(step, ids) => { if (step === 'grid') { setGridPreset(ids); setTab('grids'); } else setTab('ask'); }}
          />
        ) : tab === 'grids' ? (
          <GridsTab projectId={projectId} canEdit={canEdit} preset={gridPreset} onPresetUsed={() => setGridPreset(null)} />
        ) : (
          <AskTab project={p} />
        )}
      </div>

      {p && <EditProjectDialog project={p} open={editOpen} onOpenChange={setEditOpen} />}
      {p && canManage && controlsOpen && <ProjectControlsDialog project={p} open onOpenChange={setControlsOpen} />}
      {organiseOn && canEdit && organiseOpen && <OrganiseDialog projectId={projectId} open onOpenChange={setOrganiseOpen} />}
      {shareOpen && <ShareProjectDialog projectId={projectId} open onOpenChange={setShareOpen} />}
    </div>
  );
}

function EditProjectDialog({ project, open, onOpenChange }: { project: ProjectDTO; open: boolean; onOpenChange: (o: boolean) => void }) {
  const tn = useTranslations('vaultL2.project');
  const tcm = useTranslations('common');
  const qc = useQueryClient();
  const form = useZodForm(projectFormSchema, { defaultValues: { name: project.name, description: project.description } });
  useEffect(() => {
    if (open) form.reset({ name: project.name, description: project.description });
  }, [open, project, form]);
  const save = useMutation({
    mutationFn: (v: z.output<typeof projectFormSchema>) => api.patch<ProjectDTO>('/projects/' + project.id, v),
    onSuccess: (p) => {
      qc.setQueryData(['project', project.id], p);
      qc.invalidateQueries({ queryKey: ['projects'] });
      onOpenChange(false);
    },
    onError: (e) => form.setError('root', { message: errMsg(e, tn('saveFailed')) }),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={tn('editProject')}>
        <Form form={form} onSubmit={(v) => save.mutate(v)} className="space-y-4">
          <FormField form={form} name="name" label={tn('name')} required>
            {(f) => <Input maxLength={200} {...f} />}
          </FormField>
          <FormField form={form} name="description" label={tn('description')}>
            {(f) => <Textarea maxLength={2000} {...f} />}
          </FormField>
          <FormRootError form={form} />
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{tcm('cancel')}</Button>
            <SubmitButton form={form} loading={save.isPending}>{tcm('save')}</SubmitButton>
          </DialogFooter>
        </Form>
      </DialogContent>
    </Dialog>
  );
}

// Phase 8 — P: the shared picker (person, group or everyone in the workspace).
function ShareProjectDialog({ projectId, open, onOpenChange }: { projectId: string; open: boolean; onOpenChange: (o: boolean) => void }) {
  return <ShareDialogP8 resourceType="project" resourceId={projectId} title="" open={open} onOpenChange={onOpenChange} />;
}
