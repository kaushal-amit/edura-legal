'use client';
import { memo, useMemo } from 'react';
import { useTranslations } from 'next-intl';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { citationLocation, type Citation, type VerificationState } from '@edura/shared';
import { cn } from '@/lib/utils';
import { PrecedentFlagChip } from '@/components/graph/PrecedentFlagChip';
import { usePrecedentFlags } from '@/components/graph/usePrecedentFlags';

const CITE_HREF = '#cite-';
/** First occurrence of each citation: also carries the authority's precedent flag (knowledge graph). */
const CITE_FLAG_HREF = '#citef-';

export const VERIFICATION_LABEL: Record<VerificationState, string> = {
  verified: 'Verified against the source',
  partial: 'Partially supported by the source',
  unsupported: 'Not supported by the source',
  unchecked: 'Not yet verified',
};

const CHIP_TONE: Record<VerificationState, string> = {
  verified: 'bg-positive-soft text-positive hover:ring-positive',
  partial: 'bg-caution-soft text-caution hover:ring-caution',
  unsupported: 'bg-negative-soft text-negative hover:ring-negative',
  unchecked: 'bg-surface-3 text-fg-muted hover:ring-border-strong',
};

export function citationLabel(c: Citation): string {
  // Phase 7 F2: spreadsheet citations read "file.xlsx, Sheet1!B12".
  return citationLocation(c);
}

/** Numbered superscript chip, coloured by verification state. */
export function CitationChip({ citation, onClick, className }: { citation: Citation; onClick?: () => void; className?: string }) {
  const t = useTranslations('assist');
  const verification = t(`verification.${citation.verification}`);
  return (
    <button
      type="button"
      onClick={onClick}
      title={`${citationLabel(citation)} · ${verification}`}
      aria-label={t('citationAria', { index: citation.index, label: citationLabel(citation), verification })}
      className={cn(
        'mx-px inline-flex h-[17px] min-w-[17px] -translate-y-[3px] items-center justify-center rounded px-1 align-baseline text-[10.5px] font-semibold leading-none tabular-nums ring-1 ring-transparent transition-shadow',
        CHIP_TONE[citation.verification],
        className,
      )}
    >
      {citation.index}
    </button>
  );
}

/** Turn `[[c:n]]` markers into links the renderer swaps for chips. Partial trailing markers (mid-stream) are hidden. */
function prepare(content: string): string {
  const seen = new Set<string>();
  return content
    .replace(/\[\[c:(\d+)\]\]/g, (_m, n: string) => {
      const first = !seen.has(n);
      seen.add(n);
      return `[${n}](${first ? CITE_FLAG_HREF : CITE_HREF}${n})`;
    })
    .replace(/\[\[?(c(:\d*\]?)?)?$/, '');
}

export interface MarkdownProps {
  content: string;
  citations: Citation[];
  onCite(c: Citation): void;
  className?: string;
}

function MarkdownImpl({ content, citations, onCite, className }: MarkdownProps) {
  const text = useMemo(() => prepare(content), [content]);
  const flags = usePrecedentFlags(citations);
  const components = useMemo<Components>(() => {
    const byIndex = new Map(citations.map((c) => [c.index, c]));
    return {
      a({ href, children }) {
        if (href?.startsWith(CITE_FLAG_HREF)) {
          const c = byIndex.get(Number(href.slice(CITE_FLAG_HREF.length)));
          if (!c) return null;
          const flag = c.target.kind === 'source' ? flags[c.target.url] : undefined;
          return <><CitationChip citation={c} onClick={() => onCite(c)} />{flag && <PrecedentFlagChip flag={flag} />}</>;
        }
        if (href?.startsWith(CITE_HREF)) {
          const c = byIndex.get(Number(href.slice(CITE_HREF.length)));
          // A marker whose citation has not arrived (or was stripped) renders as nothing rather than a dead chip.
          return c ? <CitationChip citation={c} onClick={() => onCite(c)} /> : null;
        }
        return <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>;
      },
      table({ children }) {
        return <div className="overflow-x-auto"><table>{children}</table></div>;
      },
    };
  }, [citations, onCite, flags]);

  return (
    <div className={cn('prose-edura break-words', className)}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>{text}</ReactMarkdown>
    </div>
  );
}

export const Markdown = memo(MarkdownImpl);
