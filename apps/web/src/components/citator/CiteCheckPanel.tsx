'use client';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { z } from 'zod';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FileText, Scale } from 'lucide-react';
import type { CitatorConfigDTO, CiteCheckDTO, CiteCheckSummaryDTO, FileDTO, ProjectDTO } from '@edura/shared';
import { Card, EmptyState, ErrorState, Notice, Select, Skeleton, StatusDot, Tabs, TabsContent, TabsList, TabsTrigger, Textarea } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
import { api } from '@/lib/api';
import { FLAG_META } from './shared';

const citeSchema = z.object({
  mode: z.enum(['text', 'file']),
  text: z.string().max(200_000),
  projectId: z.string(),
  fileId: z.string(),
}).superRefine((v, ctx) => {
  if (v.mode === 'text' && !v.text.trim()) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['text'], message: 'validation.required' });
  if (v.mode === 'file' && !v.projectId) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['projectId'], message: 'validation.choose' });
  if (v.mode === 'file' && !v.fileId) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['fileId'], message: 'validation.choose' });
});

const when = (iso: string) => { try { return new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }); } catch { return ''; } };

/** Start a cite check on pasted text or a Vault file, and list recent checks. */
export function CiteCheckPanel() {
  const t = useTranslations('citator.panel');
  const tf = useTranslations('citator.shared');
  const tb = useTranslations('citator.button');
  const router = useRouter();
  const qc = useQueryClient();
  // Mirrors CreateCiteCheckSchema: pasted text, or a ready Vault file.
  const form = useZodForm(citeSchema, { defaultValues: { mode: 'text', text: '', projectId: '', fileId: '' } });
  const [mode, text, projectId] = form.watch(['mode', 'text', 'projectId']);
  const start = useMutation({
    mutationFn: (v: z.output<typeof citeSchema>) => api.post<CiteCheckDTO>('/citator/checks', v.mode === 'text'
      ? { sourceKind: 'text', text: v.text }
      : { sourceKind: 'file', sourceId: v.fileId }),
    onSuccess: (c) => { void qc.invalidateQueries({ queryKey: ['cite-checks'] }); router.push(`/research/cite-checks/${c.id}`); },
    onError: (e) => form.setError('root', { message: e instanceof Error && e.message ? e.message : tb('startFailed') }),
  });
  const config = useQuery({ queryKey: ['citator-config'], queryFn: () => api.get<CitatorConfigDTO>('/citator/config'), staleTime: 60_000 });
  const projects = useQuery({ queryKey: ['projects'], queryFn: () => api.get<ProjectDTO[]>('/projects') });
  const files = useQuery({ queryKey: ['project-files', projectId], queryFn: () => api.get<FileDTO[]>(`/projects/${projectId}/files?limit=1000`), enabled: !!projectId });
  const checks = useQuery({
    queryKey: ['cite-checks'], queryFn: () => api.get<CiteCheckSummaryDTO[]>('/citator/checks'),
    refetchInterval: (q) => (q.state.data?.some((c) => c.status === 'queued' || c.status === 'running') ? 4000 : false),
  });
  const ready = (files.data ?? []).filter((f) => f.status === 'ready');

  return (
    <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
      <Card className="space-y-5 p-5 sm:p-6">
        <div>
          <h2 className="font-display text-xl leading-tight">{t('title')}</h2>
          <p className="mt-1 text-ui text-fg-muted">{t('intro')}</p>
        </div>
        {config.data && !config.data.courtListenerConfigured && (
          <Notice tone="warning">{config.data.tokenNote}</Notice>
        )}
        <Form form={form} onSubmit={(v) => start.mutate(v)}>
        <Tabs value={mode} onValueChange={(v) => { form.setValue('mode', v as 'text' | 'file'); form.clearErrors(); }}>
          <TabsList>
            <TabsTrigger value="text">{t('pasteText')}</TabsTrigger>
            <TabsTrigger value="file">{t('vaultFile')}</TabsTrigger>
          </TabsList>
          <TabsContent value="text" className="pt-3">
            {mode === 'text' && (
              <FormField form={form} name="text" label={t('textToCheck')} hint={t('charCount', { count: text.length.toLocaleString() })} required>
                {(f) => <Textarea {...f} rows={10} maxLength={200_000} placeholder={t('textPlaceholder')} />}
              </FormField>
            )}
          </TabsContent>
          <TabsContent value="file" className="space-y-3 pt-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <FormField form={form} name="projectId" label={t('project')} required>
                {(f) => (
                  <Select {...f} onChange={(e) => { void f.onChange(e); form.setValue('fileId', ''); }}>
                    <option value="">{t('chooseProject')}</option>
                    {(projects.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </Select>
                )}
              </FormField>
              <FormField form={form} name="fileId" label={t('file')} required>
                {(f) => (
                  <Select {...f} disabled={!projectId || files.isLoading}>
                    <option value="">{projectId && !files.isLoading && !ready.length ? t('noReadyFiles') : t('chooseFile')}</option>
                    {ready.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                  </Select>
                )}
              </FormField>
            </div>
          </TabsContent>
        </Tabs>
        <FormRootError form={form} className="mt-3" />
        <div className="mt-3 flex justify-end">
          <SubmitButton form={form} loading={start.isPending}>
            {!start.isPending && <Scale className="h-3.5 w-3.5" aria-hidden />}{t('run')}
          </SubmitButton>
        </div>
        </Form>
      </Card>

      <section aria-labelledby="recent-checks" className="min-w-0">
        <h2 id="recent-checks" className="eyebrow mb-3">{t('recent')}</h2>
        {checks.isLoading ? (
          <div className="space-y-2">{Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-16 w-full" />)}</div>
        ) : checks.isError ? (
          <ErrorState compact description={checks.error instanceof Error ? checks.error.message : undefined} onRetry={() => void checks.refetch()} />
        ) : !checks.data?.length ? (
          <EmptyState compact icon={<Scale />} title={t('none')} description={t('noneDesc')} />
        ) : (
          <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface shadow-card">
            {checks.data.map((c) => (
              <li key={c.id}>
                <Link href={`/research/cite-checks/${c.id}`} className="block px-4 py-3 transition-colors hover:bg-surface-2 focus:outline-none focus-visible:bg-surface-2">
                  <div className="flex items-center gap-2">
                    {c.sourceKind === 'file' && <FileText className="h-3.5 w-3.5 shrink-0 text-fg-subtle" aria-hidden />}
                    <span className="min-w-0 flex-1 truncate text-ui font-medium">{c.title || t('untitled')}</span>
                    {c.status !== 'done' && <StatusDot tone={c.status === 'failed' ? 'negative' : 'accent'} pulse={c.status !== 'failed'} label={t('status.' + c.status)} className="text-xs" />}
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-center gap-3 text-xs text-fg-muted">
                    {(['red', 'amber', 'green', 'grey'] as const).filter((f) => c.counts[f]).map((f) => (
                      <span key={f} className="inline-flex items-center gap-1.5 tabular-nums"><span className={`h-1.5 w-1.5 rounded-full ${FLAG_META[f].dot}`} aria-hidden />{c.counts[f]}<span className="sr-only"> {tf('flag.' + f)}</span></span>
                    ))}
                    <span className="ml-auto tabular-nums text-fg-subtle">{when(c.createdAt)}</span>
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
