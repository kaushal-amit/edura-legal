'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { Play, Plus, Search, Workflow } from 'lucide-react';
import type { WorkflowDTO } from '@edura/shared';
import { Badge, Button, Card, EmptyState, Input, PageHeader } from '@/components/ui';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { useMe } from '@/lib/hooks';
import { RunWorkflowDialog } from '@/components/workflows/RunWorkflowDialog';
import { STEP_META } from '@/components/workflows/meta';
import { ErrorNote, Skeleton } from '@/components/vault/shared';

type Scope = 'all' | 'system' | 'workspace';

export default function WorkflowsPage() {
  const me = useMe();
  const canCreate = me.data ? me.data.role !== 'viewer' : false;
  const workflows = useQuery({ queryKey: ['workflows'], queryFn: () => api.get<WorkflowDTO[]>('/workflows') });
  const [q, setQ] = useState('');
  const [scope, setScope] = useState<Scope>('all');
  const [running, setRunning] = useState<WorkflowDTO | null>(null);

  const groups = useMemo(() => {
    const needle = q.trim().toLowerCase();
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
  }, [workflows.data, q, scope]);

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <PageHeader
        title="Workflows"
        subtitle="Repeatable, multi-step legal work. Run a built-in workflow or build your own."
        actions={canCreate && <Link href="/workflows/new"><Button><Plus className="h-4 w-4" />New workflow</Button></Link>}
      />
      <div className="min-h-0 flex-1 overflow-auto px-8 py-6">
        <div className="mb-6 flex flex-wrap items-center gap-3">
          <div className="relative w-80 max-w-full">
            <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-fg-subtle" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search workflows" className="pl-8" aria-label="Search workflows" />
          </div>
          <div role="group" aria-label="Filter by origin" className="flex rounded-[var(--radius)] border border-border bg-surface p-0.5">
            {([['all', 'All'], ['system', 'Built-in'], ['workspace', 'Workspace']] as const).map(([id, label]) => (
              <button
                key={id}
                type="button"
                aria-pressed={scope === id}
                onClick={() => setScope(id)}
                className={cn('rounded px-2.5 py-1 text-xs font-medium', scope === id ? 'bg-surface-3 text-fg' : 'text-fg-muted hover:text-fg')}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {workflows.isLoading ? (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(300px,1fr))] gap-4">
            {Array.from({ length: 8 }).map((_, i) => <Skeleton key={i} className="h-40 rounded-lg" />)}
          </div>
        ) : workflows.isError ? (
          <ErrorNote error={workflows.error} onRetry={() => workflows.refetch()} />
        ) : groups.length === 0 ? (
          <EmptyState
            icon={<Workflow className="h-8 w-8" />}
            title={q || scope !== 'all' ? 'No workflows match' : 'No workflows yet'}
            description={q || scope !== 'all' ? 'Try a different search or filter.' : 'Build a workflow to capture how your team handles a recurring task.'}
            action={canCreate && !q && <Link href="/workflows/new"><Button><Plus className="h-4 w-4" />New workflow</Button></Link>}
          />
        ) : (
          <div className="space-y-8">
            {groups.map((g) => (
              <section key={g.category} aria-label={g.category}>
                <div className="mb-3 flex items-baseline gap-2">
                  <h2 className="font-display text-lg">{g.category}</h2>
                  <span className="text-xs text-fg-subtle">{g.items.length}</span>
                </div>
                <div className="grid grid-cols-[repeat(auto-fill,minmax(300px,1fr))] gap-4">
                  {g.items.map((w) => <WorkflowCard key={w.id} w={w} onRun={() => setRunning(w)} canRun={canCreate} />)}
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

function WorkflowCard({ w, onRun, canRun }: { w: WorkflowDTO; onRun: () => void; canRun: boolean }) {
  const kinds = Array.from(new Set(w.definition.steps.map((s) => s.type)));
  return (
    <Card className="group relative flex h-full flex-col transition-colors hover:border-border-strong">
      <Link href={'/workflows/' + w.id} className="flex flex-1 flex-col rounded-lg p-4">
        <div className="flex items-center gap-1.5">
          {w.system ? <Badge tone="accent">Built-in</Badge> : <Badge>Workspace</Badge>}
          {!w.published && !w.system && <Badge tone="caution">Draft</Badge>}
        </div>
        <div className="mt-2.5 line-clamp-2 font-display text-[17px] leading-snug">{w.name}</div>
        <p className="mt-1 line-clamp-3 flex-1 text-[13px] text-fg-muted">{w.description || 'No description'}</p>
        <div className="mt-3 flex h-7 items-center gap-2 text-xs text-fg-subtle">
          <span className="flex items-center gap-1">
            {kinds.slice(0, 5).map((k) => {
              const Icon = STEP_META[k]?.icon;
              return Icon ? <span key={k} title={STEP_META[k].label}><Icon className="h-3.5 w-3.5" /></span> : null;
            })}
          </span>
          <span>{w.definition.steps.length} step{w.definition.steps.length === 1 ? '' : 's'}</span>
        </div>
      </Link>
      {canRun && (w.published || w.system) && (
        <Button variant="secondary" size="sm" onClick={onRun} className="absolute bottom-3.5 right-3.5" aria-label={`Run ${w.name}`}>
          <Play className="h-3 w-3" />Run
        </Button>
      )}
    </Card>
  );
}
