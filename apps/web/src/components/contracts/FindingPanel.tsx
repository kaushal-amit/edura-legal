'use client';
import { useEffect, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { AlertTriangle, Check, Pencil, RotateCcw, RotateCw, X } from 'lucide-react';
import { toast } from 'sonner';
import type { BenchmarkDTO, Citation, ContractFindingDTO } from '@edura/shared';
import { Badge, Button, Spinner, Textarea } from '@/components/ui';
import { Markdown } from '@/components/assist/Markdown';
import { CitationList } from '@/components/grid/CellPanel';
import { CommentThread } from '@/components/comments/CommentThread';
import { api } from '@/lib/api';
import { BenchmarkPanel } from './BenchmarkPanel';
import { RedlineDiff } from './RedlineDiff';
import { errText, LabelChip, SeverityTag } from './shared';

function Section({ title, children, aside }: { title: string; children: React.ReactNode; aside?: React.ReactNode }) {
  return (
    <section>
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <h3 className="text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">{title}</h3>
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
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(finding.suggestedRedline ?? '');
  useEffect(() => { setEditing(false); setDraft(finding.suggestedRedline ?? ''); }, [finding.id, finding.suggestedRedline]);

  const decide = useMutation({
    mutationFn: (body: { status: 'accepted' | 'rejected' | 'done'; suggestedRedline?: string }) =>
      api.patch<ContractFindingDTO>(`/contracts/${contractId}/findings/${finding.id}`, body),
    onSuccess: (f, body) => {
      onChange(f); setEditing(false);
      toast.success(body.suggestedRedline !== undefined ? 'Redline edited and accepted' : body.status === 'accepted' ? 'Redline accepted' : body.status === 'rejected' ? 'Redline rejected' : 'Decision undone');
    },
    onError: (e) => toast.error(errText(e, 'Could not update the finding')),
  });

  const busy = finding.status === 'pending' || finding.status === 'running';
  const decided = finding.status === 'accepted' || finding.status === 'rejected';
  const hasRedline = !!finding.suggestedRedline?.trim();

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="font-display text-xl leading-tight">{finding.ruleTitle}</h2>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            <LabelChip label={busy ? null : finding.label} />
            <SeverityTag severity={finding.severity} />
            {finding.status === 'accepted' && <Badge tone="positive"><Check className="h-3 w-3" />Redline accepted</Badge>}
            {finding.status === 'rejected' && <Badge><X className="h-3 w-3" />Redline rejected</Badge>}
            {finding.originalRedline && <Badge tone="accent">Edited</Badge>}
          </div>
        </div>
        {canEdit && !busy && (
          <Button variant="ghost" size="sm" onClick={() => onRerun(finding.id)}><RotateCw className="h-3.5 w-3.5" />Re-run</Button>
        )}
      </div>

      {busy ? (
        <div className="flex items-center gap-2 rounded-[var(--radius)] border border-border bg-surface-2 px-3 py-3 text-sm text-fg-muted">
          <Spinner />{finding.status === 'running' ? 'Reviewing this clause against the playbook…' : 'Queued for review…'}
        </div>
      ) : finding.status === 'error' ? (
        <div role="alert" className="rounded-[var(--radius)] border border-negative/30 bg-negative-soft px-3 py-2 text-sm text-negative">{finding.error || 'This rule could not be reviewed.'}</div>
      ) : (
        <>
          <Section title="Clause in the contract" aside={finding.clauseText && !finding.clauseExact
            ? <span className="flex items-center gap-1 text-[11px] text-caution"><AlertTriangle className="h-3 w-3" />Not matched verbatim; the redline cannot be placed</span> : null}>
            {finding.clauseText
              ? <blockquote className="whitespace-pre-wrap rounded-[var(--radius)] border-l-2 border-accent bg-surface-2 px-3 py-2.5 font-serif text-[13.5px] leading-relaxed">{finding.clauseText}</blockquote>
              : <p className="text-sm text-fg-muted">The contract does not appear to address this topic.</p>}
          </Section>

          {finding.explanation && (
            <Section title="Assessment">
              <Markdown content={finding.explanation} citations={finding.citations} onCite={(c) => onCite(c, finding.citations)} className="text-[13px]" />
            </Section>
          )}

          {benchmark && (
            <Section title="Precedent in executed deals">
              <BenchmarkPanel benchmark={benchmark} />
            </Section>
          )}

          {(hasRedline || editing) && (
            <Section title={finding.clauseText ? 'Suggested redline' : 'Suggested new clause'}>
              {editing ? (
                <div className="space-y-2">
                  <Textarea autoFocus value={draft} onChange={(e) => setDraft(e.target.value)} className="min-h-36 font-serif text-[13px]" aria-label="Edit the redline" />
                  <div className="flex justify-end gap-2">
                    <Button variant="ghost" size="sm" onClick={() => { setEditing(false); setDraft(finding.suggestedRedline ?? ''); }}>Cancel</Button>
                    <Button size="sm" disabled={!draft.trim()} loading={decide.isPending} onClick={() => decide.mutate({ status: 'accepted', suggestedRedline: draft })}>Save and accept</Button>
                  </div>
                </div>
              ) : (
                <RedlineDiff original={finding.clauseText} revised={finding.suggestedRedline!} />
              )}
              {canEdit && !editing && (
                <div className="mt-2 flex flex-wrap gap-2">
                  {decided ? (
                    <Button variant="secondary" size="sm" loading={decide.isPending} onClick={() => decide.mutate({ status: 'done' })}><RotateCcw className="h-3.5 w-3.5" />Undo decision</Button>
                  ) : (
                    <>
                      <Button size="sm" loading={decide.isPending && decide.variables?.status === 'accepted'} onClick={() => decide.mutate({ status: 'accepted' })}><Check className="h-3.5 w-3.5" />Accept</Button>
                      <Button variant="secondary" size="sm" onClick={() => setEditing(true)}><Pencil className="h-3.5 w-3.5" />Edit</Button>
                      <Button variant="secondary" size="sm" loading={decide.isPending && decide.variables?.status === 'rejected'} onClick={() => decide.mutate({ status: 'rejected' })}><X className="h-3.5 w-3.5" />Reject</Button>
                    </>
                  )}
                  {finding.status === 'accepted' && <Button variant="ghost" size="sm" onClick={() => setEditing(true)}><Pencil className="h-3.5 w-3.5" />Edit</Button>}
                </div>
              )}
              {finding.originalRedline && (
                <details className="mt-2 text-xs text-fg-muted">
                  <summary className="cursor-pointer">Original suggestion</summary>
                  <p className="mt-1 whitespace-pre-wrap">{finding.originalRedline}</p>
                </details>
              )}
            </Section>
          )}
          {!hasRedline && canEdit && finding.label && finding.label !== 'aligned' && !editing && (
            <Button variant="secondary" size="sm" onClick={() => setEditing(true)}><Pencil className="h-3.5 w-3.5" />Write a redline</Button>
          )}

          <Section title={`Sources (${finding.citations.length})`}>
            <CitationList citations={finding.citations} onCite={(c) => onCite(c, finding.citations)} />
          </Section>
        </>
      )}

      <Section title="Comments">
        <CommentThread resourceType="finding" resourceId={finding.id} />
      </Section>
    </div>
  );
}
