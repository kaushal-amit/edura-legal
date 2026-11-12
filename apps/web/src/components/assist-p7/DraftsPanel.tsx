'use client';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Copy, Download, FileText, FolderInput, Mail, NotebookPen, Plus, Trash2, X } from 'lucide-react';
import type { DraftLayout, MessageDTO, ThreadDraftDTO } from '@edura/shared';
import { api, ApiError } from '@/lib/api';
import { fetchBlob, useAssistConfig, useThreadDrafts } from '@/lib/assist-p7';
import { errorMessage, useProjects } from '@/lib/hooks';
import { cn } from '@/lib/utils';
import { ActionBar, Button, EmptyState, ErrorState, Field, Input, SegmentedControl, Select, Skeleton, Textarea } from '@/components/ui';

/**
 * A9 — Drafts workspace beside a thread: several named drafts, document or email layout, .docx download,
 * save to Vault, and "Open as document" through the collaborative documents API when it is available.
 */
export function DraftsPanel({ threadId, messages, canWrite, onClose }: {
  threadId: string; messages: MessageDTO[]; canWrite: boolean; onClose: () => void;
}) {
  const t = useTranslations('assistP7.drafts');
  const qc = useQueryClient();
  const drafts = useThreadDrafts(threadId);
  const [selected, setSelected] = useState<string | null>(null);
  const current = drafts.data?.find((d) => d.id === selected) ?? drafts.data?.[0] ?? null;
  const sources = messages.filter((m) => m.role === 'assistant' && (m.draft || m.content.trim()));
  const [fromMessage, setFromMessage] = useState('');

  async function create() {
    try {
      const last = sources.find((m) => m.id === fromMessage);
      const name = last?.draftTitle?.trim() || t('untitled', { n: (drafts.data?.length ?? 0) + 1 });
      const d = await api.post<ThreadDraftDTO>(`/threads/${threadId}/drafts`, { name, ...(fromMessage ? { fromMessageId: fromMessage } : {}) });
      await qc.invalidateQueries({ queryKey: ['thread-drafts', threadId] });
      setSelected(d.id);
    } catch (e) { toast.error(errorMessage(e)); }
  }

  return (
    <div className="flex h-full flex-col border-l border-border bg-surface">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-4">
        <h2 className="min-w-0 truncate font-display text-lg leading-6 text-fg">{t('title')}</h2>
        <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label={t('close')} title={t('close')} className="ml-auto"><X className="h-4 w-4" /></Button>
      </div>
      <div className="flex shrink-0 items-center gap-2 border-b border-border bg-surface-raised px-3 py-2">
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto" role="tablist" aria-label={t('title')}>
          {drafts.isLoading && <Skeleton className="h-7 w-40" />}
          {drafts.data?.map((d) => (
            <button key={d.id} type="button" role="tab" aria-selected={current?.id === d.id} onClick={() => setSelected(d.id)} title={d.name}
              className={cn(
                'inline-flex h-7 max-w-[180px] shrink-0 items-center gap-1.5 rounded-md px-2 text-xs font-medium transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]',
                current?.id === d.id ? 'bg-surface-3 text-fg' : 'text-fg-muted hover:bg-surface-2 hover:text-fg',
              )}>
              {d.layout === 'email' ? <Mail className="h-3.5 w-3.5 shrink-0" /> : <FileText className="h-3.5 w-3.5 shrink-0" />}
              <span className="truncate">{d.name}</span>
            </button>
          ))}
        </div>
        {canWrite && (
          <div className="flex shrink-0 items-center gap-1.5">
            {sources.length > 0 && (
              <Select value={fromMessage} onChange={(e) => setFromMessage(e.target.value)} className="h-7 w-36 text-xs" aria-label={t('from')} title={t('from')}>
                <option value="">{t('blank')}</option>
                {[...sources].reverse().map((m) => <option key={m.id} value={m.id}>{m.draftTitle ?? m.content.slice(0, 40)}</option>)}
              </Select>
            )}
            <Button size="sm" variant="secondary" onClick={create}><Plus className="h-3.5 w-3.5" /> {t('new')}</Button>
          </div>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {drafts.isError && <div className="p-4"><ErrorState compact description={errorMessage(drafts.error)} onRetry={() => drafts.refetch()} /></div>}
        {drafts.data?.length === 0 && <div className="p-6"><EmptyState icon={<NotebookPen />} title={t('emptyTitle')} description={t('emptyBody')} /></div>}
        {current && <DraftEditorP7 key={current.id} draft={current} canWrite={canWrite} />}
      </div>
    </div>
  );
}

function DraftEditorP7({ draft, canWrite }: { draft: ThreadDraftDTO; canWrite: boolean }) {
  const t = useTranslations('assistP7.drafts');
  const qc = useQueryClient();
  const router = useRouter();
  const cfg = useAssistConfig();
  const projects = useProjects();
  const [name, setName] = useState(draft.name);
  const [layout, setLayout] = useState<DraftLayout>(draft.layout);
  const [email, setEmail] = useState(draft.email);
  const [body, setBody] = useState(draft.body);
  const [saving, setSaving] = useState(false);
  const [projectId, setProjectId] = useState('');
  const dirty = name !== draft.name || layout !== draft.layout || body !== draft.body || JSON.stringify(email) !== JSON.stringify(draft.email);

  // Autosave a moment after the last edit.
  useEffect(() => {
    if (!dirty || !canWrite || !name.trim()) return;
    const timer = setTimeout(() => void save(true), 1200);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name, layout, email, body]);

  async function save(quiet = false) {
    setSaving(true);
    try {
      await api.patch(`/drafts/${draft.id}`, { name: name.trim(), layout, email, body });
      await qc.invalidateQueries({ queryKey: ['thread-drafts', draft.threadId] });
      if (!quiet) toast.success(t('saved'));
    } catch (e) { toast.error(errorMessage(e)); } finally { setSaving(false); }
  }

  async function remove() {
    try { await api.del(`/drafts/${draft.id}`); await qc.invalidateQueries({ queryKey: ['thread-drafts', draft.threadId] }); } catch (e) { toast.error(errorMessage(e)); }
  }

  async function toVault() {
    try {
      if (dirty) await save(true);
      await api.post(`/drafts/${draft.id}/save-to-vault`, { projectId });
      await qc.invalidateQueries({ queryKey: ['thread-drafts', draft.threadId] });
      toast.success(t('savedToVault'));
    } catch (e) { toast.error(errorMessage(e)); }
  }

  /** Phase 6 collaborative documents: import this draft's .docx as a new document, then open it. */
  async function openAsDocument() {
    try {
      if (dirty) await save(true);
      const blob = await fetchBlob(`/drafts/${draft.id}/docx`);
      const fd = new FormData();
      fd.append('file', new File([blob], `${name || 'Draft'}.docx`, { type: blob.type }));
      fd.append('title', name || 'Draft');
      const res = await fetch(api.url('/documents/import'), { method: 'POST', credentials: 'include', body: fd });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new ApiError(res.status, (json as { message?: string }).message ?? res.statusText);
      router.push(`/documents/${(json as { id: string }).id}`);
    } catch (e) { toast.error(errorMessage(e)); }
  }

  const copyEmail = () => {
    const text = layout === 'email' ? `To: ${email.to}\n${email.cc ? `Cc: ${email.cc}\n` : ''}Subject: ${email.subject}\n\n${body}` : body;
    void navigator.clipboard.writeText(text);
    toast.success(t('copied'));
  };
  const writable = (projects.data ?? []).filter((p) => p.permission !== 'view');

  return (
    <div className="space-y-4 p-4">
      <div className="flex items-center gap-2">
        <Input value={name} onChange={(e) => setName(e.target.value)} disabled={!canWrite} aria-label={t('name')} className="min-w-0 flex-1 font-medium" maxLength={200} />
        <SegmentedControl<DraftLayout>
          size="sm"
          aria-label={t('layout')}
          value={layout}
          onValueChange={setLayout}
          options={[
            { value: 'document', label: t('document'), icon: <FileText className="h-3.5 w-3.5" />, disabled: !canWrite },
            { value: 'email', label: t('email'), icon: <Mail className="h-3.5 w-3.5" />, disabled: !canWrite },
          ]}
        />
      </div>
      {layout === 'email' && (
        <div className="space-y-3 rounded-lg border border-border bg-surface-raised p-3">
          <Field label={t('to')} htmlFor="dr-to"><Input id="dr-to" value={email.to} onChange={(e) => setEmail({ ...email, to: e.target.value })} disabled={!canWrite} /></Field>
          <Field label={t('cc')} htmlFor="dr-cc"><Input id="dr-cc" value={email.cc} onChange={(e) => setEmail({ ...email, cc: e.target.value })} disabled={!canWrite} /></Field>
          <Field label={t('subject')} htmlFor="dr-subject"><Input id="dr-subject" value={email.subject} onChange={(e) => setEmail({ ...email, subject: e.target.value })} disabled={!canWrite} /></Field>
        </div>
      )}
      <Textarea rows={18} value={body} onChange={(e) => setBody(e.target.value)} disabled={!canWrite} aria-label={t('body')} className="font-mono text-ui leading-relaxed" />
      <div className="flex items-center gap-1.5 text-xs text-fg-subtle" aria-live="polite">
        <span aria-hidden className={cn('h-1.5 w-1.5 rounded-full', saving ? 'bg-accent' : dirty ? 'bg-caution' : 'bg-positive')} />
        {saving ? t('saving') : dirty ? t('unsaved') : t('upToDate')}
      </div>
      <div className="space-y-3 border-t border-border pt-4">
        <ActionBar
          align="start"
          actions={[
            { id: 'copy', label: t('copy'), icon: <Copy className="h-3.5 w-3.5" />, onSelect: copyEmail },
            { id: 'docx', label: '.docx', icon: <Download className="h-3.5 w-3.5" />, onSelect: () => download(api.url(`/drafts/${draft.id}/docx`)) },
            { id: 'doc', label: t('openAsDocument'), icon: <NotebookPen className="h-3.5 w-3.5" />, hidden: !(cfg.data?.documentsAvailable && canWrite), onSelect: () => void openAsDocument() },
            { id: 'delete', label: t('delete'), icon: <Trash2 className="h-3.5 w-3.5" />, danger: true, overflow: true, hidden: !canWrite, onSelect: () => void remove() },
          ]}
        />
        <div className="flex items-center gap-2">
          <Select value={projectId} onChange={(e) => setProjectId(e.target.value)} className="h-7 min-w-0 flex-1 text-xs sm:max-w-60" aria-label={t('project')}>
            <option value="">{t('project')}</option>
            {writable.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
          <Button size="sm" variant="secondary" onClick={toVault} disabled={!projectId}><FolderInput className="h-3.5 w-3.5" /> {t('saveToVault')}</Button>
        </div>
      </div>
    </div>
  );
}

/** Starts a file download from an API URL (the endpoint answers with an attachment). */
function download(href: string) {
  const a = document.createElement('a');
  a.href = href;
  a.download = '';
  document.body.appendChild(a);
  a.click();
  a.remove();
}
