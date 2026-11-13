'use client';
import { useTranslations } from 'next-intl';
import { useDeferredValue, useMemo, useState } from 'react';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { useQuery } from '@tanstack/react-query';
import { Play, Plus, Search, Workflow } from 'lucide-react';
import type { WorkflowDTO } from '@edura/shared';
import { ActionBar, Button, Card, EmptyState, ErrorState, Input, PageHeader, SegmentedControl, Skeleton, StatusDot, buttonVariants } from '@/components/ui';
import { workflowsQuery } from '@/lib/route-queries';
import { PrefetchLink } from '@/components/common/PrefetchLink';
import { useMe } from '@/lib/hooks';
import { STEP_META } from '@/components/workflows/meta';
import { errMsg } from '@/components/vault/shared';
import { PinButton, WorkflowStarter, pinnedWorkflows, useWorkflowPins } from '@/components/activation/WorkflowPins'; // Phase 13 — A1

type Scope = 'all' | 'system' | 'workspace';

// The run dialog (file picker, inputs) loads when opened.
const RunWorkflowDialog = dynamic(() => import('@/components/workflows/RunWorkflowDialog').then((m) => m.RunWorkflowDialog), { ssr: false });

export default function WorkflowsPage() {
  const t = useTranslations('workflowsL.page');
  const me = useMe();
  const canCreate = me.data ? me.data.role !== 'viewer' : false;
  const workflows = useQuery(workflowsQuery());
  const pins = useWorkflowPins(!!me.data && me.data.role !== 'guest');
  const pinnedIds = useMemo(() => new Set((pins.data ?? []).map((p) => p.workflowId)), [pins.data]);
  const pinned = useMemo(() => pinnedWorkflows(workflows.data, pins.data), [workflows.data, pins.data]);
  const [q, setQ] = useState('');
  const [scope, setScope] = useState<Scope>('all');
  const [running, setRunning] = useState<WorkflowDTO | null>(null);

  const dq = useDeferredValue(q);
  const groups = useMemo(() => {
    const needle = dq.trim().toLowerCase();
    const list = (workflows.data ?? []).filter(
      (w) =>
        (scope === 'all' || (scope === 'system') === w.system) &&
        (!needle || (w.name + ' ' + w.description + ' ' + w.category).toLowerCase().includes(needle)),
    );
    const by = new Map<string, WorkflowDTO[]>();
    for (const w of list) {
      const c = w.category || 'General';
      by.set(c, [...(by.get(c) ?? []), w]);
    }
    return [...by.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([category, items]) => ({ category, items: items.sort((a, b) => a.name.localeCompare(b.name)) }));
  }, [workflows.data, dq, scope]);

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={canCreate && <Link href="/workflows/new" className={buttonVariants()}><Plus className="h-4 w-4" />{t('newWorkflow')}</Link>}
      />
      <div className="min-h-0 flex-1 overflow-auto px-4 py-6 sm:px-8">
        <ActionBar
          className="mb-6"
          leading={
            <>
              <div className="relative w-52 sm:w-72">
                <Search className="pointer-events-none absolute left-2.5 top-2 h-4 w-4 text-fg-subtle" />
                <Input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('search')} className="pl-8" aria-label={t('search')} />
              </div>
              <SegmentedControl
                size="sm"
                value={scope}
                onValueChange={(v) => setScope(v as Scope)}
                aria-label={t('filterOrigin')}
                options={[{ value: 'all', label: t('scopeAll') }, { value: 'system', label: t('scopeBuiltIn') }, { value: 'workspace', label: t('scopeWorkspace') }]}
              />
            </>
          }
          actions={[]}
        />

        <WorkflowStarter workflows={workflows.data} pins={pins.data} />
        {!q && scope === 'all' && pinned.length > 0 && (
          <section aria-label={t('pinned')} className="mb-8">
            <div className="mb-3 flex items-baseline gap-2">
              <h2 className="eyebrow">{t('pinned')}</h2>
              <span className="text-2xs tabular-nums text-fg-subtle">{pinned.length}</span>
            </div>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {pinned.map((w) => <WorkflowCard key={w.id} w={w} onRun={() => setRunning(w)} canRun={canCreate} pinned canPin={canCreate} />)}
            </div>
          </section>
        )}
        {workflows.isLoading ? (
          <div>
            {/* Same frame as a category section (heading + cards), so the content does not jump in. */}
            <div className="mb-3 flex h-4 items-center"><Skeleton className="h-3 w-24" /></div>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-[172px] rounded-lg" />)}
            </div>
          </div>
        ) : workflows.isError ? (
          <ErrorState description={errMsg(workflows.error)} onRetry={() => workflows.refetch()} />
        ) : groups.length === 0 ? (
          <EmptyState
            icon={<Workflow />}
            title={q || scope !== 'all' ? t('noMatch') : t('noneYet')}
            description={q || scope !== 'all' ? t('noMatchDesc') : t('noneYetDesc')}
            action={canCreate && !q ? <Link href="/workflows/new" className={buttonVariants()}><Plus className="h-4 w-4" />{t('newWorkflow')}</Link> : undefined}
          />
        ) : (
          <div className="space-y-8">
            {groups.map((g) => (
              <section key={g.category} aria-label={g.category}>
                <div className="mb-3 flex items-baseline gap-2">
                  <h2 className="eyebrow">{g.category}</h2>
                  <span className="text-2xs tabular-nums text-fg-subtle">{g.items.length}</span>
                </div>
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {g.items.map((w) => <WorkflowCard key={w.id} w={w} onRun={() => setRunning(w)} canRun={canCreate} pinned={pinnedIds.has(w.id)} canPin={canCreate} />)}
                </div>
              </section>
            ))}
          </div>
        )}
      </div>
      {running && <RunWorkflowDialog workflow={running} open onOpenChange={(o) => !o && setRunning(null)} />}
    </div>
  );
}

function WorkflowCard({ w, onRun, canRun, pinned = false, canPin = false }: { w: WorkflowDTO; onRun: () => void; canRun: boolean; pinned?: boolean; canPin?: boolean }) {
  const t = useTranslations('workflowsL.page');
  const tp = useTranslations('workflowsL');
  const kinds = Array.from(new Set(w.definition.steps.map((s) => s.type)));
  return (
    <Card interactive className="relative flex h-full flex-col">
      <PrefetchLink href={'/workflows/' + w.id} className="flex flex-1 flex-col rounded-lg p-4 pb-14">
        <div className="flex items-center gap-2 pr-7 text-xs text-fg-subtle">
          <span>{w.system ? t('scopeBuiltIn') : t('scopeWorkspace')}</span>
          {!w.published && !w.system && <StatusDot tone="caution" label={t('draft')} />}
        </div>
        <div className="mt-1.5 line-clamp-2 font-display text-base leading-snug">{w.name}</div>
        <p className="mt-1 line-clamp-3 flex-1 text-ui text-fg-muted">{w.description || t('noDescription')}</p>
      </PrefetchLink>
      {canPin && <PinButton workflow={w} pinned={pinned} className="absolute right-2 top-2" />}
      <div className="pointer-events-none absolute inset-x-4 bottom-3 flex items-center justify-between gap-2 text-xs text-fg-subtle">
        <span className="flex items-center gap-2">
          <span className="flex items-center gap-1">
            {kinds.slice(0, 5).map((k) => {
              const Icon = STEP_META[k]?.icon;
              return Icon ? <span key={k} title={tp('stepMeta.' + k + '.label')}><Icon className="h-3.5 w-3.5" /></span> : null;
            })}
          </span>
          <span className="tabular-nums">{t('stepCount', { count: w.definition.steps.length })}</span>
        </span>
        {canRun && (w.published || w.system) && (
          <Button variant="secondary" size="sm" onClick={onRun} className="pointer-events-auto" aria-label={t('runNamed', { name: w.name })}>
            <Play className="h-3 w-3" />{t('run')}
          </Button>
        )}
      </div>
    </Card>
  );
}
