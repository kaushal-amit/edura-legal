'use client';
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import type { Editor } from '@tiptap/react';
import { useMutation } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ChevronDown, FileSearch, Lightbulb, Minimize2, Sparkles, Wand2 } from 'lucide-react';
import type { DocumentAiAction, DocumentAiResultDTO, DocumentDraftDTO } from '@edura/shared';
import { Button, Dialog, DialogContent, DialogFooter, Field, Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger, Select, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { useProjects } from '@/lib/hooks';

const err = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);

/** Rewrite / shorten / explain the selection, or insert a cited draft from the Vault. */
export function AiMenu({ editor, documentId, canEdit, defaultProjectId }: {
  editor: Editor | null; documentId: string; canEdit: boolean; defaultProjectId: string | null;
}) {
  const t = useTranslations('editor.ai');
  const tc = useTranslations('common');
  const [explain, setExplain] = useState<{ quote: string; text: string } | null>(null);
  const [draftOpen, setDraftOpen] = useState(false);
  const [prompt, setPrompt] = useState('');
  const [projectId, setProjectId] = useState(defaultProjectId ?? '');
  const projects = useProjects(draftOpen);

  const selection = () => {
    if (!editor) return null;
    const { from, to } = editor.state.selection;
    const text = editor.state.doc.textBetween(from, to, '\n').trim();
    return text ? { from, to, text } : null;
  };

  const run = useMutation({
    mutationFn: async (action: DocumentAiAction) => {
      const sel = selection();
      if (!sel) throw new Error(t('selectFirst'));
      const res = await api.post<DocumentAiResultDTO>(`/documents/${documentId}/ai`, { action, text: sel.text });
      return { res, sel };
    },
    onSuccess: ({ res, sel }) => {
      if (!editor) return;
      if (res.action === 'explain') { setExplain({ quote: sel.text, text: res.text }); return; }
      // In suggestion mode the replacement becomes a suggestion (deleted + inserted text).
      editor.chain().focus().insertContentAt({ from: sel.from, to: sel.to }, res.text).run();
      toast.success(res.action === 'rewrite' ? t('rewritten') : t('shortened'));
    },
    onError: (e) => toast.error(err(e, t('actionFailed'))),
  });

  const draft = useMutation({
    mutationFn: () => api.post<DocumentDraftDTO>(`/documents/${documentId}/draft`, { prompt: prompt.trim(), ...(projectId ? { projectIds: [projectId] } : {}) }),
    onSuccess: (d) => {
      if (!editor) return;
      editor.chain().focus().insertContent(d.content as never).run();
      setDraftOpen(false); setPrompt('');
      const weak = d.citations.filter((c) => c.verification === 'unsupported').length;
      toast.success(`${t('draftInserted', { count: d.citations.length })}${weak ? ` ${t('draftWeak', { count: weak })}` : ''}`);
    },
    onError: (e) => toast.error(err(e, t('draftFailed'))),
  });

  return (
    <>
      <Menu>
        <MenuTrigger asChild>
          <Button variant="secondary" size="sm" disabled={!editor} loading={run.isPending}><Sparkles className="h-3.5 w-3.5" /> AI <ChevronDown className="h-3 w-3 text-fg-subtle" /></Button>
        </MenuTrigger>
        <MenuContent align="end" className="w-64">
          <MenuLabel>{t('selection')}</MenuLabel>
          <MenuItem disabled={!canEdit} onSelect={() => run.mutate('rewrite')}><Wand2 className="h-4 w-4" /> {t('rewrite')}</MenuItem>
          <MenuItem disabled={!canEdit} onSelect={() => run.mutate('shorten')}><Minimize2 className="h-4 w-4" /> {t('shorten')}</MenuItem>
          <MenuItem onSelect={() => run.mutate('explain')}><Lightbulb className="h-4 w-4" /> {t('explain')}</MenuItem>
          <MenuSeparator />
          <MenuItem disabled={!canEdit} onSelect={() => { setProjectId(defaultProjectId ?? ''); setDraftOpen(true); }}><FileSearch className="h-4 w-4" /> {t('insertDraft')}</MenuItem>
        </MenuContent>
      </Menu>

      <Dialog open={!!explain} onOpenChange={(v) => { if (!v) setExplain(null); }}>
        <DialogContent title={t('explanation')} className="w-[min(560px,calc(100vw-32px))]">
          {explain && (
            <div className="space-y-3 text-sm">
              <blockquote className="line-clamp-4 border-l-2 border-border-strong pl-3 text-fg-muted">{explain.quote}</blockquote>
              <p className="whitespace-pre-wrap">{explain.text}</p>
            </div>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={draftOpen} onOpenChange={setDraftOpen}>
        <DialogContent title={t('insertDraftTitle')} description={t('insertDraftDescription')} className="w-[min(560px,calc(100vw-32px))]">
          <form method="post" className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (prompt.trim() && projectId) draft.mutate(); }}>
            <Field label={t('draftPrompt')} htmlFor="doc-draft-prompt">
              <Textarea id="doc-draft-prompt" value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={3} maxLength={4000} autoFocus placeholder={t('draftPlaceholder')} />
            </Field>
            <Field label={t('vaultProject')} htmlFor="doc-draft-project">
              <Select className="w-full" id="doc-draft-project" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
                <option value="">{t('chooseProject')}</option>
                {(projects.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </Select>
            </Field>
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => setDraftOpen(false)}>{tc('cancel')}</Button>
              <Button type="submit" disabled={!prompt.trim() || !projectId} loading={draft.isPending}>{t('draftAndInsert')}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
