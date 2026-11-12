'use client';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { CornerDownRight, Plus, Trash2 } from 'lucide-react';
import {
  RESEARCH_MAX_SEARCHES_PER_STEP, RESEARCH_MAX_STEPS,
  type ResearchBudget, type ResearchPlanEdit, type ResearchPlanStep, type ResearchSourceId,
} from '@edura/shared';
import { Badge, Button, Card, Input, Select } from '@/components/ui';
import { SEARCH_STATUS, SOURCE_LABEL } from './shared';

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
  const [steps, setSteps] = useState<DraftStep[]>(() => toDraft(plan));
  const [maxSearches, setMaxSearches] = useState(budget.maxSearches);
  const total = steps.reduce((n, s) => n + s.searches.length, 0);
  const valid = steps.length > 0 && steps.every((s) => s.question.trim() && s.searches.every((x) => x.query.trim())) && total <= maxSearches;
  const edit = (i: number, f: (s: DraftStep) => DraftStep) => setSteps((l) => l.map((s, j) => (j === i ? f(s) : s)));
  const out = (): ResearchPlanEdit => steps.map((s) => ({ ...s, question: s.question.trim(), searches: s.searches.map((x) => ({ ...x, query: x.query.trim() })) }));

  return (
    <Card className="space-y-4 p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="font-display text-lg">{t('review')}</h2>
          <p className="text-sm text-fg-muted">{t('reviewHint')}</p>
        </div>
        <Badge tone={total > maxSearches ? 'negative' : 'neutral'}>{t('searchesUsed', { used: total, max: maxSearches })}</Badge>
      </div>
      <ol className="space-y-3">
        {steps.map((s, i) => (
          <li key={s.id ?? `new-${i}`} className="rounded-md border border-border p-3">
            <div className="flex items-start gap-2">
              <span className="mt-2 w-5 shrink-0 text-xs font-semibold text-fg-subtle">{i + 1}.</span>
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
                    {[...new Set([...available, q.source])].map((src) => <option key={src} value={src} disabled={!available.includes(src)}>{SOURCE_LABEL[src]}</option>)}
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
        <label className="flex items-center gap-2 text-xs text-fg-muted">
          {t('maxSearches')}
          <Input type="number" min={1} max={40} value={maxSearches} className="w-20" onChange={(e) => setMaxSearches(Math.max(1, Math.min(40, Number(e.target.value) || 1)))} />
        </label>
      </div>
      <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-3">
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
  return (
    <ol className="space-y-3">
      {plan.map((s, i) => (
        <li key={s.id} className="rounded-md border border-border bg-surface p-3">
          <p className="text-sm font-medium"><span className="mr-1 text-fg-subtle">{i + 1}.</span>{s.question}</p>
          <ul className="mt-2 space-y-1">
            {s.searches.map((q) => (
              <li key={q.id} className="flex flex-wrap items-center gap-2 text-xs">
                <Badge tone={SEARCH_STATUS[q.status].tone}>{t('searchStatus.' + q.status)}</Badge>
                <span className="font-medium">{SOURCE_LABEL[q.source]}</span>
                <span className="min-w-0 truncate text-fg-muted">“{q.query}”</span>
                {q.resultCount != null && <span className="text-fg-subtle">{t('results', { count: q.resultCount })}</span>}
                {q.followUp && <Badge tone="accent">{t('followUp')}</Badge>}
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
