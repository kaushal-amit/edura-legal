'use client';
import { useEffect, useState } from 'react';
import dynamic from 'next/dynamic';
import { useMutation } from '@tanstack/react-query';
import { AlertTriangle, Check, Pencil, RotateCcw, RotateCw, X } from 'lucide-react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import type { BenchmarkDTO, Citation, ContractFindingDTO } from '@edura/shared';
import { Badge, Button, Notice, Skeleton, Spinner, Textarea } from '@/components/ui';
import { Markdown } from '@/components/assist/Markdown';
import { CitationList } from '@/components/grid/CellPanel';
import { CommentThread } from '@/components/comments/CommentThread';
import { FeedbackButtons } from '@/components/feedback/FeedbackButtons'; // Phase 13 — V
import { api } from '@/lib/api';
// The precedent chart pulls in recharts; load it only when a finding has a benchmark.
const BenchmarkPanel = dynamic(() => import('./BenchmarkPanel').then((m) => m.BenchmarkPanel), { loading: () => <Skeleton className="h-40 w-full" /> });
import { RedlineDiff } from './RedlineDiff';
import { errText, LabelChip, SeverityTag } from './shared';
import { StanceBadge } from '@/components/party/Party'; // Phase 14 — P1

function Section({ title, children, aside }: { title: string; children: React.ReactNode; aside?: React.ReactNode }) {
  return (
    <section>
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 className="eyebrow">{title}</h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

/** The selected finding: clause, explanation with citations, redline diff, decisions and comments. */
export function FindingPanel({ contractId, finding, canEdit, onChange, onCite, onRerun, benchmark }: {
  contractId: string; finding: ContractFindingDTO; canEdit: boolean;
  onChange: (f: ContractFindingDTO) => void; onCite: (c: Citation, all: Citation[]) => void; onRerun: (id: string) => void;
  /** Precedent for this finding (executed deals), when the contract has been reviewed. */
  benchmark?: BenchmarkDTO | null;
}) {
  const t = useTranslations('contracts.finding');
  const tc = useTranslations('common');
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(finding.suggestedRedline ?? '');
  useEffect(() => { setEditing(false); setDraft(finding.suggestedRedline ?? ''); }, [finding.id, finding.suggestedRedline]);

  const decide = useMutation({
    mutationFn: (body: { status: 'accepted' | 'rejected' | 'done'; suggestedRedline?: string }) =>
      api.patch<ContractFindingDTO>(`/contracts/${contractId}/findings/${finding.id}`, body),
    onSuccess: (f, body) => {
      onChange(f); setEditing(false);
      toast.success(body.suggestedRedline !== undefined ? t('redlineEditedAccepted') : body.status === 'accepted' ? t('redlineAccepted') : body.status === 'rejected' ? t('redlineRejected') : t('decisionUndone'));
    },
    onError: (e) => toast.error(errText(e, t('updateError'))),
  });

  const busy = finding.status === 'pending' || finding.status === 'running';
  const decided = finding.status === 'accepted' || finding.status === 'rejected';
  const hasRedline = !!finding.suggestedRedline?.trim();

  return (
    <div className="space-y-7">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="font-display text-2xl text-fg">{finding.ruleTitle}</h2>
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <LabelChip label={busy ? null : finding.label} />
            <SeverityTag severity={finding.severity} />
            <StanceBadge stance={finding.stance} actingFor={finding.actingFor} />{/* Phase 14 — P1 */}
            {finding.status === 'accepted' && <Badge tone="positive"><Check />{t('redlineAccepted')}</Badge>}
            {finding.status === 'rejected' && <Badge><X />{t('redlineRejected')}</Badge>}
            {finding.originalRedline && <Badge variant="outline">{t('edited')}</Badge>}
            {!busy && finding.status !== 'error' && <FeedbackButtons resourceType="contract_finding" resourceId={finding.id} scopeId={contractId} /> /* Phase 13 — V */}
          </div>
        </div>
        {canEdit && !busy && (
          <Button variant="ghost" size="sm" className="shrink-0" onClick={() => onRerun(finding.id)}><RotateCw className="h-3.5 w-3.5" />{t('rerun')}</Button>
        )}
      </div>

      {busy ? (
        <div className="flex items-center gap-2 rounded-lg border border-border bg-surface-raised px-4 py-3 text-ui text-fg-muted">
          <Spinner />{finding.status === 'running' ? t('reviewing') : t('queued')}
        </div>
      ) : finding.status === 'error' ? (
        <Notice tone="critical">{finding.error || t('couldNotReview')}</Notice>
      ) : (
        <>
          <Section title={t('clauseInContract')} aside={finding.clauseText && !finding.clauseExact
            ? <span className="flex items-center gap-1 text-xs text-caution"><AlertTriangle className="h-3.5 w-3.5" />{t('notMatched')}</span> : null}>
            {finding.clauseText
              ? <blockquote className="whitespace-pre-wrap rounded-r-md border-l-2 border-accent bg-surface py-3 pl-5 pr-4 font-serif text-[15px] leading-7 text-fg shadow-card">{finding.clauseText}</blockquote>
              : <p className="rounded-md border border-dashed border-border-strong px-4 py-3 text-ui text-fg-muted">{t('noTopic')}</p>}
          </Section>

          {finding.explanation && (
            <Section title={t('assessment')}>
              <Markdown content={finding.explanation} citations={finding.citations} onCite={(c) => onCite(c, finding.citations)} className="!text-sm !leading-relaxed [&_p:first-child]:!mt-0" />
            </Section>
          )}

          {benchmark && (
            <Section title={t('precedent')}>
              <BenchmarkPanel benchmark={benchmark} />
            </Section>
          )}

          {(hasRedline || editing) && (
            <Section title={finding.clauseText ? t('suggestedRedline') : t('suggestedNewClause')}>
              {editing ? (
                <div className="space-y-2">
                  <Textarea autoFocus value={draft} onChange={(e) => setDraft(e.target.value)} className="min-h-36 font-serif text-sm leading-relaxed" aria-label={t('editRedlineAria')} />
                  <div className="flex justify-end gap-2">
                    <Button variant="ghost" size="sm" onClick={() => { setEditing(false); setDraft(finding.suggestedRedline ?? ''); }}>{tc('cancel')}</Button>
                    <Button size="sm" disabled={!draft.trim()} loading={decide.isPending} onClick={() => decide.mutate({ status: 'accepted', suggestedRedline: draft })}>{t('saveAndAccept')}</Button>
                  </div>
                </div>
              ) : (
                <RedlineDiff original={finding.clauseText} revised={finding.suggestedRedline!} />
              )}
              {canEdit && !editing && (
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  {decided ? (
                    <Button variant="secondary" size="sm" loading={decide.isPending} onClick={() => decide.mutate({ status: 'done' })}><RotateCcw className="h-3.5 w-3.5" />{t('undoDecision')}</Button>
                  ) : (
                    <>
                      <Button variant="secondary" size="sm" loading={decide.isPending && decide.variables?.status === 'accepted'} onClick={() => decide.mutate({ status: 'accepted' })}><Check className="h-3.5 w-3.5" />{t('accept')}</Button>
                      <Button variant="ghost" size="sm" onClick={() => setEditing(true)}><Pencil className="h-3.5 w-3.5" />{t('edit')}</Button>
                      <Button variant="ghost" size="sm" loading={decide.isPending && decide.variables?.status === 'rejected'} onClick={() => decide.mutate({ status: 'rejected' })}><X className="h-3.5 w-3.5" />{t('reject')}</Button>
                    </>
                  )}
                  {finding.status === 'accepted' && <Button variant="ghost" size="sm" onClick={() => setEditing(true)}><Pencil className="h-3.5 w-3.5" />{t('edit')}</Button>}
                </div>
              )}
              {finding.originalRedline && (
                <details className="mt-3 text-xs text-fg-muted">
                  <summary className="cursor-pointer hover:text-fg">{t('originalSuggestion')}</summary>
                  <p className="mt-2 whitespace-pre-wrap border-l-2 border-border-strong pl-3 font-serif text-ui leading-relaxed">{finding.originalRedline}</p>
                </details>
              )}
            </Section>
          )}
          {!hasRedline && canEdit && finding.label && finding.label !== 'aligned' && !editing && (
            <Button variant="secondary" size="sm" onClick={() => setEditing(true)}><Pencil className="h-3.5 w-3.5" />{t('writeRedline')}</Button>
          )}

          <Section title={t('sources', { count: finding.citations.length })}>
            <CitationList citations={finding.citations} onCite={(c) => onCite(c, finding.citations)} />
          </Section>
        </>
      )}

      <Section title={t('comments')}>
        <CommentThread resourceType="finding" resourceId={finding.id} />
      </Section>
    </div>
  );
}
