'use client';
// Phase 13 — A1: compact setup progress in the top bar (like the demo-mode and billing pills) until the checklist is
// done or hidden. The popover lists the next steps; the full checklist is on the home page.
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { ArrowRight, ListChecks } from 'lucide-react';
import { useActivation, useDismissActivation } from '@/lib/activation';
import { Button, Popover, PopoverContent, PopoverTrigger } from '@/components/ui';
import { stepHref } from './SetupChecklist';

export function ActivationPill() {
  const t = useTranslations('activationP13');
  const ts = useTranslations('activationP13.steps');
  const a = useActivation().data;
  const dismiss = useDismissActivation();
  if (!a || !a.visible || !a.steps.length) return null;
  const label = t(a.scope === 'workspace' ? 'pill.label' : 'pill.memberLabel', { done: a.done, total: a.total });
  const open = a.steps.filter((s) => !s.done).slice(0, 3);
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={label}
          className="mr-1 inline-flex h-7 items-center gap-1.5 rounded-full border border-accent/30 bg-accent-soft px-2.5 text-xs font-medium text-accent transition-colors hover:border-accent/50"
        >
          <ListChecks className="h-3.5 w-3.5 shrink-0" aria-hidden />
          <span className="max-sm:hidden">{label}</span>
          <span className="tabular-nums sm:hidden" aria-hidden>{a.done}/{a.total}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[min(340px,calc(100vw-32px))] p-4">
        <p className="text-ui font-medium text-fg">{label}</p>
        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-surface-3" aria-hidden>
          <div className="h-full rounded-full bg-accent" style={{ width: `${a.total ? (a.done / a.total) * 100 : 0}%` }} />
        </div>
        {open.length > 0 && (
          <>
            <p className="eyebrow mt-4">{t('pill.next')}</p>
            <ul className="mt-1.5 space-y-0.5">
              {open.map((s) => (
                <li key={s.id}>
                  <Link href={s.id === 'ask_cited_question' ? '/#setup' : stepHref(s, a.samples)}
                    className="flex items-center justify-between gap-2 rounded-md px-2 py-1.5 text-ui text-fg transition-colors hover:bg-surface-2">
                    <span className="min-w-0 truncate">{a.scope === 'member' && s.id === 'ask_cited_question' ? ts('ask_cited_question.memberTitle') : ts(`${s.id}.title`)}</span>
                    <ArrowRight className="h-3.5 w-3.5 shrink-0 text-fg-subtle" aria-hidden />
                  </Link>
                </li>
              ))}
            </ul>
          </>
        )}
        <div className="mt-3 flex items-center justify-between gap-2 border-t border-border pt-3">
          <Link href="/#setup" className="text-ui font-medium text-accent underline-offset-2 hover:underline">{t('pill.open')}</Link>
          <Button variant="ghost" size="sm" onClick={() => dismiss.mutate(true)}>{t('hide')}</Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
