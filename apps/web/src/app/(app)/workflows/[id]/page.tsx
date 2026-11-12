'use client';
import { useTranslations } from 'next-intl';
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
import { ShareButtonP8 } from '@/components/sharing-p8/SharePanel'; // Phase 8 — P

export default function WorkflowDetailPage() {
  const t = useTranslations('workflowsL.detail');
  const tw = useTranslations('workflowsL');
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
    onSuccess: (next) => { qc.setQueryData(['workflow', id], next); qc.invalidateQueries({ queryKey: ['workflows'] }); toast.success(t('published')); },
    onError: (e) => toast.error(errMsg(e, t('publishFailed'))),
  });
  const remove = useMutation({
    mutationFn: () => api.del('/workflows/' + id),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['workflows'] }); toast.success(t('deleted')); router.push('/workflows'); },
    onError: (e) => toast.error(errMsg(e, t('deleteFailed'))),
  });

  if (wf.isError) {
    return (
      <div className="px-8 py-10">
        <EmptyState title={t('unavailable')} description={errMsg(wf.error, t('loadFailed'))} action={<Link href="/workflows"><Button variant="secondary">{t('backToWorkflows')}</Button></Link>} />
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <header className="border-b border-border px-8 pb-5 pt-6">
        <Link href="/workflows" className="mb-2 inline-flex items-center gap-1 rounded text-xs text-fg-muted hover:text-fg"><ChevronLeft className="h-3.5 w-3.5" />{t('workflows')}</Link>
        {w ? (
          <div className="flex items-start justify-between gap-6">
            <div className="min-w-0">
              <div className="mb-1.5 flex items-center gap-1.5">
                {w.system ? <Badge tone="accent">{t('builtIn')}</Badge> : <Badge>{t('workspace')}</Badge>}
                <Badge>{w.category || t('general')}</Badge>
                {!w.system && (w.published ? <Badge tone="positive">{t('publishedVersion', { version: w.version })}</Badge> : <Badge tone="caution">{t('draft')}</Badge>)}
              </div>
              <h1 className="font-display text-[28px]">{w.name}</h1>
              {w.description && <p className="mt-1.5 max-w-3xl text-sm text-fg-muted">{w.description}</p>}
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {canEdit && !w.published && (
                <Button variant="secondary" loading={publish.isPending} onClick={() => publish.mutate()}>{!publish.isPending && <UploadCloud className="h-4 w-4" />}{t('publish')}</Button>
              )}
              {canEdit && <ShareButtonP8 resourceType="workflow" resourceId={w.id} title={w.name} />}
              {canEdit && <Link href={`/workflows/${w.id}/edit`}><Button variant="secondary"><Pencil className="h-4 w-4" />{t('edit')}</Button></Link>}
              {canCreate && <Button onClick={() => setRunOpen(true)}><Play className="h-4 w-4" />{t('runWorkflow')}</Button>}
              {canCreate && (
                <Menu trigger={<Button variant="ghost" size="icon" aria-label={t('moreActions')}><MoreHorizontal className="h-4 w-4" /></Button>}>
                  <MenuItem icon={<Copy />} onSelect={() => router.push('/workflows/new?from=' + w.id)}>{t('duplicate')}</MenuItem>
                  {canEdit && (
                    <>
                      <MenuSeparator />
                      <MenuItem icon={<Trash2 />} danger onSelect={() => { if (window.confirm(t('confirmDelete', { name: w.name }))) remove.mutate(); }}>{t('deleteWorkflow')}</MenuItem>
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
            <h2 className="mb-3 text-sm font-medium">{t('whatItDoes')}</h2>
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
                            <span className="shrink-0 rounded bg-surface-3 px-1 py-px text-[10px] text-fg-muted">{meta ? tw('stepMeta.' + s.type + '.label') : s.type}</span>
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
                            <p className="mt-0.5 line-clamp-3 text-[13px] text-fg-muted">{stepSummary(s, tw)}</p>
                          )}
                          {s.type === 'retrieve' && s.sources.length > 0 && (
                            <p className="mt-1 text-xs text-fg-subtle">{t('sources', { list: s.sources.map((x) => SOURCE_LABELS[x] ?? x).join(', ') })}</p>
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
            <h2 className="mb-3 text-sm font-medium">{t('properties')}</h2>
            <Card className="divide-y divide-border text-[13px]">
              {w ? (
                <>
                  <Prop label={t('model')}>{MODEL_TIER_LABELS[w.definition.modelTier]?.label ?? w.definition.modelTier}</Prop>
                  <Prop label={t('fileTypes')}>{w.definition.acceptedFileTypes?.length ? w.definition.acceptedFileTypes.map((ft) => '.' + ft).join(', ') : t('anySupported')}</Prop>
                  <Prop label={t('maxFiles')}>{w.definition.maxFiles ?? t('noLimit')}</Prop>
                  <Prop label={t('steps')}>{w.definition.steps.length}</Prop>
                  <Prop label={t('updated')}>{timeAgo(w.updatedAt)}</Prop>
                </>
              ) : (
                <div className="space-y-2 p-3"><Skeleton className="h-4 w-full" /><Skeleton className="h-4 w-2/3" /></div>
              )}
            </Card>
            {w?.system && <p className="mt-3 text-xs text-fg-subtle">{t('readOnly')}</p>}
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
