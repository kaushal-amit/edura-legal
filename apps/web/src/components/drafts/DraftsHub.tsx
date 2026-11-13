'use client';
// Phase 14 — M: one Drafts list. Assist drafts, answer drafts, agent outputs, editor documents and research memos in
// one place, with one export menu (Word with the feature's own formatting, Markdown, plain text, copy) and client email.
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { useFormatter, useNow, useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { BookOpen, Bot, Copy, Download, FileText, Mail, MessageSquare, MoreHorizontal, NotebookPen, Search } from 'lucide-react';
import {
  DRAFT_KINDS, type ContentRef, type DraftContentDTO, type DraftKind, type UnifiedDraftDTO, type UnifiedDraftsDTO,
} from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { Button, EmptyState, Input, PageHeader, SkeletonRows } from '@/components/ui';
import { Menu, MenuItem, MenuSeparator } from '@/components/vault/shared';
import { ClientEmailDialog } from './ClientEmailDialog';

const ICON: Record<DraftKind, typeof FileText> = {
  assist_draft: NotebookPen, answer_draft: MessageSquare, agent_output: Bot, document: FileText, research_memo: BookOpen,
};

/** The content reference of a draft (text export, copy and client email). */
export function draftContentRef(d: UnifiedDraftDTO): ContentRef | null {
  switch (d.kind) {
    case 'assist_draft': return { kind: 'thread_draft', draftId: d.id };
    case 'answer_draft': return d.threadId && d.messageId ? { kind: 'message', threadId: d.threadId, messageId: d.messageId, part: 'draft' } : null;
    case 'agent_output': return { kind: 'agent_run', runId: d.id };
    case 'document': return { kind: 'document', documentId: d.id };
    case 'research_memo': return { kind: 'research', runId: d.id };
  }
}

function plain(md: string): string {
  return md.replace(/\[\[c:\d+\]\]/g, '').replace(/^#{1,6}\s+/gm, '').replace(/(\*\*|__)(.+?)\1/g, '$2').replace(/^\s*[*+]\s+/gm, '- ').replace(/`([^`]+)`/g, '$1');
}

function download(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function DraftsHub({ matterId }: { matterId?: string }) {
  const t = useTranslations('draftsP14');
  const fmt = useFormatter();
  const now = useNow({ updateInterval: 60_000 }); // an explicit "now" (next-intl warns without one)
  const [kind, setKind] = useState<DraftKind | 'all'>('all');
  const [text, setText] = useState('');
  const [mine, setMine] = useState(false);
  const [emailFor, setEmailFor] = useState<ContentRef | null>(null);
  const q = useQuery({
    queryKey: ['drafts-hub', matterId ?? null, mine],
    queryFn: () => api.get<UnifiedDraftsDTO>(`/drafts-hub?limit=300${matterId ? `&matterId=${matterId}` : ''}${mine ? '&mine=1' : ''}`),
  });
  const items = useMemo(() => {
    const needle = text.trim().toLowerCase();
    return (q.data?.items ?? []).filter((d) => (kind === 'all' || d.kind === kind) && (!needle || `${d.title} ${d.sourceLabel}`.toLowerCase().includes(needle)));
  }, [q.data, kind, text]);

  const content = async (d: UnifiedDraftDTO) => {
    const ref = draftContentRef(d);
    if (!ref) throw new Error(t('noContent'));
    return api.post<DraftContentDTO>('/drafts-hub/content', { source: ref });
  };
  const safeName = (s: string) => (s || 'draft').replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 80);
  const run = (f: () => Promise<void>) => { void f().catch((e) => toast.error(errorMessage(e))); };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {!matterId && <PageHeader title={t('title')} subtitle={t('subtitle')} />}
      <div className="flex flex-col gap-3 px-4 py-4 sm:px-8">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <div className="relative sm:w-72">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-fg-subtle" aria-hidden />
            <Input className="pl-8" placeholder={t('search')} aria-label={t('search')} value={text} onChange={(e) => setText(e.target.value)} />
          </div>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label={t('filterKind')}>
            <Button size="sm" variant={kind === 'all' ? 'secondary' : 'ghost'} aria-pressed={kind === 'all'} onClick={() => setKind('all')}>{t('all')} <span className="tabular-nums text-fg-subtle">{q.data?.items.length ?? 0}</span></Button>
            {DRAFT_KINDS.filter((k) => q.data?.counts[k]).map((k) => (
              <Button key={k} size="sm" variant={kind === k ? 'secondary' : 'ghost'} aria-pressed={kind === k} onClick={() => setKind(k)}>
                {t(`kind.${k}`)} <span className="tabular-nums text-fg-subtle">{q.data?.counts[k]}</span>
              </Button>
            ))}
          </div>
          <label className="flex items-center gap-2 text-xs text-fg-muted sm:ml-auto">
            <input type="checkbox" className="h-4 w-4 accent-[var(--accent)]" checked={mine} onChange={(e) => setMine(e.target.checked)} />{t('mine')}
          </label>
        </div>
        {q.isLoading ? <SkeletonRows rows={8} /> : q.isError ? <p className="text-sm text-negative">{errorMessage(q.error)}</p> : !items.length ? (
          <EmptyState icon={<NotebookPen />} title={t('emptyTitle')} description={t('emptyDesc')} />
        ) : (
          <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface">
            {items.map((d) => {
              const Icon = ICON[d.kind];
              const ref = draftContentRef(d);
              return (
                <li key={`${d.kind}:${d.id}`} className="flex items-center gap-3 px-3 py-2.5">
                  <Icon className="h-4 w-4 shrink-0 text-fg-muted" aria-hidden />
                  <Link href={d.href} className="min-w-0 flex-1">
                    <span className="block truncate text-ui font-medium hover:underline">{d.title || t('untitled')}</span>
                    <span className="block truncate text-xs text-fg-muted">
                      {[t(`kind.${d.kind}`), d.sourceLabel && !d.title.startsWith(d.sourceLabel.slice(0, 40)) ? d.sourceLabel : null, d.owner?.name, fmt.relativeTime(new Date(d.updatedAt), now)].filter(Boolean).join(' · ')}
                    </span>
                  </Link>
                  <Menu trigger={<Button size="icon" variant="ghost" aria-label={t('actionsFor', { title: d.title })}><MoreHorizontal className="h-4 w-4" /></Button>}>
                    <MenuItem icon={<Download />} onSelect={() => { window.open(`/api${d.wordPath}`, '_blank', 'noopener'); }}>{t('exportWord')}</MenuItem>
                    {ref && <>
                      <MenuItem icon={<Download />} onSelect={() => run(async () => { const c = await content(d); download(`${safeName(c.title)}.md`, c.markdown, 'text/markdown'); })}>{t('exportMarkdown')}</MenuItem>
                      <MenuItem icon={<Download />} onSelect={() => run(async () => { const c = await content(d); download(`${safeName(c.title)}.txt`, plain(c.markdown), 'text/plain'); })}>{t('exportText')}</MenuItem>
                      <MenuItem icon={<Copy />} onSelect={() => run(async () => { const c = await content(d); await navigator.clipboard.writeText(plain(c.markdown)); toast.success(t('copied')); })}>{t('copy')}</MenuItem>
                      <MenuSeparator />
                      <MenuItem icon={<Mail />} onSelect={() => setEmailFor(ref)}>{t('clientEmail')}</MenuItem>
                    </>}
                  </Menu>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <ClientEmailDialog source={emailFor} matterId={matterId} open={!!emailFor} onOpenChange={(o) => { if (!o) setEmailFor(null); }} />
    </div>
  );
}
