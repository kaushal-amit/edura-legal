'use client';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { useParams, useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Pencil, Play, Trash2, UploadCloud } from 'lucide-react';
import { toast } from 'sonner';
import type { WorkflowDTO } from '@edura/shared';
import { Button, Card, EmptyState, PageHeader, StatusDot, Tabs, TabsList, TabsTrigger, buttonVariants, Skeleton, type ActionItem } from '@/components/ui';
import { api } from '@/lib/api';
import { isAdminRole, useMe } from '@/lib/hooks';
import { STEP_META, stepSummary } from '@/components/workflows/meta';
import { useSourceLabel } from '@/components/research/shared';
import { errMsg, timeAgo, useModelTierLabels } from '@/components/vault/shared';
import { ShareButtonP8 } from '@/components/sharing-p8/SharePanel'; // Phase 8 — P
import { confirmAsync } from '@/components/common/confirm';

// The run dialog (file picker, inputs) loads when opened.
const RunWorkflowDialog = dynamic(() => import('@/components/workflows/RunWorkflowDialog').then((m) => m.RunWorkflowDialog), { ssr: false });
// Phase 11 — B5: guardrails and simulation tabs (owners and editors).
const tabSkeleton = () => <div className="space-y-3"><Skeleton className="h-28 w-full rounded-lg" /><Skeleton className="h-40 w-full rounded-lg" /></div>;
const GuardrailsPanel = dynamic(() => import('@/components/guardrails-p11/GuardrailsEditor').then((m) => m.GuardrailsPanel), { loading: tabSkeleton });
const TestPanel = dynamic(() => import('@/components/guardrails-p11/TestPanel').then((m) => m.TestPanel), { loading: tabSkeleton });

export default function WorkflowDetailPage() {
  const t = useTranslations('workflowsL.detail');
  const tw = useTranslations('workflowsL');
  const tg = useTranslations('grid');
  const sourceLabel = useSourceLabel();
  const modelTierLabels = useModelTierLabels();
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const qc = useQueryClient();
  const me = useMe();
  const [runOpen, setRunOpen] = useState(false);
  const tq = useTranslations('guardrailsP11'); // Phase 11 — B5
  const [view, setView] = useState<'overview' | 'guardrails' | 'test'>('overview');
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
      <div className="px-4 py-10 sm:px-8">
        <EmptyState title={t('unavailable')} description={errMsg(wf.error, t('loadFailed'))} action={<Link href="/workflows" className={buttonVariants({ variant: 'secondary' })}>{t('backToWorkflows')}</Link>} />
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <PageHeader
        breadcrumb={[{ label: t('workflows'), href: '/workflows' }, { label: w?.name ?? '…' }]}
        title={w?.name ?? ''}
        subtitle={w?.description || undefined}
        meta={w && (
          <>
            <span>{w.system ? t('builtIn') : t('workspace')}</span>
            <span>{w.category || t('general')}</span>
            {!w.system && (w.published ? <StatusDot tone="positive" label={t('publishedVersion', { version: w.version })} /> : <StatusDot tone="caution" label={t('draft')} />)}
          </>
        )}
        actions={w && (
          <>
            {canEdit && <ShareButtonP8 resourceType="workflow" resourceId={w.id} title={w.name} />}
            {canEdit && <Link href={`/workflows/${w.id}/edit`} className={buttonVariants({ variant: 'secondary' })}><Pencil className="h-4 w-4" />{t('edit')}</Link>}
            {canCreate && <Button onClick={() => setRunOpen(true)}><Play className="h-4 w-4" />{t('runWorkflow')}</Button>}
          </>
        )}
        overflow={w && canCreate ? ([
          ...(canEdit && !w.published ? [{ id: 'publish', label: t('publish'), icon: <UploadCloud />, onSelect: () => publish.mutate() }] : []),
          { id: 'dup', label: t('duplicate'), icon: <Copy />, onSelect: () => router.push('/workflows/new?from=' + w.id) },
          ...(canEdit ? [{ id: 'del', label: t('deleteWorkflow'), icon: <Trash2 />, danger: true, separatorBefore: true, onSelect: () => { void confirmAsync(t('confirmDelete', { name: w.name })).then((ok) => { if (ok) remove.mutate(); }); } }] : []),
        ] as ActionItem[]) : undefined}
      >
        {canEdit && (
          <Tabs value={view} onValueChange={(v) => setView(v as typeof view)}>
            <TabsList className="overflow-x-auto">
              <TabsTrigger value="overview">{tq('tabOverview')}</TabsTrigger>
              <TabsTrigger value="guardrails">{tq('tabGuardrails')}</TabsTrigger>
              {canCreate && <TabsTrigger value="test">{tq('tabTest')}</TabsTrigger>}
            </TabsList>
          </Tabs>
        )}
      </PageHeader>

      <div className="min-h-0 flex-1 overflow-auto">
        {w && canEdit && view !== 'overview' && (
          <div className="mx-auto max-w-4xl px-4 py-6 sm:px-8">
            {view === 'guardrails' && <GuardrailsPanel target={{ kind: 'workflows', id: w.id }} />}
            {view === 'test' && <TestPanel kind="workflows" targetId={w.id} currentVersion={w.version} publishedVersion={null} />}
          </div>
        )}
        <div className={'mx-auto grid max-w-5xl gap-8 px-4 py-6 sm:px-8 lg:grid-cols-[minmax(0,1fr)_280px]' + (canEdit && view !== 'overview' ? ' hidden' : '')}>
          <div>
            <h2 className="eyebrow mb-3">{t('whatItDoes')}</h2>
            {!w ? (
              <div className="space-y-2">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-16 w-full rounded-lg" />)}</div>
            ) : (
              <ol className="relative space-y-3 before:absolute before:bottom-6 before:left-[15px] before:top-6 before:w-px before:bg-border">
                {w.definition.steps.map((s, i) => {
                  const meta = STEP_META[s.type];
                  const Icon = meta?.icon;
                  return (
                    <li key={s.id || i}>
                      <div className="relative flex gap-3">
                        <span className="relative z-10 mt-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-border bg-surface text-xs font-medium tabular-nums text-fg-muted">{i + 1}</span>
                        <Card className="min-w-0 flex-1 p-3.5">
                          <div className="flex items-center gap-2">
                            {Icon && <Icon className="h-4 w-4 shrink-0 text-fg-muted" />}
                            <span className="truncate text-sm font-medium">{s.title}</span>
                            <span className="shrink-0 text-xs text-fg-subtle">{meta ? tw('stepMeta.' + s.type + '.label') : s.type}</span>
                          </div>
                          {s.type === 'grid' ? (
                            <div className="mt-1.5 flex flex-wrap gap-1">
                              {s.columns.map((c, j) => (
                                <span key={j} title={c.prompt} className="rounded-md bg-surface-2 px-1.5 py-0.5 text-xs text-fg-muted">
                                  {c.title} <span className="text-fg-subtle">· {tg(`columnType.${c.type}`)}</span>
                                </span>
                              ))}
                            </div>
                          ) : (
                            <p className="mt-0.5 line-clamp-3 text-ui text-fg-muted">{stepSummary(s, tw)}</p>
                          )}
                          {s.type === 'retrieve' && s.sources.length > 0 && (
                            <p className="mt-1 text-xs text-fg-subtle">{t('sources', { list: s.sources.map((x) => sourceLabel(x)).join(', ') })}</p>
                          )}
                        </Card>
                      </div>
                    </li>
                  );
                })}
              </ol>
            )}
          </div>

          <aside>
            <h2 className="eyebrow mb-3">{t('properties')}</h2>
            <Card className="divide-y divide-border text-ui">
              {w ? (
                <>
                  <Prop label={t('model')}>{modelTierLabels[w.definition.modelTier]?.label ?? w.definition.modelTier}</Prop>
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

      {w && runOpen && <RunWorkflowDialog workflow={w} open={runOpen} onOpenChange={setRunOpen} />}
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
