'use client';
// Phase 13 — L1: Ask Legal — pieces shared by the business user's page and the legal team's views.
import { Fragment } from 'react';
import { useTranslations } from 'next-intl';
import type { AskLegalCitationDTO, AskLegalQuestionDTO, AskLegalStatus } from '@edura/shared';
import { Badge, type Tone } from '@/components/ui';

export const STATUS_TONE: Record<AskLegalStatus, Tone> = { answered: 'positive', not_covered: 'caution', routed: 'info', blocked: 'negative' };

export function StatusBadge({ q }: { q: Pick<AskLegalQuestionDTO, 'status' | 'template' | 'request'> }) {
  const t = useTranslations('askLegal.status');
  const label = q.request ? t('withLegal') : q.template === 'nda' && q.status === 'answered' ? t('ndaReady') : t(q.status);
  return <Badge variant="dot" tone={q.request ? 'info' : STATUS_TONE[q.status]}>{label}</Badge>;
}

/** Renders an answer with [[c:N]] markers as numbered citation buttons; "- " lines become a list. */
export function AnswerText({ text, onCite }: { text: string; onCite?: (n: number) => void }) {
  const t = useTranslations('askLegal.app');
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  const inline = (line: string) => line.split(/(\[\[c:\d+\]\])/g).map((part, i) => {
    const m = /^\[\[c:(\d+)\]\]$/.exec(part);
    if (!m) return <Fragment key={i}>{part.replace(/\*\*/g, '')}</Fragment>;
    const n = Number(m[1]);
    return (
      <button key={i} type="button" onClick={() => onCite?.(n)} aria-label={t('citation', { n })}
        className="mx-0.5 inline-flex h-4 min-w-4 -translate-y-1 items-center justify-center rounded bg-accent-soft px-1 align-baseline text-[10px] font-semibold text-accent hover:bg-accent hover:text-accent-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
        {n}
      </button>
    );
  });
  const bullets = lines.filter((l) => /^\s*[-*]\s+/.test(l));
  const prose = lines.filter((l) => !/^\s*[-*]\s+/.test(l));
  return (
    <div className="space-y-2 text-ui leading-relaxed">
      {prose.map((l, i) => <p key={`p${i}`}>{inline(l.replace(/^#+\s*/, ''))}</p>)}
      {bullets.length > 0 && <ul className="list-disc space-y-1.5 pl-5">{bullets.map((l, i) => <li key={`b${i}`}>{inline(l.replace(/^\s*[-*]\s+/, ''))}</li>)}</ul>}
    </div>
  );
}

export function CitationList({ citations, onOpen, highlight }: { citations: AskLegalCitationDTO[]; onOpen: (c: AskLegalCitationDTO) => void; highlight?: number | null }) {
  const t = useTranslations('askLegal.app');
  if (!citations.length) return null;
  return (
    <ol className="space-y-2" aria-label={t('sources')}>
      {citations.map((c) => (
        <li key={c.n} id={`cite-${c.n}`} className={`rounded-md border px-3 py-2 text-sm ${highlight === c.n ? 'border-accent bg-accent-soft/40' : 'border-border bg-surface-raised'}`}>
          <div className="flex items-start gap-2">
            <span className="mt-0.5 inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded bg-surface-2 text-2xs font-semibold">{c.n}</span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="truncate font-medium">{c.title}</span>
                <Badge tone="neutral">{c.kind === 'playbook' ? t('kindPlaybook') : t('kindPolicy')}</Badge>
              </div>
              {c.quote && <p className="mt-1 text-xs leading-relaxed text-fg-muted">“{c.quote}”</p>}
              {c.fileId && (
                <button type="button" onClick={() => onOpen(c)} className="mt-1 text-xs font-medium text-accent hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
                  {t('openSource')}
                </button>
              )}
            </div>
          </div>
        </li>
      ))}
    </ol>
  );
}

export const pct = (v: number | null | undefined) => (v == null ? '—' : `${Math.round(v * 100)}%`);
