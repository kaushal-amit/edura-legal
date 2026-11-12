'use client';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, ListChecks, Plus, SkipForward, Trash2 } from 'lucide-react';
import type { PlanStep } from '@edura/shared';
import { Button, Card, Input, Select } from '@/components/ui';
import { uid } from '@/components/vault/shared';
import { PLAN_KINDS, StepStatusIcon, planKindLabel } from './status';

/** Small icon-only button for the plan rows (kept local so the run page does not pull in the grid column editor). */
function IconBtn({ label, children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className="rounded p-1 text-fg-subtle hover:bg-surface-2 hover:text-fg disabled:pointer-events-none disabled:opacity-40"
      {...props}
    >
      {children}
    </button>
  );
}

type Draft = Pick<PlanStep, 'id' | 'title' | 'detail' | 'kind' | 'optional'> & { skip?: boolean }; // Phase 8 — F: optional / skip

/**
 * The agent's plan. While the run awaits approval the steps can be edited, reordered,
 * removed or added; afterwards it is a read-only outline with live step status.
 */
export function PlanCard({ plan, editable, notes, approving, cancelling, onApprove, onCancel, onSkip, skipping }: {
  plan: PlanStep[]; editable: boolean; notes?: Record<string, string>; approving?: boolean; cancelling?: boolean;
  onApprove: (steps: Draft[]) => void; onCancel: () => void;
  /** Phase 8 — F: skip an optional step that has not run yet (while the run is in progress). */
  onSkip?: (stepId: string) => void; skipping?: string | null;
}) {
  const t = useTranslations('agentsL.plan');
  const [steps, setSteps] = useState<Draft[]>(plan);
  const [touched, setTouched] = useState(false);
  // Adopt a newly proposed plan unless the user has started editing.
  const planKey = plan.map((s) => s.id + s.title).join('|');
  useEffect(() => { if (!touched) setSteps(plan); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [planKey]);

  const update = (next: Draft[]) => { setSteps(next); setTouched(true); };
  const move = (i: number, d: -1 | 1) => {
    const j = i + d;
    if (j < 0 || j >= steps.length) return;
    const next = [...steps];
    [next[i], next[j]] = [next[j]!, next[i]!];
    update(next);
  };
  const valid = steps.length > 0 && steps.every((s) => s.title.trim()) && steps.some((s) => !s.skip);

  if (!editable) {
    return (
      <Card className="p-4">
        <div className="eyebrow mb-3 flex items-center gap-2"><ListChecks className="h-4 w-4" />{t('plan')}</div>
        <ol className="space-y-3">
          {plan.map((s, i) => (
            <li key={s.id} className="flex gap-2.5">
              <StepStatusIcon status={s.status} className="mt-0.5" />
              <div className="min-w-0 flex-1">
                <div className={'text-ui ' + (s.status === 'skipped' ? 'text-fg-subtle line-through' : s.status === 'running' ? 'font-medium text-fg' : 'text-fg')}>
                  <span className="text-fg-subtle">{i + 1}. </span>{s.title}
                </div>
                {s.detail && <div className="text-xs text-fg-muted">{s.detail}</div>}
                {notes?.[s.id] && <div className="mt-0.5 text-xs text-fg-subtle">{notes[s.id]}</div>}
              </div>
              {s.optional && onSkip && (!s.status || s.status === 'pending' || s.status === 'running') && (
                <button type="button" disabled={skipping === s.id} onClick={() => onSkip(s.id)} title={t('skipOptional')}
                  className="inline-flex shrink-0 items-center gap-1 self-start rounded-md px-1.5 py-0.5 text-2xs text-fg-muted hover:bg-surface-2 hover:text-fg disabled:opacity-50">
                  <SkipForward className="h-3 w-3" />{t('skip')}
                </button>
              )}
              {s.optional && <span className="shrink-0 self-start text-2xs text-fg-subtle">{t('optional')}</span>}
              <span className="shrink-0 self-start rounded-md bg-surface-2 px-1.5 py-0.5 text-2xs text-fg-muted">{planKindLabel(s.kind, t)}</span>
            </li>
          ))}
        </ol>
      </Card>
    );
  }

  return (
    <Card className="border-caution/50 p-4">
      <div className="mb-1 flex items-center gap-2 text-sm font-medium"><ListChecks className="h-4 w-4 text-caution" />{t('proposed')}</div>
      <p className="mb-3 text-xs text-fg-muted">{t('proposedHint')}</p>
      <ol className="space-y-2">
        {steps.map((s, i) => (
          <li key={s.id} className="rounded-lg border border-border bg-surface-raised p-2.5">
            <div className="flex items-center gap-2">
              <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-surface-3 text-2xs font-medium tabular-nums text-fg-muted">{i + 1}</span>
              {s.optional && (
                <label className="flex shrink-0 items-center gap-1 text-2xs text-fg-muted" title={t('skipInRun')}>
                  <input type="checkbox" checked={!!s.skip} onChange={(e) => update(steps.map((x) => (x.id === s.id ? { ...x, skip: e.target.checked } : x)))} aria-label={t('skipStepN', { n: i + 1 })} />{t('skip')}
                </label>
              )}
              <Input
                value={s.title}
                onChange={(e) => update(steps.map((x) => (x.id === s.id ? { ...x, title: e.target.value } : x)))}
                aria-label={t('stepTitleN', { n: i + 1 })}
                placeholder={t('stepPlaceholder')}
                className="flex-1"
              />
              <Select
                value={s.kind}
                onChange={(e) => update(steps.map((x) => (x.id === s.id ? { ...x, kind: e.target.value } : x)))}
                aria-label={t('stepTypeN', { n: i + 1 })}
                className="w-36 text-xs"
              >
                {!PLAN_KINDS.some((k) => k.id === s.kind) && <option value={s.kind}>{planKindLabel(s.kind, t)}</option>}
                {PLAN_KINDS.map((k) => <option key={k.id} value={k.id}>{t('kind.' + k.id)}</option>)}
              </Select>
              <div className="flex shrink-0 items-center">
                <IconBtn label={t('moveUp')} disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp className="h-3.5 w-3.5" /></IconBtn>
                <IconBtn label={t('moveDown')} disabled={i === steps.length - 1} onClick={() => move(i, 1)}><ArrowDown className="h-3.5 w-3.5" /></IconBtn>
                <IconBtn label={t('removeStep')} disabled={steps.length === 1} onClick={() => update(steps.filter((x) => x.id !== s.id))}><Trash2 className="h-3.5 w-3.5" /></IconBtn>
              </div>
            </div>
            <Input
              value={s.detail ?? ''}
              onChange={(e) => update(steps.map((x) => (x.id === s.id ? { ...x, detail: e.target.value } : x)))}
              aria-label={t('stepDetailN', { n: i + 1 })}
              placeholder={t('detailPlaceholder')}
              className="ml-7 mt-1.5 w-[calc(100%-1.75rem)] text-xs"
            />
          </li>
        ))}
      </ol>
      <div className="mt-3 flex items-center justify-between gap-3">
        <Button variant="ghost" size="sm" onClick={() => update([...steps, { id: uid('plan'), title: '', kind: 'analyze' }])}>
          <Plus className="h-3.5 w-3.5" />{t('addStep')}
        </Button>
        <div className="flex items-center gap-2">
          {touched && <button type="button" className="rounded text-xs text-fg-muted hover:text-fg" onClick={() => { setSteps(plan); setTouched(false); }}>{t('reset')}</button>}
          <Button variant="secondary" loading={cancelling} disabled={approving} onClick={onCancel}>{t('cancelRun')}</Button>
          <Button
            loading={approving}
            disabled={!valid || cancelling}
            onClick={() => onApprove(steps.map((s) => ({ id: s.id, title: s.title.trim(), kind: s.kind, ...(s.detail?.trim() ? { detail: s.detail.trim() } : {}), ...(s.optional ? { optional: true } : {}), ...(s.skip ? { skip: true } : {}) })))}
          >
            {t('approveRun')}
          </Button>
        </div>
      </div>
    </Card>
  );
}
