'use client';
import { useTranslations } from 'next-intl';
import { useMemo } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { FileText, FolderClosed, Globe, Library } from 'lucide-react';
import { workflowPlannedTiers, type AgentRunDetailDTO, type Citation, type KnowledgeSourceId, type ProjectDTO, type WorkflowDTO } from '@edura/shared';
import { api } from '@/lib/api';
import { useMe } from '@/lib/hooks';
import { useSourceLabel } from '@/components/research/shared';
import { timeAgo, useModelTierLabels } from '@/components/vault/shared';
import { RunStatusBadge, StepStatusIcon, planDoneCount } from './status';

function Section({ title, count, children }: { title: string; count?: number; children: React.ReactNode }) {
  return (
    <section className="border-b border-border px-4 py-4 last:border-0">
      <h2 className="eyebrow mb-2.5 flex items-center gap-2">
        {title}{count !== undefined && <span className="rounded-full bg-surface-2 px-1.5 text-fg-muted">{count}</span>}
      </h2>
      {children}
    </section>
  );
}

/** Right-hand panel of the run view: Progress checklist, Context, Properties. */
export function RunSidePanel({ run, liveCitations, onCite }: { run: AgentRunDetailDTO; liveCitations: Citation[]; onCite: (c: Citation, all: Citation[]) => void }) {
  const t = useTranslations('agentsL.side');
  const sourceLabel = useSourceLabel();
  const modelTierLabels = useModelTierLabels();
  const me = useMe();
  const hasProjects = (run.context?.projectIds?.length ?? 0) > 0;
  const projects = useQuery({ queryKey: ['projects'], queryFn: () => api.get<ProjectDTO[]>('/projects'), enabled: hasProjects });
  const workflow = useQuery({ queryKey: ['workflow', run.workflowId], queryFn: () => api.get<WorkflowDTO>('/workflows/' + run.workflowId), enabled: !!run.workflowId });

  const citations = run.outputCitations?.length ? run.outputCitations : liveCitations;
  // One entry per distinct file / source that was actually cited.
  const used = useMemo(() => {
    const seen = new Map<string, { label: string; kind: 'file' | 'source'; first: Citation; count: number }>();
    for (const c of citations) {
      const key = c.target.kind === 'file' ? 'f:' + c.target.fileId : 's:' + c.target.url;
      const cur = seen.get(key);
      if (cur) cur.count++;
      else seen.set(key, { label: c.target.kind === 'file' ? c.target.fileName : c.target.title, kind: c.target.kind, first: c, count: 1 });
    }
    return [...seen.values()];
  }, [citations]);

  const done = planDoneCount(run.plan);
  const models = useMemo(() => Array.from(new Set(run.steps.map((s) => s.model).filter((m): m is string => !!m))), [run.steps]);
  const plannedTiers = workflow.data ? workflowPlannedTiers(workflow.data.definition) : [];
  const sources = run.context?.sources ?? [];
  const projectIds = run.context?.projectIds ?? [];
  const fileIds = run.context?.fileIds ?? [];
  const noScope = !sources.length && !projectIds.length && !fileIds.length;

  return (
    <aside className="w-full shrink-0 overflow-auto border-t border-border bg-surface-raised lg:w-[320px] lg:border-l lg:border-t-0" aria-label={t('runDetails')}>
      <Section title={t('progress')} count={run.plan.length ? undefined : 0}>
        {run.plan.length === 0 ? (
          <p className="text-ui text-fg-subtle">{run.status === 'planning' ? t('planPreparing') : t('noPlan')}</p>
        ) : (
          <>
            <div className="mb-3 flex items-center gap-2">
              <div className="h-1 flex-1 overflow-hidden rounded-full bg-surface-3">
                <div className="h-full bg-accent transition-all" style={{ width: Math.round((done / run.plan.length) * 100) + '%' }} />
              </div>
              <span className="text-xs tabular-nums text-fg-muted">{done}/{run.plan.length}</span>
            </div>
            <ol className="space-y-2">
              {run.plan.map((s) => (
                <li key={s.id} className="flex gap-2 text-ui">
                  <StepStatusIcon status={s.status} className="mt-px" />
                  <span className={s.status === 'done' ? 'text-fg-muted' : s.status === 'skipped' ? 'text-fg-subtle line-through' : s.status === 'running' ? 'font-medium' : ''}>{s.title}</span>
                </li>
              ))}
            </ol>
          </>
        )}
      </Section>

      <Section title={t('context')}>
        <div className="space-y-3 text-ui">
          <div>
            <div className="mb-1 text-xs text-fg-subtle">{t('scope')}</div>
            {noScope ? (
              <p className="text-fg-muted">{t('noScope')}</p>
            ) : (
              <ul className="space-y-1">
                {projectIds.map((id) => (
                  <li key={id}>
                    <Link href={'/vault/' + id} className="flex items-center gap-2 rounded hover:text-accent">
                      <FolderClosed className="h-3.5 w-3.5 shrink-0 text-fg-subtle" />
                      <span className="truncate">{projects.data?.find((p) => p.id === id)?.name ?? t('vaultProject')}</span>
                    </Link>
                  </li>
                ))}
                {fileIds.length > 0 && (
                  <li className="flex items-center gap-2"><FileText className="h-3.5 w-3.5 shrink-0 text-fg-subtle" />{t('selectedFiles', { count: fileIds.length })}</li>
                )}
                {sources.map((s: KnowledgeSourceId) => (
                  <li key={s} className="flex items-center gap-2"><Library className="h-3.5 w-3.5 shrink-0 text-fg-subtle" />{sourceLabel(s)}</li>
                ))}
              </ul>
            )}
          </div>
          <div>
            <div className="mb-1 text-xs text-fg-subtle">{t('cited')}</div>
            {used.length === 0 ? (
              <p className="text-fg-muted">{run.status === 'completed' ? t('noneCited') : t('citedHint')}</p>
            ) : (
              <ul className="space-y-0.5">
                {used.map((u, i) => (
                  <li key={i}>
                    <button type="button" onClick={() => onCite(u.first, citations)} className="flex w-full items-center gap-2 rounded px-1 py-1 text-left hover:bg-surface-2">
                      {u.kind === 'file' ? <FileText className="h-3.5 w-3.5 shrink-0 text-fg-subtle" /> : <Globe className="h-3.5 w-3.5 shrink-0 text-fg-subtle" />}
                      <span className="min-w-0 flex-1 truncate">{u.label}</span>
                      <span className="shrink-0 text-2xs tabular-nums text-fg-subtle">{u.count}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </Section>

      <Section title={t('properties')}>
        <dl className="space-y-2 text-ui">
          <Row label={t('status')}><RunStatusBadge status={run.status} /></Row>
          <Row label={t('model')}>
            {models.length
              ? models.join(', ')
              : plannedTiers.length
                ? plannedTiers.map((tr) => `${modelTierLabels[tr].label}${me.data?.models?.[tr] ? ` (${me.data.models[tr]})` : ''}`).join(', ')
                : me.data?.mockLlm ? t('mockModel') : t('default')}
          </Row>
          <Row label={t('workflow')}>
            {run.workflowId ? (
              <Link href={'/workflows/' + run.workflowId} className="text-accent underline-offset-2 hover:underline">{workflow.data?.name ?? t('viewWorkflow')}</Link>
            ) : t('adHoc')}
          </Row>
          {run.threadId && <Row label={t('thread')}><Link href={'/t/' + run.threadId} className="text-accent underline-offset-2 hover:underline">{t('openThread')}</Link></Row>}
          <Row label={t('started')}>{timeAgo(run.createdAt)}</Row>
          <Row label={t('updated')}>{timeAgo(run.updatedAt)}</Row>
        </dl>
      </Section>
    </aside>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3">
      <dt className="shrink-0 text-fg-subtle">{label}</dt>
      <dd className="min-w-0 break-words text-right">{children}</dd>
    </div>
  );
}
