'use client';
// Phase 13 — A1: first-run setup checklist on the home page. Owners and admins see the workspace checklist (with the
// starter packs and the team type); members see their own two steps. Steps complete themselves from real activity;
// each says why it matters, has a "Do it" deep link and, where one exists, an Academy lesson.
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Briefcase, Building2, Check, Circle, GraduationCap, Shapes, X } from 'lucide-react';
import type { ActivationOrgType, ActivationStateDTO, ActivationStepDTO, ActivationProfile, StarterPackId, ThreadDetailDTO } from '@edura/shared';
import { api } from '@/lib/api';
import { threadUrlWithPrompt, usePromptDraft } from '@/lib/assist';
import { useActivation, useActivationOrgType, useActivationProfile, useDismissActivation } from '@/lib/activation';
import { errorMessage } from '@/lib/hooks';
import { intlLocale } from '@/i18n/format';
import { Badge, Button, Card, SegmentedControl, Skeleton, Tooltip, buttonVariants } from '@/components/ui';
import { cn } from '@/lib/utils';
import { RemoveSamplesButton, StarterPackChooser } from './StarterPacks';
import { toast } from 'sonner';

/** Where "Do it" goes for a step, using the sample content when it is there. */
export function stepHref(step: ActivationStepDTO, s: ActivationStateDTO['samples']): string {
  if (step.id === 'playbook_review' && s.contractId) return `/contracts/${s.contractId}`;
  if (step.id === 'build_chronology' && s.chronologyId) return `/chronologies/${s.chronologyId}`;
  return step.href;
}

export function SetupChecklist() {
  const q = useActivation();
  const a = q.data;
  if (q.isLoading) return <Skeleton className="mt-12 h-[320px] rounded-lg" />;
  if (!a || !a.visible || !a.steps.length) return null;
  return <ChecklistCard a={a} />;
}

function ChecklistCard({ a }: { a: ActivationStateDTO }) {
  const t = useTranslations('activationP13');
  const workspace = a.scope === 'workspace';
  const dismiss = useDismissActivation();
  const profile = useActivationProfile();
  const anyPack = a.packs.some((p) => p.loaded);
  const pct = a.total ? Math.round((a.done / a.total) * 100) : 0;
  const nextId = a.steps.find((s) => !s.done && !s.optional)?.id;

  return (
    <section id="setup" aria-labelledby="setup-title" className="mt-12 scroll-mt-6">
      <Card>
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border px-4 py-3.5 sm:px-5">
          <div className="min-w-0">
            <h2 id="setup-title" className="font-display text-xl text-fg">{workspace ? t('title') : t('memberTitle')}</h2>
            <p className="mt-0.5 text-xs text-fg-muted">{t('subtitle')}</p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {workspace && (
              <SegmentedControl<ActivationProfile> size="sm" aria-label={t('profile.label')} value={a.profile}
                onValueChange={(v) => profile.mutate(v)}
                options={[{ value: 'in_house', label: t('profile.in_house') }, { value: 'law_firm', label: t('profile.law_firm') }]} />
            )}
            <Tooltip content={t('hideChecklist')}>
              <Button variant="ghost" size="icon-sm" aria-label={t('hideChecklist')} onClick={() => dismiss.mutate(true)}><X className="h-4 w-4" /></Button>
            </Tooltip>
          </div>
        </div>

        <div className="flex items-center gap-3 px-4 pt-4 sm:px-5">
          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-3" role="progressbar" aria-valuemin={0} aria-valuemax={a.total} aria-valuenow={a.done} aria-label={t('progress', { done: a.done, total: a.total })}>
            <div className="h-full rounded-full bg-accent transition-[width] duration-300" style={{ width: `${pct}%` }} />
          </div>
          <span className="shrink-0 text-xs tabular-nums text-fg-muted" aria-live="polite">{t('progress', { done: a.done, total: a.total })}</span>
        </div>

        {workspace && a.canManagePacks && !a.orgType && <OrgTypeQuestion />}
        {workspace && a.canManagePacks && a.orgType && !anyPack && !a.hasSamples && (
          <div className="px-4 pt-4 sm:px-5">
            <p className="text-ui font-medium text-fg">{t('starter.title')}</p>
            <p className="mt-0.5 text-xs leading-relaxed text-fg-muted">{t('starter.body')}</p>
            <StarterPackChooser className="mt-3" only={PACKS_FOR[a.orgType]} />
          </div>
        )}

        <ol className="mt-2 divide-y divide-border">
          {a.steps.map((s) => <StepRow key={s.id} step={s} a={a} next={s.id === nextId} />)}
        </ol>

        {a.hasSamples && a.canManagePacks && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-b-lg border-t border-border bg-surface-raised px-4 py-2.5 sm:px-5">
            <span className="text-xs text-fg-muted">{t('starter.samplesLoaded')}</span>
            <RemoveSamplesButton />
          </div>
        )}
      </Card>
    </section>
  );
}

/** The pack(s) offered for each first-run answer. */
const PACKS_FOR: Record<ActivationOrgType, StarterPackId[]> = { in_house: ['in_house'], law_firm: ['law_firm'], other: ['in_house', 'law_firm'] };

/** First run: one question that picks the checklist variant and the starter pack offered. */
function OrgTypeQuestion() {
  const t = useTranslations('activationP13.orgType');
  const set = useActivationOrgType();
  const options: { id: ActivationOrgType; icon: typeof Building2 }[] = [
    { id: 'in_house', icon: Building2 }, { id: 'law_firm', icon: Briefcase }, { id: 'other', icon: Shapes },
  ];
  return (
    <fieldset className="px-4 pt-4 sm:px-5">
      <legend className="text-ui font-medium text-fg">{t('question')}</legend>
      <p className="mt-0.5 text-xs leading-relaxed text-fg-muted">{t('help')}</p>
      <div className="mt-3 grid gap-2 sm:grid-cols-3">
        {options.map(({ id, icon: Icon }) => (
          <button key={id} type="button" disabled={set.isPending} onClick={() => set.mutate(id)}
            className="flex min-h-[44px] items-start gap-2.5 rounded-lg border border-border bg-surface p-3 text-left transition-colors hover:border-border-strong hover:bg-surface-2 disabled:opacity-60">
            <Icon className="mt-0.5 h-4 w-4 shrink-0 text-fg-subtle" aria-hidden />
            <span className="min-w-0">
              <span className="block text-ui font-medium text-fg">{t(`${id}.label`)}</span>
              <span className="mt-0.5 block text-xs leading-relaxed text-fg-muted">{t(`${id}.desc`)}</span>
            </span>
          </button>
        ))}
      </div>
    </fieldset>
  );
}

function StepRow({ step, a, next }: { step: ActivationStepDTO; a: ActivationStateDTO; next: boolean }) {
  const t = useTranslations('activationP13');
  const ts = useTranslations('activationP13.steps');
  const locale = useLocale();
  const title = a.scope === 'member' && step.id === 'ask_cited_question' ? ts('ask_cited_question.memberTitle') : ts(`${step.id}.title`);
  const date = step.completedAt ? new Intl.DateTimeFormat(intlLocale(locale), { day: 'numeric', month: 'short' }).format(new Date(step.completedAt)) : '';
  return (
    <li className={cn('flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:gap-4 sm:px-5', next && 'bg-surface-raised')}>
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <span className={cn('mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full', step.done ? 'bg-accent text-accent-fg' : 'text-fg-subtle')} aria-hidden>
          {step.done ? <Check className="h-3 w-3" /> : <Circle className="h-[18px] w-[18px]" />}
        </span>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className={cn('text-ui font-medium', step.done ? 'text-fg-muted' : 'text-fg')}>{title}</span>
            {step.optional && <Badge>{t('optional')}</Badge>}
            {!step.done && <span className="sr-only">{t('notDone')}</span>}
          </div>
          <p className="mt-0.5 text-xs leading-relaxed text-fg-muted">{step.done ? t('doneOn', { date }) : ts(`${step.id}.why`)}</p>
        </div>
      </div>
      {!step.done && (
        <div className="flex shrink-0 items-center gap-1 pl-8 sm:pl-0">
          {step.lesson && (
            <Link href={`/academy#${step.lesson}`} className={buttonVariants({ variant: 'ghost', size: 'sm' })} aria-label={t('lessonFor', { step: title })}>
              <GraduationCap className="h-3.5 w-3.5" />{t('lesson')}
            </Link>
          )}
          <DoIt step={step} a={a} primary={next} label={title} />
        </div>
      )}
    </li>
  );
}

/** "Do it": a link, or for the first question an action that asks about the sample documents straight away. */
function DoIt({ step, a, primary, label }: { step: ActivationStepDTO; a: ActivationStateDTO; primary: boolean; label: string }) {
  const t = useTranslations('activationP13');
  const router = useRouter();
  const qc = useQueryClient();
  const queue = usePromptDraft((s) => s.queue);
  const [busy, setBusy] = useState(false);
  const variant = primary ? 'primary' : 'secondary';
  const s = a.samples;

  if (step.id === 'ask_cited_question') {
    const pack = a.packs.find((p) => p.loaded)?.id ?? a.profile;
    if (s.projectId && s.filesTotal > 0) {
      const ready = s.filesReady >= s.filesTotal;
      const ask = async () => {
        setBusy(true);
        try {
          const thread = await api.post<ThreadDetailDTO>('/threads', { title: t('sampleThreadTitle') });
          void qc.invalidateQueries({ queryKey: ['threads'] });
          router.push(threadUrlWithPrompt(thread.id, {
            content: t(`samplePrompt.${pack}`), context: { sources: [], projectIds: [s.projectId!], fileIds: [] }, mode: 'answer',
          }));
        } catch (e) {
          toast.error(errorMessage(e));
          setBusy(false);
        }
      };
      return (
        <Button size="sm" variant={variant} disabled={!ready} loading={busy} onClick={() => void ask()} aria-label={`${t('askSample')}: ${label}`}>
          {ready ? t('askSample') : t('preparingSamples', { ready: s.filesReady, total: s.filesTotal })}
          {ready && <ArrowRight className="h-3.5 w-3.5" />}
        </Button>
      );
    }
    // No samples: put a starter question in the composer above.
    return (
      <Button size="sm" variant={variant} aria-label={`${t('doIt')}: ${label}`}
        onClick={() => { queue(t('firstPrompt')); window.document.querySelector('main')?.scrollTo({ top: 0, behavior: 'smooth' }); }}>
        {t('doIt')}<ArrowRight className="h-3.5 w-3.5" />
      </Button>
    );
  }
  return (
    <Link href={stepHref(step, s)} className={buttonVariants({ variant, size: 'sm' })} aria-label={`${t('doIt')}: ${label}`}>
      {t('doIt')}<ArrowRight className="h-3.5 w-3.5" />
    </Link>
  );
}
