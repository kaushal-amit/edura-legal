'use client';
import Link from 'next/link';
import { AlertTriangle, CheckCircle2, CircleSlash, History, Info, Network } from 'lucide-react';
import { GRAPH_AI_NOTE, type PrecedentFlagDTO, type PrecedentStatus } from '@edura/shared';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui';
import { cn } from '@/lib/utils';
import { STATUS_TONE, TREATMENT_TONE } from './shared';

const ICON: Record<PrecedentStatus, typeof Info> = {
  red: CircleSlash, repealed: CircleSlash, amber: AlertTriangle, amended: History, green: CheckCircle2, in_force: Info, grey: Info,
};

/** Short chip text for inline use next to a citation. */
function short(flag: PrecedentFlagDTO): string {
  switch (flag.status) {
    case 'red': return 'Negative';
    case 'amber': return 'Caution';
    case 'green': return 'Followed';
    case 'repealed': return 'Repealed';
    case 'amended': return 'Amended';
    case 'in_force': return flag.counts.interpretations ? 'Interpreted' : 'No changes';
    default: return 'No signal';
  }
}

/**
 * A precedent flag on a cited authority: citator treatment for cases (AI-assessed), EUR-Lex status for acts.
 * Opens a popover with the reason, the evidence passages and a link to the graph node.
 */
export function PrecedentFlagChip({ flag, className, compact = true }: { flag: PrecedentFlagDTO; className?: string; compact?: boolean }) {
  const Icon = ICON[flag.status];
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`Precedent flag for ${flag.label}: ${flag.title}${flag.aiAssessed ? ' (AI-assessed)' : ''}`}
          className={cn(
            'mx-0.5 inline-flex h-[17px] -translate-y-[3px] items-center gap-0.5 rounded px-1 align-baseline text-[10px] font-semibold leading-none ring-1 ring-transparent transition-shadow hover:ring-border-strong focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]',
            STATUS_TONE[flag.status], className,
          )}
        >
          <Icon className="h-2.5 w-2.5" aria-hidden />
          {compact ? short(flag) : flag.title}
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-[min(380px,calc(100vw-32px))] space-y-2 p-3 text-sm">
        <FlagDetails flag={flag} />
      </PopoverContent>
    </Popover>
  );
}

export function FlagDetails({ flag }: { flag: PrecedentFlagDTO }) {
  return (
    <div className="space-y-2">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="truncate font-medium" title={flag.label}>{flag.label}</div>
          <div className={cn('mt-0.5 inline-flex items-center rounded px-1.5 py-0.5 text-[11px] font-semibold', STATUS_TONE[flag.status])}>{flag.title}</div>
        </div>
        <Link href={`/graph/${flag.nodeId}`} className="inline-flex shrink-0 items-center gap-1 text-xs text-accent hover:underline">
          <Network className="h-3 w-3" aria-hidden />Graph
        </Link>
      </div>
      <p className="text-xs text-fg-muted">{flag.reason}</p>
      {flag.evidence.length > 0 && (
        <ul className="max-h-64 space-y-2 overflow-auto">
          {flag.evidence.map((e, i) => (
            <li key={i} className="rounded border border-border bg-surface-2 p-2 text-xs">
              <div className="flex flex-wrap items-baseline gap-x-2">
                {e.nodeId ? <Link href={`/graph/${e.nodeId}`} className="font-medium hover:underline">{e.label}</Link> : <span className="font-medium">{e.label}</span>}
                {e.note && <span className={cn('font-medium', TREATMENT_TONE[e.note] ?? 'text-fg-muted')}>{e.note}</span>}
                {e.date && <span className="text-fg-subtle">{e.date}</span>}
                {e.location && <span className="text-fg-subtle">{e.location}</span>}
              </div>
              {e.passage && <blockquote className="mt-1 border-l-2 border-border-strong pl-2 text-fg-muted">“{e.passage.length > 500 ? `${e.passage.slice(0, 500)}…` : e.passage}”</blockquote>}
              {e.reason && <div className="mt-1 text-fg-subtle">Why: {e.reason}</div>}
              {e.url && <a href={e.url} target="_blank" rel="noopener noreferrer" className="mt-1 inline-block text-accent hover:underline">{e.source ?? 'Source'}</a>}
            </li>
          ))}
        </ul>
      )}
      <p className="flex items-start gap-1 text-[11px] text-fg-subtle">
        <Info className="mt-px h-3 w-3 shrink-0" aria-hidden />
        {flag.aiAssessed ? GRAPH_AI_NOTE : 'From EUR-Lex metadata (Cellar). Check the consolidated text before relying on it.'}
      </p>
    </div>
  );
}
