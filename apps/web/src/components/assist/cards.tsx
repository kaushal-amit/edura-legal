'use client';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, FileText, ListChecks, PenLine } from 'lucide-react';
import type { AgentRunDetailDTO, AgentRunStatus, PlanStep } from '@edura/shared';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { Badge, Card, Skeleton, Spinner } from '@/components/ui';

const RUN_STATUS: Record<AgentRunStatus, { tone: 'neutral' | 'accent' | 'positive' | 'caution' | 'negative' }> = {
  planning: { tone: 'neutral' },
  awaiting_approval: { tone: 'caution' },
  running: { tone: 'accent' },
  awaiting_input: { tone: 'caution' },
  completed: { tone: 'positive' },
  failed: { tone: 'negative' },
  cancelled: { tone: 'neutral' },
};

/** A proposed multi-step plan. Review, editing and approval happen on the agent run page. */
export function PlanCard({ runId, steps, live }: { runId: string; steps?: PlanStep[]; live?: boolean }) {
  const t = useTranslations('assist');
  const run = useQuery({
    queryKey: ['agent-run', runId],
    queryFn: () => api.get<AgentRunDetailDTO>(`/agents/runs/${runId}`),
    enabled: !live,
    retry: false,
  });
  const plan = run.data?.plan?.length ? run.data.plan : steps ?? [];
  const statusKey: AgentRunStatus | null = run.data ? run.data.status : live ? 'awaiting_approval' : null;
  const status = statusKey ? { ...RUN_STATUS[statusKey], label: t(`runStatus.${statusKey}`) } : null;
  const cta = !run.data || run.data.status === 'awaiting_approval' ? t('reviewApprovePlan') : t('openAgentRun');

  return (
    <Card className="my-3 overflow-hidden">
      <div className="flex items-center gap-2 border-b border-border bg-surface-2/60 px-4 py-2.5">
        <ListChecks className="h-4 w-4 text-accent" />
        <span className="text-[13px] font-medium">{t('proposedPlan')}</span>
        {status && <Badge tone={status.tone} className="ml-auto">{status.label}</Badge>}
      </div>
      <div className="px-4 py-3">
        {run.isLoading && !plan.length && (
          <div className="space-y-2"><Skeleton className="h-3.5 w-3/4" /><Skeleton className="h-3.5 w-2/3" /><Skeleton className="h-3.5 w-1/2" /></div>
        )}
        {run.isError && !plan.length && <p className="text-[13px] text-fg-muted">{t('planLoadError')}</p>}
        <ol className="space-y-2.5">
          {plan.map((s, i) => (
            <li key={s.id} className="flex gap-3 text-[13px]">
              <span className={cn(
                'mt-px flex h-5 w-5 shrink-0 items-center justify-center rounded-full border text-[11px] font-medium tabular-nums',
                s.status === 'done' ? 'border-transparent bg-positive-soft text-positive' : s.status === 'error' ? 'border-transparent bg-negative-soft text-negative' : 'border-border-strong text-fg-muted',
              )}>
                {s.status === 'running' ? <Spinner className="h-3 w-3" /> : i + 1}
              </span>
              <div className="min-w-0">
                <div className="font-medium">{s.title}</div>
                {s.detail && <div className="mt-0.5 text-xs leading-relaxed text-fg-muted">{s.detail}</div>}
              </div>
            </li>
          ))}
        </ol>
      </div>
      <div className="flex justify-end border-t border-border px-4 py-2.5">
        <Link href={`/agents/${runId}`} className="inline-flex h-8 items-center gap-1.5 rounded-[var(--radius)] bg-accent px-3 text-[13px] font-medium text-accent-fg transition-colors hover:bg-accent-hover">
          {cta} <ArrowRight className="h-3.5 w-3.5" />
        </Link>
      </div>
    </Card>
  );
}

/** Compact entry point to a long-form draft; opens the editor beside the thread. */
export function DraftCard({ title, markdown, streaming, active, onOpen }: { title: string; markdown: string; streaming?: boolean; active?: boolean; onOpen: () => void }) {
  const t = useTranslations('assist');
  const words = markdown.trim() ? markdown.trim().split(/\s+/).length : 0;
  const excerpt = markdown.replace(/\[\[c:\d+\]\]/g, '').replace(/[#*_>`|-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 220);
  return (
    <Card className={cn('my-3 transition-colors', active && 'border-accent')}>
      <button type="button" onClick={onOpen} className="flex w-full items-start gap-3 rounded-lg p-4 text-left hover:bg-surface-2/60">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-accent-soft text-accent">
          <FileText className="h-4 w-4" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-display text-[17px]">{title || t('draft')}</span>
          <span className="mt-0.5 flex items-center gap-1.5 text-xs text-fg-subtle">
            {streaming ? <><Spinner className="h-3 w-3" /> {t('drafting')} {words > 0 && t('wordCount', { count: words })}</> : <>{t('draftDocument')} · {t('wordCount', { count: words })}</>}
          </span>
          {excerpt && <span className="mt-2 line-clamp-2 text-[13px] leading-relaxed text-fg-muted">{excerpt}</span>}
        </span>
        <span className="hidden h-7 shrink-0 items-center gap-1.5 rounded-[var(--radius)] border border-border-strong px-2.5 text-xs font-medium sm:inline-flex">
          <PenLine className="h-3.5 w-3.5" /> {active ? t('open') : t('openEditor')}
        </span>
      </button>
    </Card>
  );
}
