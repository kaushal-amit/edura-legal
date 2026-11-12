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

/** Verification labels in the UI language (verified / partial / unsupported / unchecked), from `assist.verification`. */
export function useVerificationLabel(): (state: VerificationState) => string {
  const t = useTranslations('assist.verification');
  return (state) => t(state);
}

/**
 * Quiet numbered markers: neutral by default, accent on hover. Colour is kept only where it carries meaning
 * (a citation the checker found partly or not supported); the tooltip always states the verification.
 */
const CHIP_TONE: Record<VerificationState, string> = {
  verified: 'bg-surface-2 text-fg-muted ring-border hover:bg-accent-soft hover:text-accent hover:ring-accent/40',
  unchecked: 'bg-surface-2 text-fg-muted ring-border hover:bg-accent-soft hover:text-accent hover:ring-accent/40',
  partial: 'bg-caution-soft text-caution ring-caution/30 hover:ring-caution',
  unsupported: 'bg-negative-soft text-negative ring-negative/30 hover:ring-negative',
};

export function citationLabel(c: Citation): string {
  // Phase 7 F2: spreadsheet citations read "file.xlsx, Sheet1!B12".
  return citationLocation(c);
}

/** Numbered superscript chip, coloured by verification state. */
export function CitationChip({ citation, onClick, className }: { citation: Citation; onClick?: () => void; className?: string }) {
  const t = useTranslations('assist');
  const verification = useVerificationLabel()(citation.verification);
  return (
    <button
      type="button"
      onClick={onClick}
      title={`${citationLabel(citation)} · ${verification}`}
      aria-label={t('citationAria', { index: citation.index, label: citationLabel(citation), verification })}
      className={cn(
        'mx-px inline-flex h-4 min-w-4 -translate-y-[3px] cursor-pointer items-center justify-center rounded-sm px-1 align-baseline font-sans text-[10px] font-semibold leading-none tabular-nums ring-1 ring-inset transition-colors duration-150',
        'focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]',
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

/**
 * Refinements on top of the shared `.prose-edura` base: framed tables with hairline rows and a raised header,
 * quiet list markers, code wells and an accent-ruled blockquote. All values are design tokens.
 */
// `.prose-edura` is unlayered global CSS, so the overrides of its own properties carry `!` to win over it.
const PROSE_CLS = [
  '[&>:first-child]:mt-0! [&>:last-child]:mb-0!',
  '[&_p]:my-3! [&_li]:my-1! [&_li>p]:my-1! [&_ul]:my-3! [&_ol]:my-3! [&_li]:pl-0.5',
  '[&_ul>li]:marker:text-fg-subtle [&_ol>li]:marker:text-fg-subtle',
  '[&_strong]:font-semibold [&_strong]:text-fg',
  '[&_h1]:mb-2! [&_h1]:mt-6! [&_h2]:mb-2! [&_h2]:mt-6! [&_h3]:mb-1.5! [&_h3]:mt-5! [&_h1]:font-medium! [&_h2]:font-medium! [&_h3]:font-medium! [&_h1]:tracking-[-0.02em]! [&_h2]:tracking-[-0.02em]!',
  '[&_hr]:my-6 [&_hr]:border-border',
  '[&_blockquote]:my-3 [&_blockquote]:border-l-2! [&_blockquote]:border-accent/50! [&_blockquote]:pl-4!',
  '[&_a]:decoration-accent/40 [&_a]:hover:decoration-accent',
  '[&_code]:rounded-sm! [&_code]:px-1! [&_code]:py-px',
  '[&_pre]:my-3 [&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:border [&_pre]:border-border [&_pre]:bg-surface-sunken [&_pre]:p-3 [&_pre]:text-ui [&_pre]:leading-relaxed [&_pre_code]:bg-transparent! [&_pre_code]:p-0!',
  '[&_.md-table]:my-4 [&_.md-table]:overflow-x-auto [&_.md-table]:rounded-lg [&_.md-table]:border [&_.md-table]:border-border [&_.md-table]:bg-surface',
  '[&_.md-table_table]:my-0! [&_.md-table_table]:w-full [&_.md-table_table]:text-sm!',
  '[&_.md-table_th]:border-x-0! [&_.md-table_th]:border-t-0! [&_.md-table_th]:bg-surface-raised! [&_.md-table_th]:px-3! [&_.md-table_th]:py-2! [&_.md-table_th]:text-xs [&_.md-table_th]:font-medium! [&_.md-table_th]:text-fg-muted',
  '[&_.md-table_td]:border-x-0! [&_.md-table_td]:border-t-0! [&_.md-table_td]:px-3! [&_.md-table_td]:py-2.5! [&_.md-table_td]:align-top',
  '[&_.md-table_tbody_tr:last-child_td]:border-b-0! [&_.md-table_tbody_tr:hover]:bg-surface-2/50',
].join(' ');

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
        return <div className="md-table"><table>{children}</table></div>;
      },
    };
  }, [citations, onCite, flags]);

  return (
    <div className={cn('prose-edura break-words', PROSE_CLS, className)}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>{text}</ReactMarkdown>
    </div>
  );
}

export const Markdown = memo(MarkdownImpl);
