'use client';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { ChevronDown, ChevronRight, FileSearch, FlaskConical, Hand, MessageSquareReply, PenLine, RotateCcw, ShieldCheck, SkipForward, Sparkles, Table2, Wrench, type LucideIcon } from 'lucide-react';
import type { AgentStepDTO, PlanStep } from '@edura/shared';
import { Spinner } from '@/components/ui';

const KIND_ICONS: Record<string, LucideIcon> = {
  retrieve: FileSearch, search: FileSearch, tool: Wrench, analyze: Sparkles, llm: Sparkles, grid: Table2,
  draft: PenLine, question: Hand, ask_user: Hand, checkpoint: Hand, answer: MessageSquareReply, input: MessageSquareReply,
  retry: RotateCcw, skip_request: SkipForward, // Phase 8 — F
  guardrail: ShieldCheck, sandbox: FlaskConical, // Phase 11 — B5
};

function formatDuration(ms: number | null): string | null {
  if (ms == null) return null;
  if (ms < 1000) return ms + ' ms';
  const s = ms / 1000;
  return s < 60 ? s.toFixed(1) + ' s' : Math.floor(s / 60) + ' m ' + Math.round(s % 60) + ' s';
}

/** Best-effort rendering of a step's stored output (shape varies by step kind). */
function outputText(output: unknown): string | null {
  if (output == null) return null;
  if (typeof output === 'string') return output.trim() || null;
  if (typeof output === 'object') {
    const o = output as Record<string, unknown>;
    for (const k of ['summary', 'text', 'answer', 'content', 'markdown', 'note', 'error']) {
      if (typeof o[k] === 'string' && (o[k] as string).trim()) return o[k] as string;
    }
    try {
      const json = JSON.stringify(output, null, 2);
      return json === '{}' || json === '[]' ? null : json;
    } catch {
      return null;
    }
  }
  return String(output);
}

/** Chronological log of what the agent did, grouped under the plan step it belongs to. */
export function StepLog({ steps, plan, activity }: { steps: AgentStepDTO[]; plan: PlanStep[]; activity?: string | null }) {
  const t = useTranslations('agentsL.log');
  const ordered = [...steps].sort((a, b) => a.ordinal - b.ordinal);
  const titleOf = new Map(plan.map((p, i) => [p.id, `${i + 1}. ${p.title}`]));
  let lastPlan: string | null | undefined;

  return (
    <div>
      <h2 className="eyebrow mb-2">{t('activity')}</h2>
      {ordered.length === 0 && !activity ? (
        <p className="text-sm text-fg-subtle">{t('nothingYet')}</p>
      ) : (
        <ol className="space-y-1.5">
          {ordered.map((s) => {
            const heading = s.planStepId && s.planStepId !== lastPlan ? titleOf.get(s.planStepId) : null;
            lastPlan = s.planStepId;
            return (
              <li key={s.id}>
                {heading && <div className="eyebrow mb-1.5 mt-4 first:mt-0">{heading}</div>}
                <StepRow step={s} />
              </li>
            );
          })}
          {activity && (
            <li className="flex items-center gap-2.5 rounded-md px-2.5 py-2 text-ui text-fg-muted" aria-live="polite">
              <Spinner className="text-accent" />{activity}
            </li>
          )}
        </ol>
      )}
    </div>
  );
}

function StepRow({ step }: { step: AgentStepDTO }) {
  const [open, setOpen] = useState(false);
  const Icon = KIND_ICONS[step.kind] ?? Wrench;
  const text = outputText(step.output);
  const duration = formatDuration(step.durationMs);
  const isAnswer = step.kind === 'answer';
  return (
    <div className="rounded-lg border border-border bg-surface">
      <button
        type="button"
        onClick={() => text && setOpen((o) => !o)}
        aria-expanded={text ? open : undefined}
        className={'flex w-full items-center gap-2.5 px-2.5 py-2 text-left ' + (text ? 'hover:bg-surface-2' : 'cursor-default')}
      >
        <Icon className={'h-3.5 w-3.5 shrink-0 ' + (isAnswer ? 'text-fg-subtle' : 'text-fg-muted')} />
        <span className="min-w-0 flex-1 truncate text-ui">{step.label}</span>
        {duration && <span className="shrink-0 text-2xs tabular-nums text-fg-subtle">{duration}</span>}
        {text && (open ? <ChevronDown className="h-3.5 w-3.5 shrink-0 text-fg-subtle" /> : <ChevronRight className="h-3.5 w-3.5 shrink-0 text-fg-subtle" />)}
      </button>
      {open && text && (
        <div className="max-h-72 overflow-auto whitespace-pre-wrap break-words border-t border-border bg-surface-raised px-3 py-2 text-xs leading-relaxed text-fg-muted">
          {text}
        </div>
      )}
    </div>
  );
}
