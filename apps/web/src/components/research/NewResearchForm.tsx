'use client';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Info, Telescope } from 'lucide-react';
import { toast } from 'sonner';
import {
  RESEARCH_JURISDICTIONS,
  type KnowledgeSourceId, type ProjectDTO, type ResearchConfigDTO, type ResearchRunDTO,
} from '@edura/shared';
import { Button, Card, Checkbox, Field, Input, Skeleton, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { errText } from './shared';

const MAX_PROJECTS = 20;

/** Ask a research question: jurisdictions, public sources, optional Vault projects and a search budget. */
export function NewResearchForm({ disabled }: { disabled?: boolean }) {
  const t = useTranslations('research.form');
  const router = useRouter();
  const [question, setQuestion] = useState('');
  const [jurisdictions, setJurisdictions] = useState<string[]>([]);
  const [picked, setSelected] = useState<KnowledgeSourceId[] | null>(null);
  const [projectIds, setProjectIds] = useState<string[]>([]);
  const [maxSearches, setMaxSearches] = useState<number | ''>('');
  const config = useQuery({ queryKey: ['research-config'], queryFn: () => api.get<ResearchConfigDTO>('/research/config'), staleTime: 60_000 });
  const projects = useQuery({ queryKey: ['projects'], queryFn: () => api.get<ProjectDTO[]>('/projects') });

  // Until the user changes it, the selection is every usable source except the open web.
  const selected = picked ?? (config.data?.sources ?? []).filter((s) => s.enabled && s.configured && s.reachable !== false && s.id !== 'web').map((s) => s.id);

  const toggle = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  const create = useMutation({
    mutationFn: () => api.post<ResearchRunDTO>('/research', {
      question, jurisdictions, sources: selected, projectIds,
      ...(maxSearches ? { budget: { maxSearches: Number(maxSearches) } } : {}),
    }),
    onSuccess: (r) => { toast.success(t('planning')); router.push(`/research/${r.id}`); },
    onError: (e) => toast.error(errText(e, t('startFailed'))),
  });
  const usable = (config.data?.sources ?? []).filter((s) => selected.includes(s.id) && s.enabled && s.configured).length + projectIds.length;
  const canSubmit = !disabled && question.trim().length >= 3 && usable > 0 && !create.isPending;

  return (
    <Card className="p-5 sm:p-6">
      <form className="space-y-6" onSubmit={(e) => { e.preventDefault(); if (canSubmit) create.mutate(); }}>
        <Field label={t('question')} htmlFor="research-question">
          <Textarea id="research-question" value={question} onChange={(e) => setQuestion(e.target.value.slice(0, 4000))} rows={4} disabled={disabled}
            placeholder={t('questionPlaceholder')} />
        </Field>

        <fieldset className="space-y-1.5">
          <legend className="eyebrow mb-1">{t('jurisdictions')}</legend>
          <div className="flex flex-wrap gap-2">
            {RESEARCH_JURISDICTIONS.map((j) => (
              <button key={j} type="button" aria-pressed={jurisdictions.includes(j)} disabled={disabled} onClick={() => setJurisdictions((l) => toggle(l, j))}
                className={cn('h-7 rounded-full border px-3 text-xs font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] disabled:opacity-50',
                  jurisdictions.includes(j) ? 'border-accent bg-accent-soft text-accent' : 'border-border-strong bg-surface text-fg-muted hover:bg-surface-2 hover:text-fg')}>
                {j}
              </button>
            ))}
          </div>
        </fieldset>

        <fieldset className="space-y-1.5">
          <legend className="eyebrow mb-1">{t('sources')}</legend>
          {config.isLoading ? <Skeleton className="h-20 w-full" /> : (
            <ul className="grid gap-2 sm:grid-cols-2">
              {(config.data?.sources ?? []).map((s) => {
                const blocked = !s.enabled ? t('notEnabled') : !s.configured ? (s.id === 'courtlistener' ? t('needsToken') : t('notConfigured')) : null;
                const id = `src-${s.id}`;
                return (
                  <li key={s.id} className={cn('flex items-start gap-2.5 rounded-lg border border-border bg-surface px-3 py-2.5', blocked && 'bg-surface-raised')}>
                    <Checkbox id={id} checked={selected.includes(s.id) && !blocked} disabled={!!blocked || disabled} onCheckedChange={() => setSelected(toggle(selected, s.id))} className="mt-0.5" />
                    <label htmlFor={id} className={cn('min-w-0 text-ui', blocked && 'text-fg-muted')}>
                      <span className="font-medium">{s.name}</span> <span className="text-xs text-fg-subtle">{s.jurisdiction}</span>
                      {blocked && <span className="block text-xs text-fg-subtle">{blocked}</span>}
                      {!blocked && s.reachable === false && (
                        <span className="block text-xs text-caution" role="note">{t('unavailable', { issue: s.issue ?? t('noAnswer') })}</span>
                      )}
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
          {config.data && !config.data.courtListenerConfigured && (
            <p className="flex gap-1.5 text-xs text-fg-muted"><Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
              {t('tokenNote')}</p>
          )}
        </fieldset>

        <fieldset className="space-y-1.5">
          <legend className="eyebrow mb-1">{t('vaultProjects', { max: MAX_PROJECTS })}</legend>
          {projects.isLoading ? <Skeleton className="h-10 w-full" /> : !projects.data?.length ? (
            <p className="text-xs text-fg-subtle">{t('noProjects')}</p>
          ) : (
            <ul className="max-h-40 space-y-1.5 overflow-auto rounded-lg border border-border bg-surface px-3 py-2.5">
              {projects.data.map((p) => {
                const id = `proj-${p.id}`;
                const on = projectIds.includes(p.id);
                return (
                  <li key={p.id} className="flex items-center gap-2">
                    <Checkbox id={id} checked={on} disabled={disabled || (!on && projectIds.length >= MAX_PROJECTS)} onCheckedChange={() => setProjectIds((l) => toggle(l, p.id))} />
                    <label htmlFor={id} className="truncate text-ui">{p.name}</label>
                  </li>
                );
              })}
            </ul>
          )}
        </fieldset>

        <div className="flex flex-wrap items-end justify-between gap-3 border-t border-border pt-5">
          <Field label={t('budget')} htmlFor="research-budget" hint={t('budgetHint', { def: config.data?.defaultBudget.maxSearches ?? 12, max: config.data?.maxBudget.maxSearches ?? 40 })} className="w-44">
            <Input id="research-budget" type="number" inputMode="numeric" min={1} max={config.data?.maxBudget.maxSearches ?? 40} value={maxSearches}
              onChange={(e) => setMaxSearches(e.target.value ? Math.max(1, Math.min(config.data?.maxBudget.maxSearches ?? 40, Number(e.target.value))) : '')}
              placeholder={String(config.data?.defaultBudget.maxSearches ?? 12)} disabled={disabled} />
          </Field>
          <Button type="submit" disabled={!canSubmit} loading={create.isPending}>
            {!create.isPending && <Telescope className="h-4 w-4" aria-hidden />}{t('planResearch')}
          </Button>
        </div>
        <p className="text-xs text-fg-subtle">{t('reviewNote')}</p>
      </form>
    </Card>
  );
}
