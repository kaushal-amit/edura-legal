'use client';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { CornerDownRight, Plus, Trash2 } from 'lucide-react';
import {
  RESEARCH_MAX_SEARCHES_PER_STEP, RESEARCH_MAX_STEPS,
  type ResearchBudget, type ResearchPlanEdit, type ResearchPlanStep, type ResearchSourceId,
} from '@edura/shared';
import { Badge, Button, Card, Input, Select, StatusDot } from '@/components/ui';
import { SEARCH_STATUS, useSourceLabel } from './shared';

interface DraftSearch { id?: string; source: ResearchSourceId; query: string }
interface DraftStep { id?: string; question: string; searches: DraftSearch[] }

const toDraft = (plan: ResearchPlanStep[]): DraftStep[] =>
  plan.map((s) => ({ id: s.id, question: s.question, searches: s.searches.map((x) => ({ id: x.id, source: x.source, query: x.query })) }));

/** Editable plan (awaiting approval): sub-questions and their searches, plus the search budget. */
export function PlanEditor({ plan, available, budget, busy, onSave, onApprove, onCancel }: {
  plan: ResearchPlanStep[];
  available: ResearchSourceId[];
  budget: ResearchBudget;
  busy?: boolean;
  onSave(plan: ResearchPlanEdit, budget: Partial<ResearchBudget>): void;
  onApprove(plan: ResearchPlanEdit, budget: Partial<ResearchBudget>): void;
  onCancel(): void;
}) {
  const t = useTranslations('research.plan');
  const sourceLabel = useSourceLabel();
  const [steps, setSteps] = useState<DraftStep[]>(() => toDraft(plan));
  const [maxSearches, setMaxSearches] = useState(budget.maxSearches);
  const total = steps.reduce((n, s) => n + s.searches.length, 0);
  const valid = steps.length > 0 && steps.every((s) => s.question.trim() && s.searches.every((x) => x.query.trim())) && total <= maxSearches;
  const edit = (i: number, f: (s: DraftStep) => DraftStep) => setSteps((l) => l.map((s, j) => (j === i ? f(s) : s)));
  const out = (): ResearchPlanEdit => steps.map((s) => ({ ...s, question: s.question.trim(), searches: s.searches.map((x) => ({ ...x, query: x.query.trim() })) }));

  return (
    <Card className="space-y-5 p-5 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="font-display text-xl leading-tight">{t('review')}</h2>
          <p className="mt-1 text-ui text-fg-muted">{t('reviewHint')}</p>
        </div>
        <Badge tone={total > maxSearches ? 'negative' : 'neutral'}>{t('searchesUsed', { used: total, max: maxSearches })}</Badge>
      </div>
      <ol className="space-y-3">
        {steps.map((s, i) => (
          <li key={s.id ?? `new-${i}`} className="rounded-lg border border-border bg-surface-raised p-3">
            <div className="flex items-start gap-2">
              <span className="mt-1.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-surface-3 text-2xs font-medium tabular-nums text-fg-muted">{i + 1}</span>
              <Input aria-label={t('subQuestionN', { n: i + 1 })} value={s.question} onChange={(e) => edit(i, (x) => ({ ...x, question: e.target.value.slice(0, 1000) }))} />
              <Button type="button" variant="ghost" size="icon" aria-label={t('removeSubQuestionN', { n: i + 1 })} disabled={steps.length <= 1} onClick={() => setSteps((l) => l.filter((_, j) => j !== i))}>
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
            <ul className="mt-2 space-y-2 sm:pl-7">
              {s.searches.map((q, k) => (
                <li key={q.id ?? `n${k}`} className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
                  <CornerDownRight className="hidden h-4 w-4 shrink-0 text-fg-subtle sm:block" aria-hidden />
                  <Select aria-label={t('source')} value={q.source} className="w-full sm:w-44" onChange={(e) => edit(i, (x) => ({ ...x, searches: x.searches.map((y, m) => (m === k ? { ...y, source: e.target.value as ResearchSourceId } : y)) }))}>
                    {[...new Set([...available, q.source])].map((src) => <option key={src} value={src} disabled={!available.includes(src)}>{sourceLabel(src)}</option>)}
                  </Select>
                  <Input aria-label={t('searchQuery')} value={q.query} className="min-w-0 flex-1" onChange={(e) => edit(i, (x) => ({ ...x, searches: x.searches.map((y, m) => (m === k ? { ...y, query: e.target.value.slice(0, 500) } : y)) }))} />
                  <Button type="button" variant="ghost" size="icon" aria-label={t('removeSearch')} onClick={() => edit(i, (x) => ({ ...x, searches: x.searches.filter((_, m) => m !== k) }))}>
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </li>
              ))}
              <li>
                <Button type="button" variant="ghost" size="sm" disabled={!available.length || s.searches.length >= RESEARCH_MAX_SEARCHES_PER_STEP}
                  onClick={() => edit(i, (x) => ({ ...x, searches: [...x.searches, { source: available[0]!, query: x.question.slice(0, 120) }] }))}>
                  <Plus className="h-3.5 w-3.5" />{t('addSearch')}
                </Button>
              </li>
            </ul>
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Button type="button" variant="ghost" size="sm" disabled={steps.length >= RESEARCH_MAX_STEPS} onClick={() => setSteps((l) => [...l, { question: '', searches: [] }])}>
          <Plus className="h-3.5 w-3.5" />{t('addSubQuestion')}
        </Button>
        <label className="flex items-center gap-2 text-ui text-fg-muted">
          {t('maxSearches')}
          <Input type="number" min={1} max={40} value={maxSearches} className="w-20" onChange={(e) => setMaxSearches(Math.max(1, Math.min(40, Number(e.target.value) || 1)))} />
        </label>
      </div>
      <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-4">
        <Button type="button" variant="ghost" onClick={onCancel} disabled={busy}>{t('cancelRun')}</Button>
        <Button type="button" variant="secondary" onClick={() => onSave(out(), { maxSearches })} disabled={busy || !valid}>{t('savePlan')}</Button>
        <Button type="button" onClick={() => onApprove(out(), { maxSearches })} disabled={busy || !valid} loading={busy}>{t('approveRun')}</Button>
      </div>
    </Card>
  );
}

/** Read-only plan with live search status (running / done). */
export function PlanProgress({ plan }: { plan: ResearchPlanStep[] }) {
  const t = useTranslations('research.plan');
  const sourceLabel = useSourceLabel();
  return (
    <ol className="space-y-3">
      {plan.map((s, i) => (
        <li key={s.id} className="rounded-lg border border-border bg-surface p-4 shadow-card">
          <p className="flex items-start gap-2.5 text-ui font-medium leading-snug">
            <span className="mt-px flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-surface-3 text-2xs font-medium tabular-nums text-fg-muted">{i + 1}</span>
            <span className="min-w-0">{s.question}</span>
          </p>
          <ul className="mt-3 space-y-1.5 border-t border-border pt-3 sm:pl-7">
            {s.searches.map((q) => (
              <li key={q.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                <StatusDot tone={SEARCH_STATUS[q.status].tone} pulse={q.status === 'running'} label={t('searchStatus.' + q.status)} className="w-20 shrink-0 text-xs" />
                <span className="font-medium text-fg">{sourceLabel(q.source)}</span>
                <span className="min-w-0 truncate text-fg-muted">“{q.query}”</span>
                {q.resultCount != null && <span className="tabular-nums text-fg-subtle">{t('results', { count: q.resultCount })}</span>}
                {q.followUp && <Badge variant="outline">{t('followUp')}</Badge>}
                {q.note && <span className="text-fg-subtle">— {q.note}</span>}
              </li>
            ))}
            {!s.searches.length && <li className="text-xs text-fg-subtle">{t('noSearches')}</li>}
          </ul>
        </li>
      ))}
    </ol>
  );
}
