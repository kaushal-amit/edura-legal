'use client';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, ExternalLink } from 'lucide-react';
import {
  CASE_TREATMENTS, CITE_FLAGS,
  type CiteCheckDTO, type CiteCheckEvidence, type CitePropositionCheck, type CiteCheckResult, type CiteFlag,
} from '@edura/shared';
import { Badge, Button, EmptyState, Notice } from '@/components/ui';
import { cn } from '@/lib/utils';
import { AiAssessedNote, FLAG_META, FlagBadge, TreatmentBadge } from './shared';

function Evidence({ e }: { e: CiteCheckEvidence }) {
  const t = useTranslations('citator.results');
  return (
    <li className="rounded-lg border border-border bg-surface p-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
        <TreatmentBadge treatment={e.treatment} />
        <a href={e.url} target="_blank" rel="noopener noreferrer" className="inline-flex min-w-0 items-center gap-1 font-medium text-fg hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
          <span className="truncate">{e.caseName}</span><ExternalLink className="h-3 w-3 shrink-0" aria-hidden /><span className="sr-only">{t('opensCourtListener')}</span>
        </a>
        <span className="text-fg-muted">{[e.court, e.date].filter(Boolean).join(', ')}</span>
        {e.cached && <span className="text-fg-subtle" title={t('cacheTitle')}>{t('cached')}</span>}
      </div>
      {e.passage ? (
        <blockquote className="mt-2.5 border-l-2 border-border-strong pl-3 text-ui leading-relaxed text-fg">{e.passage}</blockquote>
      ) : (
        <p className="mt-2 text-xs italic text-fg-muted">{t('noPassage')}</p>
      )}
      {e.reason && <p className="mt-1.5 text-xs text-fg-muted">{t('why', { reason: e.reason })}</p>}
    </li>
  );
}

const SUPPORT_TONE = { supported: 'positive', partial: 'caution', not_supported: 'negative', unverified: 'neutral' } as const;

/** Phase 14 — P3: does the authority say what the document cites it for? */
function PropositionBadge({ support }: { support: CitePropositionCheck['support'] }) {
  const t = useTranslations('caseLawP14.cite');
  return <Badge variant="dot" tone={SUPPORT_TONE[support]}>{t(`support.${support}`)}</Badge>;
}

function PropositionDetail({ p }: { p: CitePropositionCheck }) {
  const t = useTranslations('caseLawP14.cite');
  return (
    <div className="rounded-lg border border-border bg-surface p-3 text-xs">
      <div className="flex flex-wrap items-center gap-2"><span className="font-medium text-fg">{t('propositionTitle')}</span><PropositionBadge support={p.support} />{p.ai && <span className="text-fg-subtle">{t('aiAssessed')}</span>}</div>
      <p className="mt-2 text-fg-muted">{t('cited')}</p>
      <blockquote className="mt-1 border-l-2 border-border-strong pl-3 text-ui leading-relaxed text-fg">{p.proposition}</blockquote>
      {p.passage && (<>
        <p className="mt-2 text-fg-muted">{t('source')}</p>
        <blockquote className="mt-1 border-l-2 border-accent/50 pl-3 text-ui leading-relaxed text-fg">{p.passage}</blockquote>
      </>)}
      <p className="mt-2 text-fg-muted">{p.reason}</p>
      {p.source && (p.source.url
        ? <a href={p.source.url} target="_blank" rel="noopener noreferrer" className="mt-1 inline-flex items-center gap-1 text-accent hover:underline">{t(`sourceKind.${p.source.kind}`)}: {p.source.title} <ExternalLink className="h-3 w-3" aria-hidden /></a>
        : <p className="mt-1 text-fg-subtle">{t(`sourceKind.${p.source.kind}`)}: {p.source.title}</p>)}
    </div>
  );
}

function ResultRow({ r, open, onToggle }: { r: CiteCheckResult; open: boolean; onToggle: () => void }) {
  const t = useTranslations('citator.results');
  const tf = useTranslations('citator.shared');
  const counts = CASE_TREATMENTS.filter((tr) => r.counts[tr]).map((tr) => `${tf('treatment.' + tr)} ${r.counts[tr]}`);
  const name = r.case?.caseName ?? r.caseName;
  const tp = useTranslations('caseLawP14.cite');
  return (
    <li className={cn('rounded-lg border bg-surface shadow-card', r.flag === 'red' ? 'border-negative/40' : r.flag === 'amber' ? 'border-caution/40' : 'border-border')}>
      <button
        type="button" onClick={onToggle} aria-expanded={open}
        className="flex w-full items-start gap-3 rounded-lg px-4 py-3.5 text-left transition-colors hover:bg-surface-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
      >
        {open ? <ChevronDown className="mt-0.5 h-4 w-4 shrink-0 text-fg-subtle" /> : <ChevronRight className="mt-0.5 h-4 w-4 shrink-0 text-fg-subtle" />}
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <FlagBadge flag={r.flag} />
            <span className="font-mono text-ui">{r.citation}</span>
            {r.occurrences > 1 && <span className="text-xs text-fg-subtle">×{r.occurrences}</span>}
            {r.resolution !== 'resolved' && <Badge>{t('resolution.' + r.resolution)}</Badge>}
            {r.jurisdiction && r.jurisdiction !== 'US' && <Badge tone="info">{r.jurisdiction}</Badge>}
            {r.proposition && <PropositionBadge support={r.proposition.support} />}
          </div>
          {r.parallel && r.parallel.length > 0 && <p className="font-mono text-xs text-fg-subtle">{tp('parallel', { list: r.parallel.join('; ') })}</p>}
          {name && <div className="truncate text-ui font-medium">{name}{r.case?.court || r.year ? <span className="font-normal text-fg-muted"> ({[r.case?.court, r.case?.dateFiled?.slice(0, 4) ?? r.year].filter(Boolean).join(' ')})</span> : null}</div>}
          <p className="text-xs text-fg-muted">{r.flagReason}</p>
          {counts.length > 0 && <p className="text-xs text-fg-subtle">{counts.join(' · ')}{r.citingTotal != null ? ` — ${t('citingChecked', { checked: r.citingChecked, total: r.citingTotal })}` : ''}</p>}
        </div>
      </button>
      {open && (
        <div className="space-y-3 border-t border-border bg-surface-raised px-4 pb-4 pt-3 sm:pl-11">
          {r.case && (
            <a href={r.case.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs text-accent hover:underline">
              {t('openOnCourtListener', { name: r.case.caseName })} <ExternalLink className="h-3 w-3" aria-hidden />
            </a>
          )}
          {r.note && <p className="text-xs text-fg-muted">{r.note}</p>}
          {r.proposition && <PropositionDetail p={r.proposition} />}
          {r.candidates.length > 0 && (
            <div className="text-xs">
              <p className="mb-1 text-fg-muted">{t('possibleMatches')}</p>
              <ul className="list-disc space-y-0.5 pl-5">
                {r.candidates.map((c) => <li key={c.url}><a href={c.url} target="_blank" rel="noopener noreferrer" className="hover:underline">{c.caseName}</a> <span className="text-fg-subtle">{c.citation}</span></li>)}
              </ul>
            </div>
          )}
          {r.evidence.length > 0 ? (
            <ul className="space-y-2">{r.evidence.map((e) => <Evidence key={e.citingOpinionId} e={e} />)}</ul>
          ) : r.resolution === 'resolved' ? (
            <p className="text-xs text-fg-muted">{t('noCitingPassages')}</p>
          ) : null}
        </div>
      )}
    </li>
  );
}

/** Cite check report: summary per flag, a filter, and each citation with its evidence passages. */
export function CiteCheckResults({ check }: { check: CiteCheckDTO }) {
  const t = useTranslations('citator.results');
  const tf = useTranslations('citator.shared');
  const [filter, setFilter] = useState<CiteFlag | 'all'>('all');
  const [open, setOpen] = useState<Set<string>>(() => new Set(check.results.filter((r) => r.flag === 'red' || r.flag === 'amber').slice(0, 3).map((r) => r.key)));
  const shown = useMemo(() => check.results.filter((r) => filter === 'all' || r.flag === filter), [check.results, filter]);
  const toggle = (k: string) => setOpen((s) => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; });

  return (
    <div className="space-y-4">
      {check.notes.map((n) => <Notice key={n} tone="warning">{n}</Notice>)}
      <AiAssessedNote text={check.aiNote} />
      <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={t('filterFlag')}>
        <Button size="sm" variant={filter === 'all' ? 'secondary' : 'ghost'} aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>{t('all', { count: check.total })}</Button>
        {CITE_FLAGS.map((f) => (
          <Button key={f} size="sm" variant={filter === f ? 'secondary' : 'ghost'} aria-pressed={filter === f} onClick={() => setFilter(f)} disabled={!check.counts[f]}>
            <span className={cn('h-1.5 w-1.5 rounded-full', FLAG_META[f].dot)} aria-hidden />{tf('flag.' + f)} <span className="tabular-nums text-fg-subtle">{check.counts[f]}</span>
          </Button>
        ))}
      </div>
      {!check.results.length ? (
        <EmptyState title={t('noCitations')} description={t('noCitationsDesc')} />
      ) : (
        <ul className="space-y-2">
          {shown.map((r) => <ResultRow key={r.key} r={r} open={open.has(r.key)} onToggle={() => toggle(r.key)} />)}
        </ul>
      )}
      <p className="text-xs text-fg-subtle">{t('footer', { count: check.citingCap })}</p>
    </div>
  );
}
