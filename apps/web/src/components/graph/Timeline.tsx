'use client';
import Link from 'next/link';
import { Info } from 'lucide-react';
import type { GraphEvidence, GraphTimelineEvent } from '@edura/shared';
import { cn } from '@/lib/utils';
import { TREATMENT_TONE, treatmentText, useParts } from './shared';

const DOT: Record<string, string> = {
  adopted: 'bg-accent', decided: 'bg-accent', amended: 'bg-caution', repealed: 'bg-negative', interpreted: 'bg-accent-hover', treated: 'bg-fg-subtle', based_on: 'bg-fg-subtle',
};

/** The evidence an edge rests on: passage, location, source link and the AI note when it was classified. */
export function EvidenceBlock({ evidence, aiAssessed, className }: { evidence: GraphEvidence; aiAssessed: boolean; className?: string }) {
  const t = useParts();
  const has = evidence.passage || evidence.location || evidence.reason || evidence.url || evidence.note;
  if (!has && !aiAssessed) return null;
  return (
    <div className={cn('space-y-1 text-xs', className)}>
      {evidence.location && <div className="text-fg-muted">{t('provision', { location: evidence.location })}</div>}
      {evidence.passage && (
        <blockquote className="border-l-2 border-border-strong pl-2 text-fg-muted">
          “{evidence.passage.length > 700 ? `${evidence.passage.slice(0, 700)}…` : evidence.passage}”
        </blockquote>
      )}
      {evidence.reason && <div className="text-fg-subtle">{t('why', { reason: evidence.reason })}</div>}
      {evidence.note && <div className="text-fg-subtle">{treatmentText(t, evidence.note)}</div>}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-fg-subtle">
        {evidence.source && (evidence.url && /^https?:/.test(evidence.url)
          ? <a href={evidence.url} target="_blank" rel="noopener noreferrer" className="text-accent hover:underline">{evidence.source}</a>
          : evidence.url ? <Link href={evidence.url} className="text-accent hover:underline">{evidence.source}</Link> : <span>{evidence.source}</span>)}
        {evidence.date && <span>{evidence.date}</span>}
        {aiAssessed && <span className="inline-flex items-center gap-1 rounded bg-caution-soft px-1.5 py-px text-caution" title={t('aiNote')}><Info className="h-3 w-3" aria-hidden />{t('aiAssessed')}</span>}
      </div>
    </div>
  );
}

/** Evolution of an act or provision (adoption, amendments, interpretations, repeal) or a case's treatment history. */
export function GraphTimeline({ events }: { events: GraphTimelineEvent[] }) {
  const t = useParts();
  if (!events.length) return <p className="text-sm text-fg-muted">{t('noEvents')}</p>;
  return (
    <ol className="relative space-y-4 border-l border-border pl-5">
      {events.map((e, i) => (
        <li key={`${e.edgeId ?? 'own'}-${i}`} className="relative">
          <span className={cn('absolute -left-[26px] top-1.5 h-2.5 w-2.5 rounded-full ring-4 ring-surface', DOT[e.type] ?? 'bg-fg-subtle')} aria-hidden />
          <div className="flex flex-wrap items-baseline gap-x-2">
            <time className="text-xs tabular-nums text-fg-subtle">{e.date ?? t('undated')}</time>
            {e.node && e.edgeId ? (
              <Link href={`/graph/${e.node.id}`} className={cn('text-sm font-medium hover:underline', e.type === 'treated' && TREATMENT_TONE[e.label.split(' ')[0]!.toLowerCase()])}>{e.label}</Link>
            ) : <span className="text-sm font-medium">{e.label}</span>}
          </div>
          <EvidenceBlock evidence={e.evidence} aiAssessed={e.aiAssessed} className="mt-1" />
        </li>
      ))}
    </ol>
  );
}
