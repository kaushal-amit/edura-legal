'use client';
import { useState } from 'react';
import { OrganiseVaultButton } from '@/components/vault-p8/OrganiseDialog';
import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, MoreHorizontal, Pencil, Settings2, Share2, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import type { GridSummaryDTO, ProjectDTO } from '@edura/shared';
import { Badge, Button, Dialog, DialogContent, EmptyState, Input, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { formatBytes } from '@/lib/utils';
import { AskTab } from '@/components/vault/AskTab';
import { FilesTab } from '@/components/vault/FilesTab';
import { GridsTab } from '@/components/vault/GridsTab';
import { ProjectControlsDialog } from '@/components/vault-p7/ProjectControlsDialog'; // Phase 7 — C
import { Field, Menu, MenuItem, MenuSeparator, Skeleton, TabBar, errMsg } from '@/components/vault/shared';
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
      toast.success('Project moved to the recycle bin');
      router.push('/vault');
    },
    onError: (e) => toast.error(errMsg(e, 'Could not delete the project')),
  });

  if (project.isError) {
    return (
      <div className="px-4 sm:px-8 py-10">
        <EmptyState title="Project unavailable" description={errMsg(project.error, 'This project could not be loaded.')} action={<Link href="/vault"><Button variant="secondary">Back to Vault</Button></Link>} />
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <header className="px-4 pb-4 pt-6 sm:px-8">
        <Link href="/vault" className="mb-2 inline-flex items-center gap-1 rounded text-xs text-fg-muted hover:text-fg">
          <ChevronLeft className="h-3.5 w-3.5" />Vault
        </Link>
        <div className="flex flex-col items-stretch gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
          <div className="min-w-0">
            {p ? (
              <>
                <div className="flex items-center gap-2.5">
                  <h1 className="truncate font-display text-[28px]">{p.name}</h1>
                  {p.isKnowledgeBase && <Badge tone="accent">Knowledge base</Badge>}
                  {!canManage && <Badge>Shared · {p.permission}</Badge>}
                </div>
                <p className="mt-1 line-clamp-2 max-w-3xl text-sm text-fg-muted">
                  {p.description || 'No description'}
                  <span className="text-fg-subtle"> · {p.fileCount} {p.fileCount === 1 ? 'file' : 'files'} · {formatBytes(p.sizeBytes)}</span>
                </p>
              </>
            ) : (
              <><Skeleton className="h-8 w-72" /><Skeleton className="mt-2 h-4 w-96" /></>
            )}
          </div>
          {canManage && (
            <div className="flex shrink-0 items-center gap-2">
              <OrganiseVaultButton projectId={projectId} canEdit={canEdit} />
              <Button variant="secondary" onClick={() => setShareOpen(true)}><Share2 className="h-4 w-4" />Share</Button>
              <Menu trigger={<Button variant="ghost" size="icon" aria-label="Project actions"><MoreHorizontal className="h-4 w-4" /></Button>}>
                <MenuItem icon={<Pencil />} onSelect={() => setEditOpen(true)}>Edit details</MenuItem>
                <MenuItem icon={<Settings2 />} onSelect={() => setControlsOpen(true)}>{tv('controls.menu')}</MenuItem>
                <MenuSeparator />
                <MenuItem
                  icon={<Trash2 />}
                  danger
                  onSelect={() => { if (p && window.confirm(tv('deleteProjectConfirm', { name: p.name, days: 30 }))) remove.mutate(); }}
                >
                  Delete project
                </MenuItem>
              </Menu>
            </div>
          )}
        </div>
      </header>

      <TabBar<Tab>
        value={tab}
        onChange={setTab}
        tabs={[
          { id: 'files', label: 'Files', count: p?.fileCount },
          { id: 'grids', label: 'Review grids', count: grids.data?.length },
          { id: 'ask', label: 'Ask' },
        ]}
      />

      <div className="min-h-0 flex-1 overflow-auto">
        {project.isLoading || !p ? (
          <div className="space-y-2 px-4 py-5 sm:px-8">{Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-10 w-full" />)}</div>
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
      <ShareProjectDialog projectId={projectId} open={shareOpen} onOpenChange={setShareOpen} />
    </div>
  );
}

function EditProjectDialog({ project, open, onOpenChange }: { project: ProjectDTO; open: boolean; onOpenChange: (o: boolean) => void }) {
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
    onError: (e) => toast.error(errMsg(e, 'Could not save changes')),
  });
  return (
    <Dialog open={open} onOpenChange={(o) => { if (o) { setName(project.name); setDescription(project.description); } onOpenChange(o); }}>
      <DialogContent title="Edit project">
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (name.trim()) save.mutate(); }}>
          <Field label="Name"><Input value={name} maxLength={200} onChange={(e) => setName(e.target.value)} /></Field>
          <Field label="Description"><Textarea value={description} maxLength={2000} onChange={(e) => setDescription(e.target.value)} /></Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" loading={save.isPending} disabled={!name.trim()}>Save</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// Phase 8 — P: the shared picker (person, group or everyone in the workspace).
function ShareProjectDialog({ projectId, open, onOpenChange }: { projectId: string; open: boolean; onOpenChange: (o: boolean) => void }) {
  return <ShareDialogP8 resourceType="project" resourceId={projectId} title="" open={open} onOpenChange={onOpenChange} />;
}
