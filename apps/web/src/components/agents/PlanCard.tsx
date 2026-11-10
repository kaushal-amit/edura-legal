'use client';
import { useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, ListChecks, Plus, Trash2 } from 'lucide-react';
import type { PlanStep } from '@edura/shared';
import { Button, Card, Input } from '@/components/ui';
import { IconBtn } from '@/components/grid/ColumnEditor';
import { Select, uid } from '@/components/vault/shared';
import { PLAN_KINDS, StepStatusIcon, planKindLabel } from './status';

type Draft = Pick<PlanStep, 'id' | 'title' | 'detail' | 'kind'>;

/**
 * The agent's plan. While the run awaits approval the steps can be edited, reordered,
 * removed or added; afterwards it is a read-only outline with live step status.
 */
export function PlanCard({ plan, editable, notes, approving, cancelling, onApprove, onCancel }: {
  plan: PlanStep[]; editable: boolean; notes?: Record<string, string>; approving?: boolean; cancelling?: boolean;
  onApprove: (steps: Draft[]) => void; onCancel: () => void;
}) {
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
  const valid = steps.length > 0 && steps.every((s) => s.title.trim());

  if (!editable) {
    return (
      <Card className="p-4">
        <div className="mb-3 flex items-center gap-2 text-sm font-medium"><ListChecks className="h-4 w-4 text-accent" />Plan</div>
        <ol className="space-y-2.5">
          {plan.map((s, i) => (
            <li key={s.id} className="flex gap-2.5">
              <StepStatusIcon status={s.status} className="mt-0.5" />
              <div className="min-w-0 flex-1">
                <div className={'text-sm ' + (s.status === 'skipped' ? 'text-fg-subtle line-through' : s.status === 'running' ? 'font-medium text-fg' : 'text-fg')}>
                  <span className="text-fg-subtle">{i + 1}. </span>{s.title}
                </div>
                {s.detail && <div className="text-xs text-fg-muted">{s.detail}</div>}
                {notes?.[s.id] && <div className="mt-0.5 text-xs text-fg-subtle">{notes[s.id]}</div>}
              </div>
              <span className="shrink-0 self-start rounded bg-surface-2 px-1.5 py-0.5 text-[10px] text-fg-muted">{planKindLabel(s.kind)}</span>
            </li>
          ))}
        </ol>
      </Card>
    );
  }

  return (
    <Card className="border-caution/40 p-4">
      <div className="mb-1 flex items-center gap-2 text-sm font-medium"><ListChecks className="h-4 w-4 text-accent" />Proposed plan</div>
      <p className="mb-3 text-xs text-fg-muted">Review the steps before work begins. You can reword, reorder, remove or add steps.</p>
      <ol className="space-y-2">
        {steps.map((s, i) => (
          <li key={s.id} className="rounded-[var(--radius)] border border-border bg-surface-2/60 p-2.5">
            <div className="flex items-center gap-2">
              <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-surface-3 text-[11px] font-semibold text-fg-muted">{i + 1}</span>
              <Input
                value={s.title}
                onChange={(e) => update(steps.map((x) => (x.id === s.id ? { ...x, title: e.target.value } : x)))}
                aria-label={`Step ${i + 1} title`}
                placeholder="What should happen in this step?"
                className="h-8 flex-1"
              />
              <Select
                value={s.kind}
                onChange={(e) => update(steps.map((x) => (x.id === s.id ? { ...x, kind: e.target.value } : x)))}
                aria-label={`Step ${i + 1} type`}
                className="h-8 w-36 text-xs"
              >
                {!PLAN_KINDS.some((k) => k.id === s.kind) && <option value={s.kind}>{planKindLabel(s.kind)}</option>}
                {PLAN_KINDS.map((k) => <option key={k.id} value={k.id}>{k.label}</option>)}
              </Select>
              <div className="flex shrink-0 items-center">
                <IconBtn label="Move step up" disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp className="h-3.5 w-3.5" /></IconBtn>
                <IconBtn label="Move step down" disabled={i === steps.length - 1} onClick={() => move(i, 1)}><ArrowDown className="h-3.5 w-3.5" /></IconBtn>
                <IconBtn label="Remove step" disabled={steps.length === 1} onClick={() => update(steps.filter((x) => x.id !== s.id))}><Trash2 className="h-3.5 w-3.5" /></IconBtn>
              </div>
            </div>
            <Input
              value={s.detail ?? ''}
              onChange={(e) => update(steps.map((x) => (x.id === s.id ? { ...x, detail: e.target.value } : x)))}
              aria-label={`Step ${i + 1} detail`}
              placeholder="Detail (optional)"
              className="ml-7 mt-1.5 h-7 w-[calc(100%-1.75rem)] text-xs"
            />
          </li>
        ))}
      </ol>
      <div className="mt-3 flex items-center justify-between gap-3">
        <Button variant="ghost" size="sm" onClick={() => update([...steps, { id: uid('plan'), title: '', kind: 'analyze' }])}>
          <Plus className="h-3.5 w-3.5" />Add step
        </Button>
        <div className="flex items-center gap-2">
          {touched && <button type="button" className="rounded text-xs text-fg-muted hover:text-fg" onClick={() => { setSteps(plan); setTouched(false); }}>Reset</button>}
          <Button variant="secondary" loading={cancelling} disabled={approving} onClick={onCancel}>Cancel run</Button>
          <Button
            loading={approving}
            disabled={!valid || cancelling}
            onClick={() => onApprove(steps.map((s) => ({ id: s.id, title: s.title.trim(), kind: s.kind, ...(s.detail?.trim() ? { detail: s.detail.trim() } : {}) })))}
          >
            Approve and run
          </Button>
        </div>
      </div>
    </Card>
  );
}
