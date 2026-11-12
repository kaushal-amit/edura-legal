'use client';
/**
 * Phase 8 — F: Settings → Export formatting. Font, size, spacing, margins, alignment, page size and page numbers for
 * every Word export (personal, and workspace defaults for admins), and the Word templates exports can use.
 */
import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { FileText, FileUp, Trash2 } from 'lucide-react';
import {
  DEFAULT_DOCX_FORMATTING, DOCX_ALIGNMENTS, DOCX_FONTS,
  type DocxFormatting, type DocxFormattingPatch, type ExportSettingsDTO, type ExportTemplateDTO,
} from '@edura/shared';
import {
  Badge, Button, Card, CardBody, CardFooter, EmptyState, Input, SegmentedControl, SettingsCard, SettingsSection,
} from '@/components/ui';
import { api } from '@/lib/api';
import { Check, ErrorNote, Field, Select, Skeleton, errMsg } from '@/components/vault/shared';
import { confirmAsync } from '@/components/common/confirm';

/** The formatting fields, shared by this panel and the per-export dialog. */
export function FormattingFields({ value, onChange }: { value: DocxFormatting; onChange: (v: DocxFormatting) => void }) {
  const t = useTranslations('officeP8.format');
  const num = (s: string, d: number) => { const n = Number(s); return Number.isFinite(n) ? n : d; };
  const set = <K extends keyof DocxFormatting>(k: K, v: DocxFormatting[K]) => onChange({ ...value, [k]: v });
  return (
    <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2">
      <Field label={t('font')}>
        <Select value={value.font} onChange={(e) => set('font', e.target.value)}>
          {[...new Set([value.font, ...DOCX_FONTS])].map((f) => <option key={f} value={f}>{f}</option>)}
        </Select>
      </Field>
      <Field label={t('headingFont')}>
        <Select value={value.headingFont} onChange={(e) => set('headingFont', e.target.value)}>
          <option value="">{t('sameAsBody')}</option>
          {DOCX_FONTS.map((f) => <option key={f} value={f}>{f}</option>)}
        </Select>
      </Field>
      <Field label={t('fontSize')}><Input type="number" min={7} max={28} step={0.5} value={value.fontSize} onChange={(e) => set('fontSize', num(e.target.value, 11))} /></Field>
      <Field label={t('alignment')}>
        <Select value={value.alignment} onChange={(e) => set('alignment', e.target.value as DocxFormatting['alignment'])}>
          {DOCX_ALIGNMENTS.map((a) => <option key={a} value={a}>{t(`align.${a}`)}</option>)}
        </Select>
      </Field>
      <Field label={t('lineSpacing')}>
        <Select value={String(value.lineSpacing)} onChange={(e) => set('lineSpacing', num(e.target.value, 1.15))}>
          {[...new Set([value.lineSpacing, 1, 1.15, 1.5, 2])].sort().map((n) => <option key={n} value={n}>{n}</option>)}
        </Select>
      </Field>
      <Field label={t('paragraphSpacing')}><Input type="number" min={0} max={48} value={value.paragraphSpacing} onChange={(e) => set('paragraphSpacing', num(e.target.value, 6))} /></Field>
      {(['top', 'bottom', 'left', 'right'] as const).map((m) => (
        <Field key={m} label={t(`margin.${m}`)}>
          <Input type="number" min={0.5} max={6} step={0.1} value={value.margins[m]} onChange={(e) => onChange({ ...value, margins: { ...value.margins, [m]: num(e.target.value, 2.54) } })} />
        </Field>
      ))}
      <Field label={t('pageSize')}>
        <Select value={value.pageSize} onChange={(e) => set('pageSize', e.target.value as DocxFormatting['pageSize'])}>
          <option value="a4">A4</option><option value="letter">Letter</option>
        </Select>
      </Field>
      <label className="flex cursor-pointer items-center gap-2 self-end pb-2 text-ui text-fg"><Check checked={value.pageNumbers} onChange={(e) => set('pageNumbers', e.target.checked)} />{t('pageNumbers')}</label>
    </div>
  );
}

/** Only the fields that differ from `base` (what is stored as a patch). */
function patchFrom(base: DocxFormatting, v: DocxFormatting): DocxFormattingPatch {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(v) as (keyof DocxFormatting)[]) {
    if (k === 'margins') {
      const m = Object.fromEntries((['top', 'bottom', 'left', 'right'] as const).filter((s) => v.margins[s] !== base.margins[s]).map((s) => [s, v.margins[s]]));
      if (Object.keys(m).length) out.margins = m;
    } else if (v[k] !== base[k]) out[k] = v[k];
  }
  return out as DocxFormattingPatch;
}

export function useExportTemplates() {
  return useQuery({ queryKey: ['export-templates'], queryFn: () => api.get<ExportTemplateDTO[]>('/office-p8/templates') });
}

export function ExportSettingsPanel() {
  const t = useTranslations('officeP8.settings');
  const qc = useQueryClient();
  const settings = useQuery({ queryKey: ['export-settings'], queryFn: () => api.get<ExportSettingsDTO>('/office-p8/export-settings') });
  const templates = useExportTemplates();
  const [scope, setScope] = useState<'user' | 'workspace'>('user');
  const [value, setValue] = useState<DocxFormatting>(DEFAULT_DOCX_FORMATTING);
  const [templateId, setTemplateId] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [shareUpload, setShareUpload] = useState(false);

  const s = settings.data;
  // The workspace layer is the base of a user's settings; the built-in defaults are the base of the workspace's.
  const base = (sc: 'user' | 'workspace'): DocxFormatting => (sc === 'workspace' || !s?.workspace
    ? DEFAULT_DOCX_FORMATTING
    : { ...DEFAULT_DOCX_FORMATTING, ...s.workspace.formatting, margins: { ...DEFAULT_DOCX_FORMATTING.margins, ...(s.workspace.formatting.margins ?? {}) } } as DocxFormatting);
  useEffect(() => {
    if (!s) return;
    const layer = scope === 'workspace' ? s.workspace : s.user;
    const b = base(scope);
    setValue({ ...b, ...(layer?.formatting ?? {}), margins: { ...b.margins, ...(layer?.formatting.margins ?? {}) } } as DocxFormatting);
    setTemplateId(layer?.templateId ?? null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s, scope]);

  const save = useMutation({
    mutationFn: () => api.put<ExportSettingsDTO>('/office-p8/export-settings', { scope, formatting: patchFrom(base(scope), value), templateId }),
    onSuccess: (d) => { qc.setQueryData(['export-settings'], d); toast.success(t('saved')); },
    onError: (e) => toast.error(errMsg(e, t('failed'))),
  });
  const upload = useMutation({
    mutationFn: async (file: File) => {
      const fd = new FormData();
      fd.append('file', file);
      fd.append('name', file.name.replace(/\.(docx|dotx)$/i, ''));
      if (shareUpload) fd.append('shared', 'true');
      const res = await fetch(api.url('/office-p8/templates'), { method: 'POST', credentials: 'include', body: fd });
      if (!res.ok) throw new Error(((await res.json().catch(() => null)) as { message?: string } | null)?.message ?? t('failed'));
      return res.json() as Promise<ExportTemplateDTO>;
    },
    onSuccess: (tpl) => { qc.invalidateQueries({ queryKey: ['export-templates'] }); toast.success(t('uploaded', { name: tpl.name })); },
    onError: (e) => toast.error(errMsg(e, t('failed'))),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.del<void>(`/office-p8/templates/${id}`),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['export-templates'] }); qc.invalidateQueries({ queryKey: ['export-settings'] }); },
    onError: (e) => toast.error(errMsg(e, t('failed'))),
  });

  if (settings.isLoading) return <Skeleton className="h-64 w-full" />;
  if (settings.isError) return <ErrorNote error={settings.error} onRetry={() => settings.refetch()} />;
  const templateList = templates.data ?? [];

  return (
    <div className="space-y-10">
      <SettingsSection
        title={t('title')}
        description={t('intro')}
        actions={s?.canEditWorkspace && (
          <SegmentedControl<'user' | 'workspace'>
            aria-label={t('scope')}
            value={scope}
            onValueChange={setScope}
            options={(['user', 'workspace'] as const).map((sc) => ({ value: sc, label: t(`scopes.${sc}`) }))}
          />
        )}
      >
        <Card>
          <CardBody className="space-y-4">
            <FormattingFields value={value} onChange={setValue} />
            <Field label={t('defaultTemplate')} hint={t('templateHint')}>
              <Select value={templateId ?? ''} onChange={(e) => setTemplateId(e.target.value || null)}>
                <option value="">{t('noTemplate')}</option>
                {templateList.filter((tp) => scope === 'user' || tp.shared).map((tp) => <option key={tp.id} value={tp.id}>{tp.name}{tp.store === 'library' ? ` (${t('library')})` : ''}</option>)}
              </Select>
            </Field>
          </CardBody>
          <CardFooter>
            <Button variant="ghost" onClick={() => setValue(base(scope))}>{t('reset')}</Button>
            <Button loading={save.isPending} onClick={() => save.mutate()}>{t('save')}</Button>
          </CardFooter>
        </Card>
      </SettingsSection>

      <SettingsSection
        title={t('templates')}
        actions={(
          <>
            {s?.canEditWorkspace && (
              <label className="flex cursor-pointer items-center gap-2 text-xs text-fg-muted">
                <Check checked={shareUpload} onChange={(e) => setShareUpload(e.target.checked)} />{t('shareUpload')}
              </label>
            )}
            <input ref={fileRef} type="file" accept=".docx,.dotx" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) upload.mutate(f); e.target.value = ''; }} />
            <Button variant="secondary" loading={upload.isPending} onClick={() => fileRef.current?.click()}>{!upload.isPending && <FileUp className="h-4 w-4" />}{t('upload')}</Button>
          </>
        )}
      >
        {templateList.length === 0 ? (
          <Card><EmptyState compact icon={<FileText />} title={t('noTemplates')} /></Card>
        ) : (
          <SettingsCard>
            {templateList.map((tp) => (
              <div key={tp.id} className="flex min-h-11 items-center gap-3 px-4 py-2.5 text-ui">
                <FileText className="h-4 w-4 shrink-0 text-fg-subtle" />
                <span className="min-w-0 flex-1">
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="truncate font-medium text-fg">{tp.name}</span>
                    {tp.shared && <Badge variant="outline" className="shrink-0">{t('shared')}</Badge>}
                    {tp.store === 'library' && <Badge variant="outline" className="shrink-0">{t('library')}</Badge>}
                  </span>
                  <span className="mt-0.5 block truncate text-xs text-fg-subtle">
                    {[tp.features.styles && t('features.styles'), tp.features.headers && t('features.headers', { count: tp.features.headers }), tp.features.footers && t('features.footers', { count: tp.features.footers }), tp.features.margins && t('features.margins')].filter(Boolean).join(' · ')}
                    {tp.ownerName ? ` · ${tp.ownerName}` : ''}
                  </span>
                </span>
                {tp.store === 'office' && (
                  <Button variant="ghost" size="icon-sm" aria-label={t('delete')} title={t('delete')} disabled={remove.isPending} className="hover:text-negative"
                    onClick={() => { void confirmAsync(t('deleteConfirm', { name: tp.name })).then((ok) => { if (ok) remove.mutate(tp.id); }); }}>
                    <Trash2 className="h-4 w-4" />
                  </Button>
                )}
              </div>
            ))}
          </SettingsCard>
        )}
      </SettingsSection>
    </div>
  );
}
