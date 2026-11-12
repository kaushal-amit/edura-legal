'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Download, ExternalLink, FileText, Globe, X } from 'lucide-react';
import type { ChunkDTO, Citation, FileTextDTO } from '@edura/shared';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { Badge, Button, EmptyState, Skeleton } from '@/components/ui';
import { CitationChip, citationLabel } from '@/components/assist/Markdown';

export interface SourcePanelProps {
  citation: Citation | null;
  citations?: Citation[];
  onClose(): void;
  className?: string;
}

const TONE = { verified: 'positive', partial: 'caution', unsupported: 'negative', unchecked: 'neutral' } as const;
/** Characters of surrounding text rendered on each side of the passage in very large documents. */
const WINDOW = 40_000;

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Find the quoted passage in the document text: exact, then whitespace-tolerant, then by its opening words. */
export function locateQuote(text: string, quote: string): { start: number; end: number } | null {
  const q = quote.trim();
  if (!q) return null;
  const exact = text.indexOf(q);
  if (exact >= 0) return { start: exact, end: exact + q.length };
  const tokens = q.split(/\s+/).filter(Boolean);
  const loose = (words: string[]) => {
    try {
      return new RegExp(words.map(escapeRe).join('\\s+'), 'i').exec(text);
    } catch {
      return null;
    }
  };
  const full = tokens.length <= 400 ? loose(tokens) : null;
  if (full) return { start: full.index, end: full.index + full[0].length };
  const head = tokens.length > 8 ? loose(tokens.slice(0, 8)) : null;
  if (head) return { start: head.index, end: Math.min(text.length, head.index + q.length) };
  return null;
}

export function SourcePanel({ citation, citations, onClose, className }: SourcePanelProps) {
  const t = useTranslations('docViewer.source');
  const [active, setActive] = useState<Citation | null>(citation);
  useEffect(() => setActive(citation), [citation]);
  const list = citations ?? [];

  return (
    <aside aria-label={t('sources')} className={cn('flex h-full w-full min-w-0 flex-col border-l border-border bg-surface', className)}>
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-3">
        {active && list.length > 0 && (
          <Button variant="ghost" size="icon" aria-label={t('allSources')} onClick={() => setActive(null)}>
            <ArrowLeft className="h-4 w-4" />
          </Button>
        )}
        <div className="min-w-0 flex-1 truncate text-[13px] font-medium">
          {active ? citationLabel(active) : `${t('sources')}${list.length ? ` (${list.length})` : ''}`}
        </div>
        <Button variant="ghost" size="icon" aria-label={t('closeSources')} onClick={onClose}>
          <X className="h-4 w-4" />
        </Button>
      </header>
      {active ? (
        <CitationDetail key={`${active.index}-${active.target.kind === 'file' ? active.target.chunkId : active.target.snippetId}`} citation={active} />
      ) : (
        <CitationList citations={list} onSelect={setActive} />
      )}
    </aside>
  );
}

function CitationList({ citations, onSelect }: { citations: Citation[]; onSelect: (c: Citation) => void }) {
  const t = useTranslations('docViewer.source');
  if (citations.length === 0) {
    return <EmptyState icon={<FileText className="h-6 w-6" />} title={t('noSourcesTitle')} description={t('noSourcesDescription')} />;
  }
  const sorted = [...citations].sort((a, b) => a.index - b.index);
  return (
    <ul className="min-h-0 flex-1 divide-y divide-border overflow-y-auto">
      {sorted.map((c, i) => (
        <li key={`${c.index}-${i}`}>
          <button type="button" onClick={() => onSelect(c)} className="flex w-full gap-3 px-4 py-3 text-left transition-colors hover:bg-surface-2">
            <span className="pt-1"><CitationChip citation={c} className="translate-y-0" /></span>
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-1.5 text-[13px] font-medium">
                {c.target.kind === 'file' ? <FileText className="h-3.5 w-3.5 shrink-0 text-fg-subtle" /> : <Globe className="h-3.5 w-3.5 shrink-0 text-fg-subtle" />}
                <span className="truncate">{citationLabel(c)}</span>
              </span>
              <span className="mt-1 line-clamp-2 text-xs leading-relaxed text-fg-muted">{c.quote}</span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function CitationDetail({ citation }: { citation: Citation }) {
  const t = useTranslations('docViewer.source');
  const tv = useTranslations('assist.verification');
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-4 py-2">
        <Badge tone={TONE[citation.verification]}>{tv(citation.verification)}</Badge>
        <span className="text-xs text-fg-subtle">{t('citationN', { n: citation.index })}</span>
      </div>
      {citation.checks && (citation.checks.length > 1 || citation.checks.some((c) => c.verification !== 'verified')) && (
        <StatementChecks checks={citation.checks} />
      )}
      {citation.target.kind === 'file' ? <FilePassage citation={citation} target={citation.target} /> : <SourceSnippet citation={citation} target={citation.target} />}
    </div>
  );
}

/** Each statement that cites this source with its own verdict; statements that are not fully verified come first. */
function StatementChecks({ checks }: { checks: NonNullable<Citation['checks']> }) {
  const t = useTranslations('docViewer.source');
  const tv = useTranslations('assist.verification');
  const sorted = [...checks].sort((a, b) => Number(a.verification === 'verified') - Number(b.verification === 'verified'));
  return (
    <section aria-labelledby="statement-checks-heading" className="shrink-0 border-b border-border px-4 py-3">
      <h3 id="statement-checks-heading" className="text-[11px] font-medium uppercase tracking-wide text-fg-subtle">{t('statements')}</h3>
      <ul className="mt-2 max-h-60 space-y-2.5 overflow-y-auto">
        {sorted.map((check, i) => (
          <li key={i} className="flex items-start gap-2.5">
            <Badge tone={TONE[check.verification]} className="mt-0.5 shrink-0">{tv(check.verification)}</Badge>
            <p title={check.claim} className="line-clamp-3 min-w-0 text-[13px] leading-relaxed text-fg">{check.claim}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}

function SourceSnippet({ citation, target }: { citation: Citation; target: Extract<Citation['target'], { kind: 'source' }> }) {
  const t = useTranslations('docViewer.source');
  let host = '';
  try { host = new URL(target.url).hostname.replace(/^www\./, ''); } catch { /* not a URL */ }
  const safe = /^https?:\/\//i.test(target.url);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5">
      <div className="text-[11px] font-medium uppercase tracking-wide text-fg-subtle">{target.sourceId.replace(/_/g, ' ')}{host && ` · ${host}`}</div>
      <h2 className="mt-1.5 font-display text-xl">{target.title}</h2>
      <blockquote className="mt-4 whitespace-pre-wrap rounded-md border-l-[3px] border-accent bg-surface-2 px-4 py-3 text-sm leading-relaxed">
        <mark className="cite-hl">{citation.quote}</mark>
      </blockquote>
      {safe && (
        <a href={target.url} target="_blank" rel="noopener noreferrer" className="mt-4 inline-flex items-center gap-1.5 text-[13px] font-medium text-accent underline-offset-2 hover:underline">
          {t('openOriginal')} <ExternalLink className="h-3.5 w-3.5" />
        </a>
      )}
    </div>
  );
}

function FilePassage({ citation, target }: { citation: Citation; target: Extract<Citation['target'], { kind: 'file' }> }) {
  const t = useTranslations('docViewer.source');
  const file = useQuery({
    queryKey: ['file-text', target.fileId],
    queryFn: () => api.get<FileTextDTO>(`/files/${target.fileId}/text`),
    staleTime: 10 * 60_000,
  });
  const quoted = useMemo(() => (file.data ? locateQuote(file.data.text, citation.quote) : null), [file.data, citation.quote]);
  // Fall back to the cited chunk's character range when the quote cannot be matched in the text.
  const chunk = useQuery({
    queryKey: ['chunk', target.fileId, target.chunkId],
    queryFn: () => api.get<ChunkDTO>(`/files/${target.fileId}/chunks/${target.chunkId}`),
    enabled: Boolean(file.data) && !quoted,
    staleTime: 10 * 60_000,
    retry: false,
  });

  const range = useMemo(() => {
    if (quoted) return quoted;
    const text = file.data?.text;
    if (text && chunk.data && chunk.data.charEnd > chunk.data.charStart && chunk.data.charEnd <= text.length) {
      return { start: chunk.data.charStart, end: chunk.data.charEnd };
    }
    return null;
  }, [quoted, chunk.data, file.data]);

  const markRef = useRef<HTMLElement>(null);
  const settled = Boolean(file.data) && (Boolean(quoted) || !chunk.isLoading);
  useEffect(() => {
    if (settled && range) markRef.current?.scrollIntoView({ block: 'center', behavior: 'auto' });
  }, [settled, range]);

  if (file.isLoading) {
    return (
      <div className="space-y-2.5 px-5 py-5" aria-busy="true">
        {[92, 100, 85, 96, 70, 100, 88, 60].map((w, i) => <Skeleton key={i} className="h-3.5" style={{ width: `${w}%` }} />)}
      </div>
    );
  }
  if (file.isError || !file.data) {
    return (
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5">
        <p className="text-[13px] text-fg-muted">{t('loadError', { detail: file.error instanceof Error ? ` (${file.error.message})` : '' })}</p>
        <blockquote className="mt-3 whitespace-pre-wrap rounded-md border-l-[3px] border-accent bg-surface-2 px-4 py-3 text-sm leading-relaxed">{citation.quote}</blockquote>
      </div>
    );
  }

  const { text, pages } = file.data;
  const from = range ? Math.max(0, range.start - WINDOW) : 0;
  const to = range ? Math.min(text.length, range.end + WINDOW) : Math.min(text.length, WINDOW * 2);
  const page = range ? pages.find((p) => range.start >= p.charStart && range.start < p.charEnd)?.page ?? target.page : target.page;

  return (
    <>
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border px-4 py-1.5 text-xs text-fg-subtle">
        <span>
          {page ? (pages.length > 1 ? t('pageOf', { page, total: pages.length }) : t('page', { page })) : t('documentText')}
          {(from > 0 || to < text.length) && ` · ${t('excerpt')}`}
        </span>
        <a href={api.url(`/files/${target.fileId}/content`)} className="inline-flex items-center gap-1 font-medium text-fg-muted hover:text-fg">
          <Download className="h-3 w-3" /> {t('original')}
        </a>
      </div>
      {settled && !range && (
        <div className="shrink-0 border-b border-border bg-caution-soft px-4 py-2 text-xs leading-relaxed text-caution">
          {t('notLocated', { quote: `${citation.quote.slice(0, 280)}${citation.quote.length > 280 ? '…' : ''}` })}
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5">
        <div className="whitespace-pre-wrap break-words font-serif text-[14.5px] leading-[1.7] text-fg">
          {from > 0 && <span className="text-fg-subtle">… </span>}
          {range ? (
            <>
              {text.slice(from, range.start)}
              <mark ref={markRef} className="cite-hl scroll-mt-24">{text.slice(range.start, range.end)}</mark>
              {text.slice(range.end, to)}
            </>
          ) : (
            text.slice(from, to)
          )}
          {to < text.length && <span className="text-fg-subtle"> …</span>}
        </div>
      </div>
    </>
  );
}
