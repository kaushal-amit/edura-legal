'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, Copy, MoreHorizontal, Pencil, Play, Trash2, UploadCloud } from 'lucide-react';
import { toast } from 'sonner';
import type { WorkflowDTO } from '@edura/shared';
import { Badge, Button, Card, EmptyState } from '@/components/ui';
import { api } from '@/lib/api';
import { isAdminRole, useMe } from '@/lib/hooks';
import { COLUMN_TYPE_LABELS } from '@/components/grid/ColumnEditor';
import { RunWorkflowDialog } from '@/components/workflows/RunWorkflowDialog';
import { SOURCE_LABELS, STEP_META, stepSummary } from '@/components/workflows/meta';
import { MODEL_TIER_LABELS, Menu, MenuItem, MenuSeparator, Skeleton, errMsg, timeAgo } from '@/components/vault/shared';

export default function WorkflowDetailPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const qc = useQueryClient();
  const me = useMe();
  const [runOpen, setRunOpen] = useState(false);
  const wf = useQuery({ queryKey: ['workflow', id], queryFn: () => api.get<WorkflowDTO>('/workflows/' + id) });
  const w = wf.data;
  const role = me.data?.role;
  const canCreate = !!role && role !== 'viewer';
  const canEdit = !!w && !w.system && !!me.data && (w.ownerId === me.data.user.id || isAdminRole(role));

  const publish = useMutation({
    mutationFn: () => api.post<WorkflowDTO>(`/workflows/${id}/publish`),
    onSuccess: (next) => { qc.setQueryData(['workflow', id], next); qc.invalidateQueries({ queryKey: ['workflows'] }); toast.success('Workflow published to the workspace'); },
    onError: (e) => toast.error(errMsg(e, 'Could not publish the workflow')),
  });
  const remove = useMutation({
    mutationFn: () => api.del('/workflows/' + id),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['workflows'] }); toast.success('Workflow deleted'); router.push('/workflows'); },
    onError: (e) => toast.error(errMsg(e, 'Could not delete the workflow')),
  });

  if (wf.isError) {
    return (
      <div className="px-8 py-10">
        <EmptyState title="Workflow unavailable" description={errMsg(wf.error, 'This workflow could not be loaded.')} action={<Link href="/workflows"><Button variant="secondary">Back to workflows</Button></Link>} />
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <header className="border-b border-border px-8 pb-5 pt-6">
        <Link href="/workflows" className="mb-2 inline-flex items-center gap-1 rounded text-xs text-fg-muted hover:text-fg"><ChevronLeft className="h-3.5 w-3.5" />Workflows</Link>
        {w ? (
          <div className="flex items-start justify-between gap-6">
            <div className="min-w-0">
              <div className="mb-1.5 flex items-center gap-1.5">
                {w.system ? <Badge tone="accent">Built-in</Badge> : <Badge>Workspace</Badge>}
                <Badge>{w.category || 'General'}</Badge>
                {!w.system && (w.published ? <Badge tone="positive">Published · v{w.version}</Badge> : <Badge tone="caution">Draft</Badge>)}
              </div>
              <h1 className="font-display text-[28px]">{w.name}</h1>
              {w.description && <p className="mt-1.5 max-w-3xl text-sm text-fg-muted">{w.description}</p>}
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {canEdit && !w.published && (
                <Button variant="secondary" loading={publish.isPending} onClick={() => publish.mutate()}>{!publish.isPending && <UploadCloud className="h-4 w-4" />}Publish</Button>
              )}
              {canEdit && <Link href={`/workflows/${w.id}/edit`}><Button variant="secondary"><Pencil className="h-4 w-4" />Edit</Button></Link>}
              {canCreate && <Button onClick={() => setRunOpen(true)}><Play className="h-4 w-4" />Run workflow</Button>}
              {canCreate && (
                <Menu trigger={<Button variant="ghost" size="icon" aria-label="More actions"><MoreHorizontal className="h-4 w-4" /></Button>}>
                  <MenuItem icon={<Copy />} onSelect={() => router.push('/workflows/new?from=' + w.id)}>Duplicate and customise</MenuItem>
                  {canEdit && (
                    <>
                      <MenuSeparator />
                      <MenuItem icon={<Trash2 />} danger onSelect={() => { if (window.confirm(`Delete "${w.name}"? This cannot be undone.`)) remove.mutate(); }}>Delete workflow</MenuItem>
                    </>
                  )}
                </Menu>
              )}
            </div>
          </div>
        ) : (
          <><Skeleton className="h-8 w-80" /><Skeleton className="mt-2 h-4 w-[28rem]" /></>
        )}
      </header>

      <div className="min-h-0 flex-1 overflow-auto">
        <div className="mx-auto grid max-w-5xl grid-cols-[minmax(0,1fr)_280px] gap-6 px-8 py-6">
          <div>
            <h2 className="mb-3 text-sm font-medium">What it does</h2>
            {!w ? (
              <div className="space-y-2">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-16 w-full rounded-lg" />)}</div>
            ) : (
              <ol className="relative space-y-2 before:absolute before:bottom-6 before:left-[27px] before:top-6 before:w-px before:bg-border">
                {w.definition.steps.map((s, i) => {
                  const meta = STEP_META[s.type];
                  const Icon = meta?.icon;
                  return (
                    <li key={s.id || i}>
                      <Card className="relative flex gap-3 p-3.5">
                        <span className="relative z-10 flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-border bg-surface text-[11px] font-semibold text-fg-muted">{i + 1}</span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            {Icon && <Icon className="h-3.5 w-3.5 shrink-0 text-accent" />}
                            <span className="truncate text-sm font-medium">{s.title}</span>
                            <span className="shrink-0 rounded bg-surface-3 px-1 py-px text-[10px] text-fg-muted">{meta?.label ?? s.type}</span>
                          </div>
                          {s.type === 'grid' ? (
                            <div className="mt-1.5 flex flex-wrap gap-1">
                              {s.columns.map((c, j) => (
                                <span key={j} title={c.prompt} className="rounded border border-border bg-surface-2 px-1.5 py-0.5 text-[11px] text-fg-muted">
                                  {c.title} <span className="text-fg-subtle">· {COLUMN_TYPE_LABELS[c.type]}</span>
                                </span>
                              ))}
                            </div>
                          ) : (
                            <p className="mt-0.5 line-clamp-3 text-[13px] text-fg-muted">{stepSummary(s)}</p>
                          )}
                          {s.type === 'retrieve' && s.sources.length > 0 && (
                            <p className="mt-1 text-xs text-fg-subtle">Sources: {s.sources.map((x) => SOURCE_LABELS[x] ?? x).join(', ')}</p>
                          )}
                        </div>
                      </Card>
                    </li>
                  );
                })}
              </ol>
            )}
          </div>

          <aside>
            <h2 className="mb-3 text-sm font-medium">Properties</h2>
            <Card className="divide-y divide-border text-[13px]">
              {w ? (
                <>
                  <Prop label="Model">{MODEL_TIER_LABELS[w.definition.modelTier]?.label ?? w.definition.modelTier}</Prop>
                  <Prop label="File types">{w.definition.acceptedFileTypes?.length ? w.definition.acceptedFileTypes.map((t) => '.' + t).join(', ') : 'Any supported'}</Prop>
                  <Prop label="Max files">{w.definition.maxFiles ?? 'No limit'}</Prop>
                  <Prop label="Steps">{w.definition.steps.length}</Prop>
                  <Prop label="Updated">{timeAgo(w.updatedAt)}</Prop>
                </>
              ) : (
                <div className="space-y-2 p-3"><Skeleton className="h-4 w-full" /><Skeleton className="h-4 w-2/3" /></div>
              )}
            </Card>
            {w?.system && <p className="mt-3 text-xs text-fg-subtle">Built-in workflows are read-only. Duplicate one to tailor it to your practice.</p>}
          </aside>
        </div>
      </div>

      {w && <RunWorkflowDialog workflow={w} open={runOpen} onOpenChange={setRunOpen} />}
    </div>
  );
}

function Prop({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3 px-3 py-2">
      <span className="shrink-0 text-fg-subtle">{label}</span>
      <span className="min-w-0 break-words text-right text-fg">{children}</span>
    </div>
  );
}
