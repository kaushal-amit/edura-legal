'use client';
import { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { AlertTriangle, Copy, Download, FileUp, FolderInput, Languages } from 'lucide-react';
import { TRANSLATE_LANGUAGES, type TranslationDTO } from '@edura/shared';
import { api, ApiError } from '@/lib/api';
import { saveBlob, useAssistConfig } from '@/lib/assist-p7';
import { errorMessage, useProjects } from '@/lib/hooks';
import { Button, Card, Checkbox, EmptyState, Field, PageHeader, Select, Tabs, TabsContent, TabsList, TabsTrigger, Textarea } from '@/components/ui';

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
    return <div className="p-8"><EmptyState icon={<Languages className="h-7 w-7" />} title={t('disabled')} /></div>;
  }

  const langOptions = TRANSLATE_LANGUAGES.map((l) => <option key={l} value={l}>{l}</option>);
  return (
    <div className="flex min-h-full flex-col">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      <div className="mx-auto grid w-full max-w-[1100px] gap-6 px-4 py-6 sm:px-8 lg:grid-cols-[1fr_320px]">
        <div className="min-w-0 space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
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
            <TabsContent value="text" className="mt-3 space-y-3">
              <Textarea rows={10} value={text} onChange={(e) => setText(e.target.value)} placeholder={t('textPlaceholder')} aria-label={t('tabText')} maxLength={60000} />
              <Ack ack={ack} setAck={setAck} />
              <Button onClick={translateText} loading={busy} disabled={!ack || !text.trim()}><Languages className="h-4 w-4" /> {t('translate')}</Button>
            </TabsContent>
            <TabsContent value="file" className="mt-3 space-y-3">
              <input ref={fileRef} type="file" accept=".docx,.pdf,.txt,.md,.html,.rtf" className="hidden" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
              <button type="button" onClick={() => fileRef.current?.click()} className="flex w-full flex-col items-center gap-2 rounded-lg border border-dashed border-border-strong px-4 py-8 text-sm text-fg-muted hover:bg-surface-2">
                <FileUp className="h-6 w-6" />
                {file ? file.name : t('pickFile')}
                <span className="text-xs text-fg-subtle">{t('fileHint')}</span>
              </button>
              <Ack ack={ack} setAck={setAck} />
              <Button onClick={translateFile} loading={busy} disabled={!ack || !file}><Languages className="h-4 w-4" /> {t('translate')}</Button>
            </TabsContent>
          </Tabs>

          {result && <ResultCard r={result} onSaved={(r) => { setResult(r); void qc.invalidateQueries({ queryKey: ['translations'] }); }} />}
        </div>

        <aside className="space-y-2">
          <h2 className="text-[13px] font-medium text-fg-muted">{t('recent')}</h2>
          {history.data?.length === 0 && <p className="text-xs text-fg-subtle">{t('none')}</p>}
          {history.data?.map((h) => (
            <button key={h.id} type="button" onClick={() => setResult(h)} className="block w-full rounded-md border border-border px-3 py-2 text-left hover:bg-surface-2">
              <span className="block truncate text-[13px] font-medium">{h.outputFileName ?? h.sourceName}</span>
              <span className="text-xs text-fg-subtle">{h.targetLanguage} · {new Date(h.createdAt).toLocaleString()}</span>
            </button>
          ))}
        </aside>
      </div>
    </div>
  );
}

function Ack({ ack, setAck }: { ack: boolean; setAck: (v: boolean) => void }) {
  const t = useTranslations('assistP7.translate');
  return (
    <label className="flex items-start gap-2 rounded-md border border-caution/40 bg-caution-soft px-3 py-2 text-xs text-caution">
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
    <Card className="overflow-hidden">
      <div className="flex items-start gap-2 border-b border-border bg-caution-soft px-4 py-2.5 text-xs text-caution" role="note">
        <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" /> <span>{r.notice}</span>
      </div>
      <div className="space-y-3 p-4">
        <div className="text-sm font-medium">{r.outputFileName ?? t('textResult', { lang: r.targetLanguage })}</div>
        {r.text && <pre className="max-h-80 overflow-auto whitespace-pre-wrap rounded-md bg-surface-2 p-3 font-sans text-[13px] leading-relaxed">{r.text}</pre>}
        <div className="flex flex-wrap items-center gap-2">
          {r.outputFileId ? (
            <a href={api.url(`/files/${r.outputFileId}/content`)} download className="inline-flex h-7 items-center gap-1.5 rounded-[var(--radius)] border border-border-strong px-2.5 text-xs font-medium hover:bg-surface-2">
              <Download className="h-3.5 w-3.5" /> {t('download')}
            </a>
          ) : (
            <>
              <Button size="sm" variant="outline" onClick={() => { void navigator.clipboard.writeText(`${r.notice}\n\n${r.text ?? ''}`); toast.success(t('copied')); }}><Copy className="h-3.5 w-3.5" /> {t('copy')}</Button>
              <Button size="sm" variant="outline" onClick={() => saveBlob(new Blob([`${r.notice}\n\n${r.text ?? ''}`], { type: 'text/plain' }), `translation-${r.targetLanguage}.txt`)}><Download className="h-3.5 w-3.5" /> {t('download')}</Button>
            </>
          )}
          <span className="mx-1 h-5 w-px bg-border" />
          <Select value={projectId} onChange={(e) => setProjectId(e.target.value)} className="h-7 w-48 text-xs" aria-label={t('project')}>
            <option value="">{t('project')}</option>
            {writable.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
          <Button size="sm" onClick={save} loading={saving} disabled={!projectId}><FolderInput className="h-3.5 w-3.5" /> {t('saveToVault')}</Button>
          {r.savedFileId && <span className="text-xs text-positive">{t('savedToVault')}</span>}
        </div>
      </div>
    </Card>
  );
}
