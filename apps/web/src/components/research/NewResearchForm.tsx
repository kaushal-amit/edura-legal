'use client';
import { useTranslations } from 'next-intl';
import { useEffect, useMemo } from 'react';
import { z } from 'zod';
import { useRouter } from 'next/navigation';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Info, Telescope } from 'lucide-react';
import { toast } from 'sonner';
import {
  RESEARCH_JURISDICTIONS,
  type KnowledgeSourceId, type ProjectDTO, type ResearchConfigDTO, type ResearchRunDTO,
} from '@edura/shared';
import { Card, Checkbox, ErrorState, Input, Skeleton, Textarea } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { errText } from './shared';

const MAX_PROJECTS = 20;

/** Ask a research question: jurisdictions, public sources, optional Vault projects and a search budget. */
export function NewResearchForm({ disabled }: { disabled?: boolean }) {
  const t = useTranslations('research.form');
  const router = useRouter();
  const config = useQuery({ queryKey: ['research-config'], queryFn: () => api.get<ResearchConfigDTO>('/research/config'), staleTime: 60_000 });
  const projects = useQuery({ queryKey: ['projects'], queryFn: () => api.get<ProjectDTO[]>('/projects') });
  const maxBudget = config.data?.maxBudget.maxSearches ?? 40;

  // Mirrors CreateResearchRunSchema, plus: at least one usable source or Vault project.
  const schema = useMemo(() => {
    const usableIds = new Set((config.data?.sources ?? []).filter((s) => s.enabled && s.configured).map((s) => s.id as string));
    return z.object({
      question: z.string().trim().min(3).max(4000),
      jurisdictions: z.array(z.string()).max(10),
      sources: z.array(z.string()),
      projectIds: z.array(z.string()).max(MAX_PROJECTS),
      maxSearches: z.union([z.literal(''), z.coerce.number().int().min(1).max(maxBudget)]),
    }).superRefine((v, ctx) => {
      if (config.data && v.sources.filter((id) => usableIds.has(id)).length + v.projectIds.length === 0) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['sources'], message: t('pickSource') });
      }
    });
  }, [config.data, maxBudget, t]);
  const form = useZodForm(schema, { defaultValues: { question: '', jurisdictions: [], sources: [], projectIds: [], maxSearches: '' } });

  // Until the user changes it, the selection is every usable source except the open web.
  useEffect(() => {
    if (!config.data || form.getFieldState('sources').isDirty) return;
    form.setValue('sources', config.data.sources.filter((s) => s.enabled && s.configured && s.reachable !== false && s.id !== 'web').map((s) => s.id));
  }, [config.data]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggle = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  const create = useMutation({
    mutationFn: (v: z.output<typeof schema>) => api.post<ResearchRunDTO>('/research', {
      question: v.question, jurisdictions: v.jurisdictions, sources: v.sources as KnowledgeSourceId[], projectIds: v.projectIds,
      ...(v.maxSearches !== '' ? { budget: { maxSearches: v.maxSearches } } : {}),
    }),
    onSuccess: (r) => { toast.success(t('planning')); router.push(`/research/${r.id}`); },
    onError: (e) => form.setError('root', { message: errText(e, t('startFailed')) }),
  });

  return (
    <Card className="p-5 sm:p-6">
      <Form form={form} onSubmit={(v) => { if (!disabled) create.mutate(v); }} className="space-y-6">
        <FormField form={form} name="question" label={t('question')} required>
          {(f) => <Textarea {...f} rows={4} maxLength={4000} disabled={disabled} placeholder={t('questionPlaceholder')} />}
        </FormField>

        <FormField form={form} name="jurisdictions" label={t('jurisdictions')} render={({ value: jurisdictions, setValue }) => (
          <div className="flex flex-wrap gap-2" role="group" aria-label={t('jurisdictions')}>
            {RESEARCH_JURISDICTIONS.map((j) => (
              <button key={j} type="button" aria-pressed={jurisdictions.includes(j)} disabled={disabled} onClick={() => setValue(toggle(jurisdictions, j))}
                className={cn('h-8 rounded-full border px-3 text-xs font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] disabled:opacity-50 sm:h-7',
                  jurisdictions.includes(j) ? 'border-accent bg-accent-soft text-accent' : 'border-border-strong bg-surface text-fg-muted hover:bg-surface-2 hover:text-fg')}>
                {j}
              </button>
            ))}
          </div>
        )} />

        <FormField form={form} name="sources" label={t('sources')} render={({ value: selected, setValue: setSelected }) => (
          <div className="space-y-1.5">
          {config.isLoading ? <Skeleton className="h-20 w-full" /> : config.isError ? (
            <ErrorState compact description={errText(config.error, t('startFailed'))} onRetry={() => void config.refetch()} />
          ) : (
            <ul className="grid gap-2 sm:grid-cols-2">
              {(config.data?.sources ?? []).map((s) => {
                const blocked = !s.enabled ? t('notEnabled') : !s.configured ? (s.id === 'courtlistener' ? t('needsToken') : t('notConfigured')) : null;
                const id = `src-${s.id}`;
                return (
                  <li key={s.id} className={cn('flex items-start gap-2.5 rounded-lg border border-border bg-surface px-3 py-2.5', blocked && 'bg-surface-raised')}>
                    <Checkbox id={id} checked={selected.includes(s.id) && !blocked} disabled={!!blocked || disabled} onCheckedChange={() => setSelected(toggle(selected, s.id as string))} className="mt-0.5" />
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
          </div>
        )} />

        <FormField form={form} name="projectIds" label={t('vaultProjects', { max: MAX_PROJECTS })} render={({ value: projectIds, setValue: setProjectIds }) => (
          <div>
          {projects.isLoading ? <Skeleton className="h-10 w-full" /> : !projects.data?.length ? (
            <p className="text-xs text-fg-subtle">{t('noProjects')}</p>
          ) : (
            <ul className="max-h-40 space-y-1.5 overflow-auto rounded-lg border border-border bg-surface px-3 py-2.5">
              {projects.data.map((p) => {
                const id = `proj-${p.id}`;
                const on = projectIds.includes(p.id);
                return (
                  <li key={p.id} className="flex items-center gap-2">
                    <Checkbox id={id} checked={on} disabled={disabled || (!on && projectIds.length >= MAX_PROJECTS)} onCheckedChange={() => setProjectIds(toggle(projectIds, p.id))} />
                    <label htmlFor={id} className="truncate text-ui">{p.name}</label>
                  </li>
                );
              })}
            </ul>
          )}
          </div>
        )} />

        <div className="flex flex-wrap items-end justify-between gap-3 border-t border-border pt-5">
          <FormField form={form} name="maxSearches" label={t('budget')} hint={t('budgetHint', { def: config.data?.defaultBudget.maxSearches ?? 12, max: maxBudget })} className="w-44">
            {(f) => <Input {...f} type="number" inputMode="numeric" min={1} max={maxBudget} placeholder={String(config.data?.defaultBudget.maxSearches ?? 12)} disabled={disabled} />}
          </FormField>
          <SubmitButton form={form} disabled={disabled} loading={create.isPending}>
            {!create.isPending && <Telescope className="h-4 w-4" aria-hidden />}{t('planResearch')}
          </SubmitButton>
        </div>
        <FormRootError form={form} />
        <p className="text-xs text-fg-subtle">{t('reviewNote')}</p>
      </Form>
    </Card>
  );
}
