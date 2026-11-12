'use client';
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, FileText, Sparkles, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import {
  CHRONOLOGY_DRAFT_KINDS, CHRONOLOGY_DRAFT_LABELS,
  type ChronologyDraftDTO, type ChronologyDraftKind, type ChronologyEntityDTO, type ChronologyIssueDTO, type Citation,
} from '@edura/shared';
import { Markdown } from '@/components/assist/Markdown';
import { Badge, Button, Card, EmptyState, Field, Select, Skeleton, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { downloadFrom, errText, when } from './shared';

export function DraftsTab({ chronologyId, entities, issues, canEdit, factCount, onCite }: {
  chronologyId: string; entities: ChronologyEntityDTO[]; issues: ChronologyIssueDTO[]; canEdit: boolean; factCount: number;
  onCite(c: Citation, all: Citation[]): void;
}) {
  const t = useTranslations('chronologies.drafts');
  const qc = useQueryClient();
  const key = ['chronology-drafts', chronologyId] as const;
  const drafts = useQuery({ queryKey: key, queryFn: () => api.get<ChronologyDraftDTO[]>(`/chronologies/${chronologyId}/drafts`) });
  const [selected, setSelected] = useState<string | null>(null);
  const [kind, setKind] = useState<ChronologyDraftKind>('chronology_memo');
  const [entityId, setEntityId] = useState('');
  const [issueId, setIssueId] = useState('');
  const [instructions, setInstructions] = useState('');
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    if (!selected && drafts.data?.length) setSelected(drafts.data[0]!.id);
  }, [drafts.data, selected]);

  const generate = useMutation({
    mutationFn: () => api.post<ChronologyDraftDTO>(`/chronologies/${chronologyId}/drafts`, {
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
          <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); generate.mutate(); }}>
            <Field label={t('draft')} htmlFor="draft-kind">
              <Select id="draft-kind" value={kind} onChange={(e) => setKind(e.target.value as ChronologyDraftKind)}>
                {CHRONOLOGY_DRAFT_KINDS.map((k) => <option key={k} value={k}>{CHRONOLOGY_DRAFT_LABELS[k]}</option>)}
              </Select>
            </Field>
            {kind === 'witness_outline' && (
              <Field label={t('witness')} htmlFor="draft-entity">
                <Select id="draft-entity" value={entityId} onChange={(e) => setEntityId(e.target.value)}>
                  <option value="">{t('allFacts')}</option>
                  {(people.length ? people : entities).map((e) => <option key={e.id} value={e.id}>{e.name} ({e.factCount})</option>)}
                </Select>
              </Field>
            )}
            {kind === 'issue_summary' && (
              <Field label={t('issue')} htmlFor="draft-issue">
                <Select id="draft-issue" value={issueId} onChange={(e) => setIssueId(e.target.value)}>
                  <option value="">{t('allIssues')}</option>
                  {issues.map((i) => <option key={i.id} value={i.id}>{i.name} ({i.factCount})</option>)}
                </Select>
              </Field>
            )}
            <Field label={t('instructions')} htmlFor="draft-instr">
              <Textarea id="draft-instr" value={instructions} onChange={(e) => setInstructions(e.target.value)} rows={2} maxLength={4000} placeholder={t('instructionsPlaceholder')} />
            </Field>
            <Button type="submit" className="w-full justify-center" loading={generate.isPending} disabled={!factCount}>
              {!generate.isPending && <Sparkles className="h-4 w-4" />}{t('generate')}
            </Button>
            {!factCount && <p className="text-xs text-fg-muted">{t('addFactsFirst')}</p>}
          </form>
        )}
        <div>
          <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">{t('drafts')}</div>
          {drafts.isLoading ? <Skeleton className="h-20 w-full" /> : !drafts.data?.length ? <p className="text-sm text-fg-muted">{t('noDrafts')}</p> : (
            <ul className="space-y-1">
              {drafts.data.map((d) => (
                <li key={d.id}>
                  <button type="button" onClick={() => setSelected(d.id)} aria-current={d.id === selected}
                    className={cn('w-full rounded-[var(--radius)] px-2.5 py-2 text-left hover:bg-surface-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]', d.id === selected && 'bg-accent-soft hover:bg-accent-soft')}>
                    <div className="flex items-center gap-1.5">
                      <FileText className="h-3.5 w-3.5 shrink-0 text-fg-subtle" />
                      <span className="truncate text-sm font-medium">{d.title}</span>
                    </div>
                    <div className="mt-0.5 flex items-center gap-2 text-[11px] text-fg-muted">
                      {when(d.createdAt)} · {t('factsCount', { count: d.factCount })}
                      {d.outdated && <Badge tone="caution">{t('outdated')}</Badge>}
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
          <EmptyState icon={<FileText className="h-8 w-8" />} title={t('emptyTitle')} description={t('emptyDescription')} />
        ) : (
          <div className="mx-auto max-w-3xl">
            <div className="mb-4 flex flex-wrap items-center gap-2">
              <Badge>{CHRONOLOGY_DRAFT_LABELS[draft.kind]}</Badge>
              {draft.outdated && <Badge tone="caution" title={t('outdatedTitle')}>{t('outdated')}</Badge>}
              <div className="ml-auto flex gap-1">
                <Button size="sm" variant="secondary" onClick={() => void exportDocx(draft)} loading={exporting}>{!exporting && <Download className="h-3.5 w-3.5" />}.docx</Button>
                {canEdit && <Button size="sm" variant="ghost" aria-label={t('deleteDraft')} onClick={() => { if (confirm(t('confirmDelete'))) remove.mutate(draft.id); }}><Trash2 className="h-3.5 w-3.5" /></Button>}
              </div>
            </div>
            {draft.outdated && (
              <Card className="mb-4 border-caution/40 bg-caution-soft px-3 py-2 text-sm">
                {draft.outdatedReason ? `${draft.outdatedReason} ` : `${t('outdatedTitle')}. `}{t('regenerate')}
              </Card>
            )}
            <Markdown content={draft.markdown} citations={draft.citations} onCite={(c) => onCite(c, draft.citations)} />
          </div>
        )}
      </div>
    </div>
  );
}
