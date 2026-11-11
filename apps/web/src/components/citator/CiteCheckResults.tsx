'use client';
import { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, ExternalLink, Info } from 'lucide-react';
import {
  CASE_TREATMENT_LABELS, CASE_TREATMENTS, CITE_FLAGS,
  type CiteCheckDTO, type CiteCheckEvidence, type CiteCheckResult, type CiteFlag,
} from '@edura/shared';
import { Badge, Button, EmptyState } from '@/components/ui';
import { cn } from '@/lib/utils';
import { AiAssessedNote, FLAG_META, FlagBadge, TreatmentBadge } from './shared';

const RESOLUTION_LABEL: Record<CiteCheckResult['resolution'], string> = {
  resolved: 'Resolved', not_found: 'Not found', ambiguous: 'Ambiguous', invalid: 'Unknown reporter', unresolved: 'Not resolved',
  rate_limited: 'Rate limited', error: 'Lookup failed',
};

function Evidence({ e }: { e: CiteCheckEvidence }) {
  return (
    <li className="rounded-md border border-border bg-surface p-3">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <TreatmentBadge treatment={e.treatment} />
        <a href={e.url} target="_blank" rel="noopener noreferrer" className="inline-flex min-w-0 items-center gap-1 font-medium text-fg hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
          <span className="truncate">{e.caseName}</span><ExternalLink className="h-3 w-3 shrink-0" aria-hidden /><span className="sr-only">(opens CourtListener)</span>
        </a>
        <span className="text-fg-muted">{[e.court, e.date].filter(Boolean).join(', ')}</span>
        {e.cached && <span className="text-fg-subtle" title="Treatment from the cache">cached</span>}
      </div>
      {e.passage ? (
        <blockquote className="mt-2 border-l-2 border-border-strong pl-3 text-sm leading-relaxed text-fg">{e.passage}</blockquote>
      ) : (
        <p className="mt-2 text-xs italic text-fg-muted">No passage: the citing opinion does not mention the case by citation or name.</p>
      )}
      {e.reason && <p className="mt-1.5 text-xs text-fg-muted">Why: {e.reason}</p>}
    </li>
  );
}

function ResultRow({ r, open, onToggle }: { r: CiteCheckResult; open: boolean; onToggle: () => void }) {
  const counts = CASE_TREATMENTS.filter((t) => r.counts[t]).map((t) => `${CASE_TREATMENT_LABELS[t]} ${r.counts[t]}`);
  const name = r.case?.caseName ?? r.caseName;
  return (
    <li className={cn('rounded-lg border bg-surface', r.flag === 'red' ? 'border-negative/40' : r.flag === 'amber' ? 'border-caution/40' : 'border-border')}>
      <button
        type="button" onClick={onToggle} aria-expanded={open}
        className="flex w-full items-start gap-3 rounded-lg p-3 text-left hover:bg-surface-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
      >
        {open ? <ChevronDown className="mt-0.5 h-4 w-4 shrink-0 text-fg-subtle" /> : <ChevronRight className="mt-0.5 h-4 w-4 shrink-0 text-fg-subtle" />}
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <FlagBadge flag={r.flag} />
            <span className="font-mono text-sm">{r.citation}</span>
            {r.occurrences > 1 && <span className="text-xs text-fg-subtle">×{r.occurrences}</span>}
            {r.resolution !== 'resolved' && <Badge>{RESOLUTION_LABEL[r.resolution]}</Badge>}
          </div>
          {name && <div className="truncate text-sm font-medium">{name}{r.case?.court || r.year ? <span className="font-normal text-fg-muted"> ({[r.case?.court, r.case?.dateFiled?.slice(0, 4) ?? r.year].filter(Boolean).join(' ')})</span> : null}</div>}
          <p className="text-xs text-fg-muted">{r.flagReason}</p>
          {counts.length > 0 && <p className="text-xs text-fg-subtle">{counts.join(' · ')}{r.citingTotal != null ? ` — ${r.citingChecked} of ${r.citingTotal} citing opinions checked` : ''}</p>}
        </div>
      </button>
      {open && (
        <div className="space-y-3 border-t border-border px-3 pb-3 pt-3 sm:pl-10">
          {r.case && (
            <a href={r.case.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs text-accent hover:underline">
              Open {r.case.caseName} on CourtListener <ExternalLink className="h-3 w-3" aria-hidden />
            </a>
          )}
          {r.note && <p className="text-xs text-fg-muted">{r.note}</p>}
          {r.candidates.length > 0 && (
            <div className="text-xs">
              <p className="mb-1 text-fg-muted">Possible matches:</p>
              <ul className="list-disc space-y-0.5 pl-5">
                {r.candidates.map((c) => <li key={c.url}><a href={c.url} target="_blank" rel="noopener noreferrer" className="hover:underline">{c.caseName}</a> <span className="text-fg-subtle">{c.citation}</span></li>)}
              </ul>
            </div>
          )}
          {r.evidence.length > 0 ? (
            <ul className="space-y-2">{r.evidence.map((e) => <Evidence key={e.citingOpinionId} e={e} />)}</ul>
          ) : r.resolution === 'resolved' ? (
            <p className="text-xs text-fg-muted">No citing passages to show.</p>
          ) : null}
        </div>
      )}
    </li>
  );
}

/** Cite check report: summary per flag, a filter, and each citation with its evidence passages. */
export function CiteCheckResults({ check }: { check: CiteCheckDTO }) {
  const [filter, setFilter] = useState<CiteFlag | 'all'>('all');
  const [open, setOpen] = useState<Set<string>>(() => new Set(check.results.filter((r) => r.flag === 'red' || r.flag === 'amber').slice(0, 3).map((r) => r.key)));
  const shown = useMemo(() => check.results.filter((r) => filter === 'all' || r.flag === filter), [check.results, filter]);
  const toggle = (k: string) => setOpen((s) => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; });

  return (
    <div className="space-y-4">
      {check.notes.map((n) => (
        <div key={n} role="note" className="flex gap-2 rounded-md border border-caution/40 bg-caution-soft px-3 py-2 text-sm text-fg">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-caution" aria-hidden />
          <span>{n}</span>
        </div>
      ))}
      <AiAssessedNote text={check.aiNote} />
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filter by flag">
        <Button size="sm" variant={filter === 'all' ? 'secondary' : 'ghost'} aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>All {check.total}</Button>
        {CITE_FLAGS.map((f) => (
          <Button key={f} size="sm" variant={filter === f ? 'secondary' : 'ghost'} aria-pressed={filter === f} onClick={() => setFilter(f)} disabled={!check.counts[f]}>
            <span className={cn('h-2 w-2 rounded-full', FLAG_META[f].dot)} aria-hidden />{FLAG_META[f].label} {check.counts[f]}
          </Button>
        ))}
      </div>
      {!check.results.length ? (
        <EmptyState title="No case citations found" description="Nothing that looks like a US case citation (e.g. 550 U.S. 544) was found in this text." />
      ) : (
        <ul className="space-y-2">
          {shown.map((r) => <ResultRow key={r.key} r={r} open={open.has(r.key)} onToggle={() => toggle(r.key)} />)}
        </ul>
      )}
      <p className="text-xs text-fg-subtle">Up to {check.citingCap} citing opinions are read per case (newest first). Treatments are cached and reused across checks.</p>
    </div>
  );
}
