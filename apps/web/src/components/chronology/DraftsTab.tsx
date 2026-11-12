'use client';
import { useEffect, useState } from 'react';
import { z } from 'zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, FileText, Sparkles, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import {
  CHRONOLOGY_DRAFT_KINDS,
  type ChronologyDraftDTO, type ChronologyEntityDTO, type ChronologyIssueDTO, type Citation,
} from '@edura/shared';
import { Markdown } from '@/components/assist/Markdown';
import { Badge, Button, EmptyState, Notice, Select, Skeleton, Textarea } from '@/components/ui';
import { Form, FormField, SubmitButton, useZodForm } from '@/components/ui/form';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { downloadFrom, errText, when } from './shared';
import { confirmAsync } from '@/components/common/confirm';

// Mirrors CreateChronologyDraftSchema.
const draftSchema = z.object({
  kind: z.enum(CHRONOLOGY_DRAFT_KINDS),
  entityId: z.string(),
  issueId: z.string(),
  instructions: z.string().max(4000),
});

export function DraftsTab({ chronologyId, entities, issues, canEdit, factCount, onCite }: {
  chronologyId: string; entities: ChronologyEntityDTO[]; issues: ChronologyIssueDTO[]; canEdit: boolean; factCount: number;
  onCite(c: Citation, all: Citation[]): void;
}) {
  const t = useTranslations('chronologies.drafts');
  const qc = useQueryClient();
  const key = ['chronology-drafts', chronologyId] as const;
  const drafts = useQuery({ queryKey: key, queryFn: () => api.get<ChronologyDraftDTO[]>(`/chronologies/${chronologyId}/drafts`) });
  const [selected, setSelected] = useState<string | null>(null);
  const form = useZodForm(draftSchema, { defaultValues: { kind: 'chronology_memo', entityId: '', issueId: '', instructions: '' } });
  const kind = form.watch('kind');
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    if (!selected && drafts.data?.length) setSelected(drafts.data[0]!.id);
  }, [drafts.data, selected]);

  const generate = useMutation({
    mutationFn: ({ kind, entityId, issueId, instructions }: z.output<typeof draftSchema>) => api.post<ChronologyDraftDTO>(`/chronologies/${chronologyId}/drafts`, {
      kind, ...(kind === 'witness_outline' && entityId ? { entityId } : {}), ...(kind === 'issue_summary' && issueId ? { issueId } : {}),
      ...(instructions.trim() ? { instructions: instructions.trim() } : {}),
    }),
    onSuccess: (d) => { void qc.invalidateQueries({ queryKey: key }); void qc.invalidateQueries({ queryKey: ['chronology', chronologyId] }); setSelected(d.id); toast.success(t('ready')); },
    onError: (e) => toast.error(errText(e, t('generateError'))),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.del(`/chronologies/${chronologyId}/drafts/${id}`),
    onSuccess: () => { setSelected(null); void qc.invalidateQueries({ queryKey: key }); },
    onError: (e) => toast.error(errText(e, t('deleteError'))),
  });
  const draft = drafts.data?.find((d) => d.id === selected) ?? null;
  const people = entities.filter((e) => e.kind === 'person');

  const exportDocx = async (d: ChronologyDraftDTO) => {
    setExporting(true);
    try { await downloadFrom(`/chronologies/${chronologyId}/drafts/${d.id}/export`, 'draft.docx'); } catch (e) { toast.error(errText(e, t('exportFailed'))); } finally { setExporting(false); }
  };

  return (
    <div className="flex h-full min-h-0 flex-col lg:flex-row">
      <div className="shrink-0 space-y-4 border-b border-border p-4 lg:w-[320px] lg:overflow-auto lg:border-b-0 lg:border-r">
        {canEdit && (
          <Form form={form} className="space-y-3" onSubmit={(v) => generate.mutate(v)}>
            <FormField form={form} name="kind" label={t('draft')}>
              {(f) => <Select {...f}>{CHRONOLOGY_DRAFT_KINDS.map((k) => <option key={k} value={k}>{t(`kinds.${k}`)}</option>)}</Select>}
            </FormField>
            {kind === 'witness_outline' && (
              <FormField form={form} name="entityId" label={t('witness')}>
                {(f) => (
                  <Select {...f}>
                    <option value="">{t('allFacts')}</option>
                    {(people.length ? people : entities).map((e) => <option key={e.id} value={e.id}>{e.name} ({e.factCount})</option>)}
                  </Select>
                )}
              </FormField>
            )}
            {kind === 'issue_summary' && (
              <FormField form={form} name="issueId" label={t('issue')}>
                {(f) => (
                  <Select {...f}>
                    <option value="">{t('allIssues')}</option>
                    {issues.map((i) => <option key={i.id} value={i.id}>{i.name} ({i.factCount})</option>)}
                  </Select>
                )}
              </FormField>
            )}
            <FormField form={form} name="instructions" label={t('instructions')}>
              {(f) => <Textarea rows={2} maxLength={4000} placeholder={t('instructionsPlaceholder')} {...f} />}
            </FormField>
            <SubmitButton form={form} className="w-full justify-center" loading={generate.isPending} disabled={!factCount}>
              {!generate.isPending && <Sparkles className="h-4 w-4" />}{t('generate')}
            </SubmitButton>
            {!factCount && <p className="text-xs text-fg-muted">{t('addFactsFirst')}</p>}
          </Form>
        )}
        <div>
          <div className="eyebrow mb-1.5 ">{t('drafts')}</div>
          {drafts.isLoading ? <Skeleton className="h-20 w-full" /> : !drafts.data?.length ? <p className="text-sm text-fg-muted">{t('noDrafts')}</p> : (
            <ul className="space-y-1">
              {drafts.data.map((d) => (
                <li key={d.id}>
                  <button type="button" onClick={() => setSelected(d.id)} aria-current={d.id === selected}
                    className={cn('w-full rounded-lg px-2.5 py-2 text-left hover:bg-surface-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]', d.id === selected && 'bg-surface-3 hover:bg-surface-3')}>
                    <div className="flex items-center gap-1.5">
                      <FileText className="h-3.5 w-3.5 shrink-0 text-fg-subtle" />
                      <span className="truncate text-sm font-medium">{d.title}</span>
                    </div>
                    <div className="mt-0.5 flex items-center gap-2 text-2xs text-fg-muted">
                      {when(d.createdAt)} · {t('factsCount', { count: d.factCount })}
                      {d.outdated && <Badge variant="dot" tone="caution">{t('outdated')}</Badge>}
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
      <div className="min-h-0 min-w-0 flex-1 overflow-auto px-4 py-5 sm:px-8">
        {!draft ? (
          <EmptyState icon={<FileText />} title={t('emptyTitle')} description={t('emptyDescription')} />
        ) : (
          <div className="mx-auto max-w-3xl">
            <div className="mb-4 flex flex-wrap items-center gap-2">
              <Badge variant="outline">{t(`kinds.${draft.kind}`)}</Badge>
              {draft.outdated && <Badge variant="dot" tone="caution" title={t('outdatedTitle')}>{t('outdated')}</Badge>}
              <div className="ml-auto flex gap-1">
                <Button size="sm" variant="secondary" onClick={() => void exportDocx(draft)} loading={exporting}>{!exporting && <Download className="h-3.5 w-3.5" />}.docx</Button>
                {canEdit && <Button size="sm" variant="ghost" aria-label={t('deleteDraft')} onClick={() => { void confirmAsync(t('confirmDelete')).then((ok) => { if (ok) remove.mutate(draft.id); }); }}><Trash2 className="h-3.5 w-3.5" /></Button>}
              </div>
            </div>
            {draft.outdated && (
              <Notice tone="warning" className="mb-4">
                {draft.outdatedReason ? `${draft.outdatedReason} ` : `${t('outdatedTitle')}. `}{t('regenerate')}
              </Notice>
            )}
            <Markdown content={draft.markdown} citations={draft.citations} onCite={(c) => onCite(c, draft.citations)} />
          </div>
        )}
      </div>
    </div>
  );
}
