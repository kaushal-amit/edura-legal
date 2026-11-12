'use client';
import { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Copy, Download, FileText, FileUp, FolderInput, Languages } from 'lucide-react';
import { TRANSLATE_LANGUAGES, type TranslationDTO } from '@edura/shared';
import { api, ApiError } from '@/lib/api';
import { saveBlob, useAssistConfig } from '@/lib/assist-p7';
import { errorMessage, useProjects } from '@/lib/hooks';
import { Button, Card, Checkbox, EmptyState, ErrorState, Field, Notice, PageHeader, Select, Skeleton, StatusDot, Tabs, TabsContent, TabsList, TabsTrigger, Textarea, ToolbarSeparator, buttonVariants } from '@/components/ui';
import { cn } from '@/lib/utils';

/** A7 — translate pasted text or a file. Results are new files; the review notice is always shown. */
export default function TranslatePage() {
  const t = useTranslations('assistP7.translate');
  const cfg = useAssistConfig();
  const on = Boolean(cfg.data?.features.translate);
  const qc = useQueryClient();
  const [target, setTarget] = useState<string>('French');
  const [source, setSource] = useState<string>('');
  const [ack, setAck] = useState(false);
  const [text, setText] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<TranslationDTO | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const history = useQuery({ queryKey: ['translations'], queryFn: () => api.get<TranslationDTO[]>('/translations'), enabled: on });

  async function translateText() {
    setBusy(true);
    try {
      const r = await api.post<TranslationDTO>('/translate/text', { text, targetLanguage: target, ...(source ? { sourceLanguage: source } : {}), acknowledged: true });
      setResult(r);
      void qc.invalidateQueries({ queryKey: ['translations'] });
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  }

  async function translateFile() {
    if (!file) return;
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      fd.append('targetLanguage', target);
      if (source) fd.append('sourceLanguage', source);
      fd.append('acknowledged', 'true');
      const res = await fetch(api.url('/translate/file'), { method: 'POST', credentials: 'include', body: fd });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new ApiError(res.status, (body as { message?: string }).message ?? res.statusText);
      setResult(body as TranslationDTO);
      void qc.invalidateQueries({ queryKey: ['translations'] });
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  }

  if (cfg.data && !on) {
    return <div className="p-8"><EmptyState icon={<Languages />} title={t('disabled')} /></div>;
  }

  const langOptions = TRANSLATE_LANGUAGES.map((l) => <option key={l} value={l}>{l}</option>);
  return (
    <div className="flex min-h-full flex-col">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      <div className="mx-auto grid w-full max-w-[1200px] gap-8 px-4 py-6 sm:px-8 sm:py-8 lg:grid-cols-[minmax(0,1fr)_300px]">
        <div className="min-w-0 space-y-6">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t('from')} htmlFor="tr-from">
              <Select id="tr-from" value={source} onChange={(e) => setSource(e.target.value)}><option value="">{t('detect')}</option>{langOptions}</Select>
            </Field>
            <Field label={t('to')} htmlFor="tr-to">
              <Select id="tr-to" value={target} onChange={(e) => setTarget(e.target.value)}>{langOptions}</Select>
            </Field>
          </div>

          <Tabs defaultValue="text" onValueChange={() => setResult(null)}>
            <TabsList>
              <TabsTrigger value="text">{t('tabText')}</TabsTrigger>
              <TabsTrigger value="file">{t('tabFile')}</TabsTrigger>
            </TabsList>
            <TabsContent value="text" className="mt-4 space-y-3">
              <Textarea rows={10} className="min-h-56 text-sm leading-relaxed" value={text} onChange={(e) => setText(e.target.value)} placeholder={t('textPlaceholder')} aria-label={t('tabText')} maxLength={60000} />
              <Ack ack={ack} setAck={setAck} />
              <div className="flex justify-end"><Button onClick={translateText} loading={busy} disabled={!ack || !text.trim()}><Languages className="h-4 w-4" /> {t('translate')}</Button></div>
            </TabsContent>
            <TabsContent value="file" className="mt-4 space-y-3">
              <input ref={fileRef} type="file" accept=".docx,.pdf,.txt,.md,.html,.rtf" className="hidden" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
              <button type="button" onClick={() => fileRef.current?.click()} className="flex w-full flex-col items-center gap-2 rounded-lg border border-dashed border-border-strong bg-surface px-4 py-10 text-sm text-fg-muted transition-colors duration-150 hover:border-accent/50 hover:bg-surface-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
                <span className="mb-1 flex h-10 w-10 items-center justify-center rounded-full bg-surface-2 text-fg-muted ring-1 ring-border">{file ? <FileText className="h-5 w-5" /> : <FileUp className="h-5 w-5" />}</span>
                <span className={cn('max-w-full truncate font-medium', file ? 'text-fg' : 'text-fg-muted')}>{file ? file.name : t('pickFile')}</span>
                <span className="text-xs text-fg-subtle">{t('fileHint')}</span>
              </button>
              <Ack ack={ack} setAck={setAck} />
              <div className="flex justify-end"><Button onClick={translateFile} loading={busy} disabled={!ack || !file}><Languages className="h-4 w-4" /> {t('translate')}</Button></div>
            </TabsContent>
          </Tabs>

          {result && <ResultCard r={result} onSaved={(r) => { setResult(r); void qc.invalidateQueries({ queryKey: ['translations'] }); }} />}
        </div>

        <aside className="min-w-0">
          <h2 className="eyebrow mb-3">{t('recent')}</h2>
          {history.isLoading && <div className="space-y-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-14 rounded-lg" />)}</div>}
          {history.isError && <ErrorState compact description={errorMessage(history.error)} onRetry={() => history.refetch()} />}
          {history.data?.length === 0 && (
            <div className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-ui text-fg-subtle">{t('none')}</div>
          )}
          {history.data && history.data.length > 0 && (
            <Card className="divide-y divide-border overflow-hidden">
              {history.data.map((h) => (
                <button key={h.id} type="button" onClick={() => setResult(h)} title={h.outputFileName ?? h.sourceName}
                  className={cn('block w-full px-3.5 py-2.5 text-left transition-colors duration-150 hover:bg-surface-2 focus:outline-none focus-visible:bg-surface-2', result?.id === h.id && 'bg-surface-2')}>
                  <span className="block truncate text-ui font-medium text-fg">{h.outputFileName ?? h.sourceName}</span>
                  <span className="mt-0.5 block truncate text-xs tabular-nums text-fg-subtle">{h.targetLanguage} · {new Date(h.createdAt).toLocaleString()}</span>
                </button>
              ))}
            </Card>
          )}
        </aside>
      </div>
    </div>
  );
}

function Ack({ ack, setAck }: { ack: boolean; setAck: (v: boolean) => void }) {
  const t = useTranslations('assistP7.translate');
  return (
    <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-caution/25 bg-caution-soft px-3 py-2.5 text-ui leading-relaxed text-fg-muted">
      <Checkbox checked={ack} onCheckedChange={(v) => setAck(v === true)} className="mt-0.5" />
      <span>{t('ack')}</span>
    </label>
  );
}

function ResultCard({ r, onSaved }: { r: TranslationDTO; onSaved: (r: TranslationDTO) => void }) {
  const t = useTranslations('assistP7.translate');
  const projects = useProjects();
  const [projectId, setProjectId] = useState('');
  const [saving, setSaving] = useState(false);
  const writable = (projects.data ?? []).filter((p) => p.permission !== 'view');

  async function save() {
    setSaving(true);
    try { onSaved(await api.post<TranslationDTO>(`/translations/${r.id}/save`, { projectId })); toast.success(t('savedToVault')); } catch (e) { toast.error(errorMessage(e)); } finally { setSaving(false); }
  }

  return (
    <Card className="anim-fade-in overflow-hidden">
      <div className="flex items-center gap-3 border-b border-border px-4 py-3">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-border bg-surface-raised text-accent"><Languages className="h-4 w-4" /></span>
        <span className="min-w-0 flex-1 truncate text-sm font-medium text-fg" title={r.outputFileName ?? undefined}>{r.outputFileName ?? t('textResult', { lang: r.targetLanguage })}</span>
      </div>
      <div className="space-y-4 p-4">
        <Notice tone="warning" role="note">{r.notice}</Notice>
        {r.text && <pre className="max-h-80 overflow-auto whitespace-pre-wrap rounded-lg border border-border bg-surface-sunken p-3.5 font-sans text-sm leading-relaxed text-fg">{r.text}</pre>}
        <div className="flex flex-wrap items-center gap-2">
          {r.outputFileId ? (
            <a href={api.url(`/files/${r.outputFileId}/content`)} download className={buttonVariants({ variant: 'secondary', size: 'sm' })}>
              <Download className="h-3.5 w-3.5" /> {t('download')}
            </a>
          ) : (
            <>
              <Button size="sm" variant="secondary" onClick={() => { void navigator.clipboard.writeText(`${r.notice}\n\n${r.text ?? ''}`); toast.success(t('copied')); }}><Copy className="h-3.5 w-3.5" /> {t('copy')}</Button>
              <Button size="sm" variant="secondary" onClick={() => saveBlob(new Blob([`${r.notice}\n\n${r.text ?? ''}`], { type: 'text/plain' }), `translation-${r.targetLanguage}.txt`)}><Download className="h-3.5 w-3.5" /> {t('download')}</Button>
            </>
          )}
          <ToolbarSeparator className="hidden sm:block" />
          <Select value={projectId} onChange={(e) => setProjectId(e.target.value)} className="h-7 w-48 text-xs" aria-label={t('project')}>
            <option value="">{t('project')}</option>
            {writable.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
          <Button size="sm" variant="secondary" onClick={save} loading={saving} disabled={!projectId}><FolderInput className="h-3.5 w-3.5" /> {t('saveToVault')}</Button>
          {r.savedFileId && <StatusDot tone="positive" label={t('savedToVault')} />}
        </div>
      </div>
    </Card>
  );
}
