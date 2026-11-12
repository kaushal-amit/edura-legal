'use client';
// Phase 11 — B5: guardrail results on the run page (a chip per check, details on click) and, for simulation runs,
// what the sandbox stopped. Also the small status chip used in run history lists.
import { useTranslations } from 'next-intl';
import { CheckCircle2, CircleAlert, FlaskConical, OctagonX, ShieldCheck } from 'lucide-react';
import type { GuardrailCheckResult, GuardrailEvaluationDTO, GuardrailStatus } from '@edura/shared';
import { Badge, Card, Popover, PopoverContent, PopoverTrigger, type Tone } from '@/components/ui';
import { cn } from '@/lib/utils';
import { useRunGuardrails } from './hooks';

const STATUS_TONE: Record<GuardrailStatus, Tone> = { pass: 'positive', warn: 'caution', fail: 'negative' };

/** pass / warn / fail of one check, from its result and policy. */
export function checkStatus(r: GuardrailCheckResult): GuardrailStatus | 'skipped' {
  if (r.status === 'pass') return 'pass';
  if (r.status === 'fail') return r.policy === 'block' ? 'fail' : 'warn';
  return 'skipped';
}

export function GuardrailStatusChip({ status, className }: { status: GuardrailStatus; className?: string }) {
  const t = useTranslations('guardrailsP11.run');
  const Icon = status === 'pass' ? CheckCircle2 : status === 'warn' ? CircleAlert : OctagonX;
  return <Badge tone={STATUS_TONE[status]} className={className}><Icon aria-hidden />{t(`status.${status}`)}</Badge>;
}

function CheckChip({ r }: { r: GuardrailCheckResult }) {
  const t = useTranslations('guardrailsP11');
  const s = checkStatus(r);
  const tone: Tone = s === 'skipped' ? 'neutral' : STATUS_TONE[s];
  const Icon = s === 'pass' ? CheckCircle2 : s === 'fail' ? OctagonX : CircleAlert;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" className="rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]" aria-label={`${t(`kind.${r.kind}`)}: ${t(`run.status.${s}`)}`}>
          <Badge tone={tone} className="min-h-7 cursor-pointer sm:min-h-0"><Icon aria-hidden />{t(`kind.${r.kind}`)}</Badge>
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-[min(340px,calc(100vw-32px))] space-y-2 p-3 text-ui">
        <div className="flex items-center justify-between gap-2">
          <span className="font-medium">{t(`kind.${r.kind}`)}</span>
          <Badge tone={tone}>{t(`run.status.${s}`)}</Badge>
        </div>
        <p className="text-fg-muted">{r.message}</p>
        {!!r.details?.length && (
          <ul className="list-disc space-y-1 pl-4 text-xs text-fg-muted">
            {r.details.map((d, i) => <li key={i} className="break-words">{d}</li>)}
          </ul>
        )}
        <p className="text-xs text-fg-subtle">
          {t('policyLabel')}: {t(`policy.${r.policy}`)}{r.source ? ` · ${t(`run.source.${r.source}`)}` : ''}
        </p>
      </PopoverContent>
    </Popover>
  );
}

/** The latest evaluation of each checked step (a retried step shows its final attempt). */
function latestPerStep(evals: GuardrailEvaluationDTO[]): GuardrailEvaluationDTO[] {
  const m = new Map<string, GuardrailEvaluationDTO>();
  for (const e of evals) m.set(e.planStepId ?? 'final', e);
  return [...m.values()];
}

export function RunGuardrails({ runId, live }: { runId: string; live: boolean }) {
  const t = useTranslations('guardrailsP11.run');
  const q = useRunGuardrails(runId, live);
  const d = q.data;
  if (!d || (d.status === 'none' && !d.sandbox)) return null;
  const latest = latestPerStep(d.evaluations);
  const retried = new Set(d.evaluations.filter((e) => e.outcome === 'retry').map((e) => e.planStepId ?? 'final'));
  return (
    <section aria-label={t('title')} className="space-y-3">
      {d.sandbox && (
        <Card className="space-y-2 bg-info-soft p-4">
          <h2 className="flex items-center gap-2 text-sm font-medium"><FlaskConical className="h-4 w-4" aria-hidden />{t('sandboxTitle')}</h2>
          <p className="text-xs text-fg-muted">{t('sandboxHint')}</p>
          {d.sideEffects.length > 0 ? (
            <ul className="space-y-1 text-xs">
              {d.sideEffects.map((e, i) => (
                <li key={i} className="flex flex-wrap gap-x-2">
                  <Badge tone="info">{t(`effect.${e.kind}`)}</Badge>
                  <span className="min-w-0 break-words text-fg-muted">{e.label}{e.detail && e.detail !== e.label ? ` — ${e.detail}` : ''}</span>
                </li>
              ))}
            </ul>
          ) : <p className="text-xs text-fg-subtle">{t('noEffects')}</p>}
        </Card>
      )}
      {d.status !== 'none' && (
        <Card className="space-y-3 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 text-sm font-medium"><ShieldCheck className="h-4 w-4" aria-hidden />{t('title')}</h2>
            <GuardrailStatusChip status={d.status} />
          </div>
          {latest.map((e) => (
            <div key={e.id} className="space-y-1.5">
              <div className={cn('flex flex-wrap items-center gap-x-2 text-xs text-fg-subtle')}>
                <span className="font-medium text-fg-muted">{e.planStepId ? e.stepTitle : t('finalOutput')}</span>
                {retried.has(e.planStepId ?? 'final') && <span>· {t('retried')}</span>}
                {e.outcome === 'block' && <span className="text-negative">· {t('blocked')}</span>}
              </div>
              <div className="flex flex-wrap gap-1.5">{e.results.map((r) => <CheckChip key={r.validatorId} r={r} />)}</div>
            </div>
          ))}
        </Card>
      )}
    </section>
  );
}
